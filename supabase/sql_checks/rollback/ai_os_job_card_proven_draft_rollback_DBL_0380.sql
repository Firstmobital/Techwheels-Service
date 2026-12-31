-- Rollback of DBL-0380: the end-of-run rules of 31 Dec 2026 as they were live before.
BEGIN;
CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_job_card_done()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  o text := coalesce(NEW.output, ''); v_id bigint := (NEW.input->>'reception_entry_id')::bigint;
  v_res text := upper(btrim(coalesce(substring(o from '(?n)^RESULT:[ \t]*(.*)$'), '')));
  v_jc text := upper(btrim(coalesce(substring(o from '(?n)^JC:[ \t]*(.*)$'), '')));
  v_reg text := upper(regexp_replace(coalesce(substring(o from '(?n)^REG:[ \t]*(.*)$'), ''), '[^A-Za-z0-9]', '', 'g'));
  v_ch text := upper(btrim(coalesce(substring(o from '(?n)^CHASSIS:[ \t]*(.*)$'), '')));
  v_reason text := btrim(coalesce(substring(o from '(?n)^REASON:[ \t]*(.*)$'), ''));
  v_clicked boolean; v_jc_clicked boolean; v_n int; v_action text; v_msg text;
  v_first timestamptz; v_checks int; v_next timestamptz;
