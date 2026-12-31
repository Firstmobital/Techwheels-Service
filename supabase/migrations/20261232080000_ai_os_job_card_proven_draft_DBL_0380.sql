-- DBL-0380: PV and EV accident job cards: one shared end-of-run rule, and a "New" click is cleared only by a DMS search.
--   * Before: the click record was cleared when the AI's report contained words such as "no search results" or "was not
--     saved", also after a New Job Card click (possible duplicate); and the car then waited for a person.
--   * Now: only ai_os_job_card_draft_clear clears it, called by the job_card_draft_check tool after the program itself
--     searched the DMS by registration and by chassis and found no SR of that day or later.
--   * A technical failure is tried again by itself (5, 20, 60, 180 minutes), without an alert to staff. The next run first
--     looks in the DMS and goes on with what exists.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_draft_clear(p_agent uuid, p_subject text, p_task uuid, p_evidence jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_sr public.ai_os_txn_ledger; v_n int;
BEGIN
  IF p_subject !~ '^(pv|ev)-jc:[0-9]+$' THEN RETURN jsonb_build_object('ok', false, 'reason', 'not a job card task'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ai_os_job_card_draft:' || p_subject));
  IF NOT EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.id = p_task AND t.agent_id = p_agent AND t.input->>'subject' = p_subject AND t.status = 'running') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'this task is not running for this car'); END IF;
  IF EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = p_subject AND l.kind <> 'service_request' AND l.status <> 'cleared') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'New Job Card was clicked too, so an SR was saved'); END IF;
  SELECT * INTO v_sr FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = p_subject AND l.kind = 'service_request' AND l.status <> 'cleared' FOR UPDATE;
  IF v_sr.id IS NULL THEN RETURN jsonb_build_object('ok', true, 'reason', 'nothing to clear'); END IF;
  IF coalesce((p_evidence->>'searches')::int, 0) < 1 OR coalesce((p_evidence->>'newer')::int, 1) <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no proof'); END IF;
  SELECT count(*) INTO v_n FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = p_subject AND l.status = 'cleared' AND l.detail ? 'draft_proof' AND l.updated_at > now() - interval '12 hours';
  IF v_n >= 6 THEN RETURN jsonb_build_object('ok', false, 'reason', 'already cleared 6 times in 12 hours'); END IF;
  UPDATE public.ai_os_txn_ledger SET status = 'cleared', updated_at = now(), detail = coalesce(detail, '{}'::jsonb) || jsonb_build_object('draft_proof', p_evidence),
         cleared_reason = 'DMS searched by the program: no SR of this click exists, it was never saved (DBL-0380)' WHERE id = v_sr.id;
  PERFORM public.ai_os_log('system', 'job_card.draft_cleared', 'task', p_task::text, p_subject || ': the New SR click left nothing in the DMS', p_evidence, p_agent);
  RETURN jsonb_build_object('ok', true);
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_job_card_draft_clear(uuid, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_job_card_draft_clear(uuid, text, uuid, jsonb) TO service_role;

-- A fault of the browser, the page, a pick list or the AI provider: nobody at the workshop can or must do anything.
CREATE OR REPLACE FUNCTION public.ai_os_job_card_technical(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $function$
  SELECT coalesce(p_text, '') ~* 'browser|snapshot|still busy|time[d]? ?out|stalled|server (stopped|you are)|connection|pick ?list|\mLOV\M|list opened without|does not keep it|no search results|(service type|mode|pickup).{0,60}(required field|blank|empty|did not|not (stay|accept|kept))|unsaved|was not saved|never saved|already (recorded|used|clicked)|tool|step limit';
$function$;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_finish(t public.ai_os_tasks, p_kind text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  o text := coalesce(t.output, ''); v_id bigint := (t.input->>'reception_entry_id')::bigint; v_subject text := lower(t.input->>'subject');
  v_pre text := lower(p_kind) || '_job_card.'; v_series text := CASE p_kind WHEN 'EV' THEN 'JP2' ELSE 'JP1' END;
  v_res text := upper(btrim(coalesce(substring(o from '(?n)^RESULT:[ \t]*(.*)$'), '')));
  v_sr text := upper(btrim(coalesce(substring(o from '(?n)^SR:[ \t]*(.*)$'), '')));
  v_jc text := upper(btrim(coalesce(substring(o from '(?n)^JC:[ \t]*(.*)$'), '')));
  v_reg text := upper(regexp_replace(coalesce(substring(o from '(?n)^REG:[ \t]*(.*)$'), ''), '[^A-Za-z0-9]', '', 'g'));
  v_ch text := upper(btrim(coalesce(substring(o from '(?n)^CHASSIS:[ \t]*(.*)$'), '')));
  v_reason text := btrim(coalesce(substring(o from '(?n)^REASON:[ \t]*(.*)$'), ''));
  v_why text; v_clicked boolean; v_jc_clicked boolean; v_n int; v_action text; v_msg text; v_wait jsonb;
  v_first timestamptz := coalesce((t.input->'wait'->>'since')::timestamptz, now()); v_checks int; v_next timestamptz; v_known text := t.input->>'chassis';
BEGIN
  v_why := coalesce(nullif(v_reason, ''), t.error, 'the report did not prove a job card number');
  SELECT count(*) > 0, coalesce(bool_or(l.kind = 'job_card'), false) INTO v_clicked, v_jc_clicked
    FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> 'cleared';

  IF t.status = 'completed' AND v_res IN ('OPENED', 'EXISTS') AND v_jc ~ ('^JC-MBTPLT-' || v_series || '-\d{4}-\d{6}$')
     AND v_reg = t.input->>'reg' AND (v_ch = v_known OR (v_known IS NULL AND v_ch ~ '^[A-Z0-9]{17}$')) AND (v_res = 'EXISTS' OR v_jc_clicked) THEN
    IF EXISTS (SELECT 1 FROM public.service_reception_entries x WHERE upper(btrim(x.jc_number)) = v_jc AND x.id <> v_id) THEN
      v_action := 'needs_person'; v_msg := v_jc || ' is already on another Reception entry';
    ELSE
      UPDATE public.service_reception_entries SET jc_number = v_jc
       WHERE id = v_id AND nullif(btrim(jc_number), '') IS NULL AND upper(regexp_replace(reg_number, '[^A-Za-z0-9]', '', 'g')) = t.input->>'reg';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_action := CASE WHEN v_n = 1 THEN 'saved' ELSE 'needs_person' END;
      v_msg := v_jc || CASE WHEN v_n = 1 THEN ' saved on Reception' ELSE ' not saved: the Reception entry was changed meanwhile' END;
    END IF;

  ELSIF t.status = 'failed' AND NOT v_clicked AND public.ai_os_error_is_provider_limit(t.error) THEN
    UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL, claimed_at = NULL, finished_at = NULL,
           output = NULL, not_before = public.ai_os_provider_limit_retry_at(t.error) WHERE id = t.id;
    v_action := 'retry'; v_msg := left(v_why, 250) || ' / next: queued on same task (provider limit)';

  -- Something others clear: another session, or an SR of another department that is still open.
  ELSIF t.status = 'completed' AND NOT v_clicked AND (v_res = 'WAITING' OR public.ai_os_job_card_login_contention(coalesce(nullif(v_reason, ''), o))) THEN
    v_checks := coalesce((t.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(t.agent_id, v_first, v_checks);
    v_wait := jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500));
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      WHEN p_kind = 'EV' THEN public.ai_os_ev_job_card_queue(v_id, v_next, v_wait) ELSE public.ai_os_pv_job_card_queue(v_id, v_next, v_wait) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'blocked' ELSE 'needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / ' || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;

  -- A technical failure, before or after a New click. The click record stays: the next run proves in the DMS what it left.
  ELSIF t.status = 'failed' OR v_res NOT IN ('OPENED', 'EXISTS', 'WAITING', 'HOLD') OR (v_clicked AND v_sr !~ '^SR-' AND v_why !~* 'mismatch|not match|not equal|different (chassis|registration)')
     OR public.ai_os_job_card_technical(v_why) THEN
    v_checks := coalesce((t.input->'wait'->>'recover')::int, 0) + 1;
    v_wait := jsonb_build_object('since', v_first, 'recover', v_checks, 'force', true, 'reason', left(v_why, 400));
    v_next := now() + make_interval(mins => (ARRAY[5, 20, 60, 180])[v_checks]);
    v_msg := CASE WHEN v_checks > 4 THEN 'still failing after 4 retries'
      WHEN p_kind = 'EV' THEN public.ai_os_ev_job_card_queue(v_id, v_next, v_wait) ELSE public.ai_os_pv_job_card_queue(v_id, v_next, v_wait) END;
    v_action := CASE WHEN v_msg IN ('queued', 'already_queued') THEN 'retry' ELSE 'needs_person' END;
    v_msg := left(v_why, 400) || ' / ' || CASE WHEN v_msg = 'queued' THEN 'tried again by itself at ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;

  ELSE
    v_action := 'needs_person';
    v_msg := CASE WHEN v_clicked THEN 'New SR or New Job Card was clicked, check DMS first. ' ELSE '' END || v_why;
  END IF;
  PERFORM public.ai_os_log('system', v_pre || v_action, 'reception_entry', v_id::text, (t.input->>'reg') || ': ' || v_msg,
                           jsonb_build_object('task_id', t.id, 'result', v_res, 'clicked', v_clicked), t.agent_id);
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_job_card_finish(public.ai_os_tasks, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_job_card_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  PERFORM public.ai_os_job_card_finish(NEW, 'PV');
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_pv_job_card_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.trg_ai_os_ev_job_card_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  PERFORM public.ai_os_job_card_finish(NEW, 'EV');
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_ev_job_card_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

-- A recovery run may start while the click record is still there; New itself stays blocked until the check clears it.
DO $queue$
DECLARE fn text; d text; old text := 'WHEN EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> ''cleared'')';
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)', 'public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb)'] LOOP
    d := pg_get_functiondef(fn::regprocedure);
    IF strpos(d, 'p_wait->>''recover''') > 0 THEN CONTINUE; END IF;
    IF strpos(d, old) = 0 THEN RAISE EXCEPTION 'ledger rule not found in %', fn; END IF;
    EXECUTE replace(d, old, 'WHEN p_wait->>''recover'' IS NULL AND EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> ''cleared'')');
  END LOOP;
END $queue$;

-- Instructions are limited to 8000/10000 characters: the old pick list lines go, the details are in the tools' own texts.
DO $instr$
DECLARE a record; t text; c_rule constant text := '- New refused as already used, or the new row was lost or not saved: press Escape once, then call job_card_draft_check. If nothing was saved, do step 3 once more in this run; if it names an SR, go on with it at step 4. Report HOLD for a technical fault only after that.
- If browser_siebel_lov fails, give the choices it names word for word in REASON. Never choose another value.

STEPS
';
BEGIN
  FOR a IN SELECT id, instructions FROM public.ai_control_agent_registry WHERE id IN ('e7a0c0de-0322-4000-a000-000000000001', 'e7a0c0de-0310-4000-a000-000000000001') LOOP
    t := a.instructions;
    IF strpos(t, 'job_card_draft_check') > 0 THEN CONTINUE; END IF;
    t := regexp_replace(t, E'   In Siebel LOV fields \\(Service Type, Mode, Pickup & Drop\\): open the pick list[^\n]*\n', '');
    t := replace(t, ' on the new SR row: focus the cell, then browser_siebel_lov (grid dropdown). If Mode or Service Type is still blank in the next snapshot, browser_siebel_lov again after a browser_wait.', ' use browser_siebel_lov on the cell or its box.');
    IF strpos(t, E'\nSTEPS\n1. ') = 0 THEN RAISE EXCEPTION 'steps not found for %', a.id; END IF;
    UPDATE public.ai_control_agent_registry SET instructions = regexp_replace(t, E'\n+STEPS\n1\\. ', E'\n' || c_rule || '1. '), updated_at = now() WHERE id = a.id;
  END LOOP;
END $instr$;

COMMIT;