BEGIN
  SELECT count(*) > 0, coalesce(bool_or(l.kind = 'job_card'), false) INTO v_clicked, v_jc_clicked
    FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
  IF NEW.status = 'completed' AND v_res IN ('OPENED', 'EXISTS') AND v_jc ~ '^JC-MBTPLT-JP1-\d{4}-\d{6}$'
     AND v_reg = NEW.input->>'reg' AND v_ch = NEW.input->>'chassis' AND (v_res = 'EXISTS' OR v_jc_clicked) THEN
    IF EXISTS (SELECT 1 FROM public.service_reception_entries x WHERE upper(btrim(x.jc_number)) = v_jc AND x.id <> v_id) THEN
      v_action := 'pv_job_card.needs_person'; v_msg := v_jc || ' is already on another Reception entry';
    ELSE
      UPDATE public.service_reception_entries SET jc_number = v_jc
       WHERE id = v_id AND nullif(btrim(jc_number), '') IS NULL
         AND upper(regexp_replace(reg_number, '[^A-Za-z0-9]', '', 'g')) = NEW.input->>'reg';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_action := CASE WHEN v_n = 1 THEN 'pv_job_card.saved' ELSE 'pv_job_card.needs_person' END;
      v_msg := v_jc || CASE WHEN v_n = 1 THEN ' saved on Reception' ELSE ' not saved: the Reception entry was changed meanwhile' END;
    END IF;

  ELSIF NEW.status = 'completed' AND upper(v_res) = 'WAITING' AND v_clicked
       AND coalesce(nullif(btrim(substring(o from '(?n)^SR:[ \t]*(.*)$')), ''), '') !~ '^SR-MBTPLT'
       AND (
         public.ai_os_job_card_login_contention(coalesce(v_reason, o))
         OR public.ai_os_job_card_unsaved_draft(public.ai_os_job_card_task_text(o, v_reason, NEW.error))
       ) THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'WAITING after New without saved SR (DBL-0374)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500), 'force', true)) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.blocked' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;

  ELSIF NEW.status = 'completed' AND v_res = 'WAITING' AND NOT v_clicked THEN
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.blocked' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
  

  ELSIF NEW.status = 'completed' AND upper(v_res) = 'HOLD' AND NOT v_clicked
        AND public.ai_os_job_card_login_contention(coalesce(v_reason, o)) THEN
    v_res := 'WAITING';
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN public.ai_os_ev_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500)))
           ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END END;
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'DMS login busy'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;

  ELSIF NEW.status = 'completed' AND public.ai_os_job_card_unsaved_draft(o) THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'Unsaved DMS draft (DBL-0360)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(regexp_replace(o, E'[\n\r]+', ' ', 'g'), 450);

  ELSIF NEW.status = 'failed' AND NOT v_clicked THEN
    IF public.ai_os_error_is_provider_limit(NEW.error) THEN
      UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
             claimed_at = NULL, finished_at = NULL, output = NULL,
             not_before = public.ai_os_provider_limit_retry_at(NEW.error)
       WHERE id = NEW.id;
      v_action := 'pv_job_card.retry';
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: queued on same task (provider limit)';
    ELSE
      v_msg := public.ai_os_pv_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');
      v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.retry' ELSE 'pv_job_card.needs_person' END;
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: ' || v_msg;
    END IF;


  ELSIF NEW.status = 'completed' AND upper(v_res) = 'HOLD' AND v_clicked
       AND public.ai_os_job_card_unsaved_draft(public.ai_os_job_card_task_text(o, v_reason, NEW.error))
       AND coalesce(nullif(btrim(substring(o from '(?n)^JC:[ \t]*(.*)$')), ''), '') !~ '^JC-MBTPLT-JP1-' THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'HOLD unsaved draft (DBL-0375)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_msg := public.ai_os_pv_job_card_queue(v_id, now() + interval '3 minutes', jsonb_build_object('reason', left(v_reason, 400), 'force', true));
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.blocked' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'unsaved SR after New'), 400) || ' / ' || v_msg;

  ELSIF NEW.status = 'completed' AND v_clicked
       AND NOT (v_res IN ('OPENED', 'EXISTS') AND v_jc ~ '^JC-MBTPLT-JP[12]-')
       AND (
         public.ai_os_job_card_unsaved_draft(public.ai_os_job_card_task_text(o, v_reason, NEW.error))
         OR (v_res = 'HOLD' AND coalesce(nullif(btrim(substring(o from '(?n)^SR:[ \t]*(.*)$')), ''), '') !~ '^SR-MBTPLT')
       ) THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'No saved SR after New click (DBL-0364)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_msg := CASE NEW.agent_id::text
      WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN public.ai_os_ev_job_card_queue(v_id, now() + interval '2 minutes')
      ELSE public.ai_os_pv_job_card_queue(v_id, now() + interval '2 minutes', jsonb_build_object('reason', left(coalesce(v_reason, o), 400))) END;
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'DMS did not keep the SR after New'), 400)
             || ' / ' || CASE WHEN v_msg = 'queued' THEN 'retry queued' ELSE v_msg END;

  ELSE
    v_action := 'pv_job_card.needs_person';
    v_msg := CASE WHEN v_clicked THEN 'New SR or New Job Card was clicked, check DMS first. ' ELSE '' END
             || coalesce(nullif(v_reason, ''), NEW.error, 'the report did not prove a job card number');
  END IF;
  PERFORM public.ai_os_log('system', v_action, 'reception_entry', v_id::text, (NEW.input->>'reg') || ': ' || v_msg,
                           jsonb_build_object('task_id', NEW.id, 'result', v_res), NEW.agent_id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_pv_job_card_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.trg_ai_os_ev_job_card_done()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  o text := coalesce(NEW.output, ''); v_id bigint := (NEW.input->>'reception_entry_id')::bigint;
  v_res text := upper(btrim(coalesce(substring(o from '(?n)^RESULT:[ \t]*(.*)$'), '')));
  v_jc text := upper(btrim(coalesce(substring(o from '(?n)^JC:[ \t]*(.*)$'), '')));
  v_reg text := upper(regexp_replace(coalesce(substring(o from '(?n)^REG:[ \t]*(.*)$'), ''), '[^A-Za-z0-9]', '', 'g'));
  v_ch text := upper(btrim(coalesce(substring(o from '(?n)^CHASSIS:[ \t]*(.*)$'), '')));
  v_reason text := btrim(coalesce(substring(o from '(?n)^REASON:[ \t]*(.*)$'), ''));
  v_clicked boolean; v_jc_clicked boolean; v_n int; v_action text; v_msg text;
  v_first timestamptz; v_checks int; v_next timestamptz;
BEGIN
  SELECT count(*) > 0, coalesce(bool_or(l.kind = 'job_card'), false) INTO v_clicked, v_jc_clicked
    FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
  IF NEW.status = 'completed' AND v_res IN ('OPENED', 'EXISTS') AND v_jc ~ '^JC-MBTPLT-JP2-\d{4}-\d{6}$'
     AND v_reg = NEW.input->>'reg' AND v_ch = NEW.input->>'chassis' AND (v_res = 'EXISTS' OR v_jc_clicked) THEN
    IF EXISTS (SELECT 1 FROM public.service_reception_entries x WHERE upper(btrim(x.jc_number)) = v_jc AND x.id <> v_id) THEN
      v_action := 'ev_job_card.needs_person'; v_msg := v_jc || ' is already on another Reception entry';
    ELSE
      UPDATE public.service_reception_entries SET jc_number = v_jc
       WHERE id = v_id AND nullif(btrim(jc_number), '') IS NULL
         AND upper(regexp_replace(reg_number, '[^A-Za-z0-9]', '', 'g')) = NEW.input->>'reg';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_action := CASE WHEN v_n = 1 THEN 'ev_job_card.saved' ELSE 'ev_job_card.needs_person' END;
      v_msg := v_jc || CASE WHEN v_n = 1 THEN ' saved on Reception' ELSE ' not saved: the Reception entry was changed meanwhile' END;
    END IF;
  ELSIF NEW.status = 'completed' AND v_res = 'WAITING' AND NOT v_clicked THEN
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_ev_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'ev_job_card.blocked' ELSE 'ev_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
  

  ELSIF NEW.status = 'completed' AND upper(v_res) = 'HOLD' AND NOT v_clicked
        AND public.ai_os_job_card_login_contention(coalesce(v_reason, o)) THEN
    v_res := 'WAITING';
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN public.ai_os_ev_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500)))
           ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END END;
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'DMS login busy'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;

  ELSIF NEW.status = 'completed' AND public.ai_os_job_card_unsaved_draft(o) THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'Unsaved DMS draft (DBL-0360)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(regexp_replace(o, E'[\n\r]+', ' ', 'g'), 450);

  ELSIF NEW.status = 'failed' AND NOT v_clicked THEN
    IF public.ai_os_error_is_provider_limit(NEW.error) THEN
      UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
             claimed_at = NULL, finished_at = NULL, output = NULL,
             not_before = public.ai_os_provider_limit_retry_at(NEW.error)
       WHERE id = NEW.id;
      v_action := 'ev_job_card.retry';
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: queued on same task (provider limit)';
    ELSE
      v_msg := public.ai_os_ev_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');
      v_action := CASE WHEN v_msg = 'queued' THEN 'ev_job_card.retry' ELSE 'ev_job_card.needs_person' END;
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: ' || v_msg;
    END IF;

  ELSIF NEW.status = 'completed' AND v_clicked
       AND NOT (v_res IN ('OPENED', 'EXISTS') AND v_jc ~ '^JC-MBTPLT-JP[12]-')
       AND (
         public.ai_os_job_card_unsaved_draft(public.ai_os_job_card_task_text(o, v_reason, NEW.error))
         OR (v_res = 'HOLD' AND coalesce(nullif(btrim(substring(o from '(?n)^SR:[ \t]*(.*)$')), ''), '') !~ '^SR-MBTPLT')
       ) THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'No saved SR after New click (DBL-0364)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_msg := CASE NEW.agent_id::text
      WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN public.ai_os_ev_job_card_queue(v_id, now() + interval '2 minutes')
      ELSE public.ai_os_pv_job_card_queue(v_id, now() + interval '2 minutes', jsonb_build_object('reason', left(coalesce(v_reason, o), 400))) END;
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'DMS did not keep the SR after New'), 400)
             || ' / ' || CASE WHEN v_msg = 'queued' THEN 'retry queued' ELSE v_msg END;

  ELSE
    v_action := 'ev_job_card.needs_person';
    v_msg := CASE WHEN v_clicked THEN 'New SR or New Job Card was clicked, check DMS first. ' ELSE '' END
             || coalesce(nullif(v_reason, ''), NEW.error, 'the report did not prove a job card number');
  END IF;
  PERFORM public.ai_os_log('system', v_action, 'reception_entry', v_id::text, (NEW.input->>'reg') || ': ' || v_msg,
                           jsonb_build_object('task_id', NEW.id, 'result', v_res), NEW.agent_id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_ev_job_card_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

DO $q$ DECLARE fn text; BEGIN
  FOREACH fn IN ARRAY ARRAY['public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)', 'public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb)'] LOOP
    EXECUTE replace(pg_get_functiondef(fn::regprocedure), 'WHEN p_wait->>''recover'' IS NULL AND EXISTS (', 'WHEN EXISTS (');
  END LOOP;
END $q$;
-- The two lines about job_card_draft_check go; the shorter pick list lines stay (they fit the old tool too).
UPDATE public.ai_control_agent_registry SET instructions = regexp_replace(instructions, E'- New refused as already used[^\n]*\n- If browser_siebel_lov fails[^\n]*\n', ''), updated_at = now()
 WHERE id IN ('e7a0c0de-0322-4000-a000-000000000001', 'e7a0c0de-0310-4000-a000-000000000001');
DROP FUNCTION public.ai_os_job_card_finish(public.ai_os_tasks, text);
DROP FUNCTION public.ai_os_job_card_technical(text);
DROP FUNCTION public.ai_os_job_card_draft_clear(uuid, text, uuid, jsonb);
COMMIT;
