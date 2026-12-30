-- DBL-0364: Fix unsaved-draft detection, clear txn ledger when New did not save SR, stop cancelling deferred retries.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_unsaved_draft(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'discarded.{0,80}unsaved|escape.{0,40}discarded|unsaved.{0,40}(sr|row).{0,40}discarded|no sr for this visit|cannot be used a second time|mode lov did not accept|would not accept workshop|not offered in the SR Service Type picklist|no search results|no sr or job card|sr was never saved|was not saved|discarded after';
$$;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_task_text(p_output text, p_reason text, p_error text DEFAULT NULL)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT btrim(coalesce(p_output, '') || E'\n' || coalesce(p_reason, '') || E'\n' || coalesce(p_error, ''));
$$;

DO $pvq$
DECLARE d text; old text; new text;
BEGIN
  d := pg_get_functiondef('public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)'::regprocedure);
  old := $o$  IF p_not_before IS NULL THEN
    UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Replaced: the Reception entry was changed'
     WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject AND t.status = 'queued' AND t.not_before > now();
  END IF;$o$;
  new := $n$  IF coalesce(p_wait->>'reception_changed', 'false') = 'true' THEN
    UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Replaced: the Reception entry was changed'
     WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject AND t.status = 'queued' AND t.not_before > now();
  END IF;$n$;
  IF strpos(d, 'reception_changed') = 0 THEN
    IF strpos(d, old) = 0 THEN RAISE EXCEPTION 'pv_job_card_queue cancel anchor missing'; END IF;
  d := replace(d, old, new);
    EXECUTE d;
  END IF;
END $pvq$;

DO $done$
DECLARE d text; fn text; v_ins text;
BEGIN
  v_ins := $i$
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
$i$;
  FOREACH fn IN ARRAY ARRAY['public.trg_ai_os_ev_job_card_done()', 'public.trg_ai_os_pv_job_card_done()'] LOOP
    d := pg_get_functiondef(fn::regprocedure);
    IF strpos(d, 'No saved SR after New click (DBL-0364)') > 0 THEN CONTINUE; END IF;
    IF strpos(d, E'  ELSE\n    v_action := ') = 0 THEN RAISE EXCEPTION 'done else anchor missing in %', fn; END IF;
    d := regexp_replace(d, E'  ELSE\n    v_action := ''(pv|ev)_job_card\\.needs_person'';', v_ins || E'\n  ELSE\n    v_action := ''\1_job_card.needs_person'';', 'n');
    EXECUTE d;
  END LOOP;
END $done$;

CREATE OR REPLACE FUNCTION public.trg_ai_job_card_note()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_kind text := split_part(NEW.action, '.', 2);
  v_msg text := regexp_replace(coalesce(NEW.summary, ''), '^[A-Za-z0-9]+: ', '');
  v_code text;
BEGIN
  IF v_kind = 'saved' THEN
    DELETE FROM public.ai_job_card_blocks WHERE reception_entry_id = NEW.entity_id::bigint;
    RETURN NULL;
  END IF;
  IF public.ai_os_job_card_unsaved_draft(v_msg) THEN
    v_code := 'dms';
  ELSIF public.ai_os_job_card_login_contention(v_msg) THEN
    v_code := 'session';
  ELSE
    v_code := CASE
      WHEN v_msg ~* 'already clicked|was clicked|cannot be used a second time' AND public.ai_os_job_card_unsaved_draft(v_msg) THEN 'dms'
      WHEN v_msg ~* 'already clicked|was clicked' AND v_msg ~* 'check DMS first' THEN 'clicked'
      WHEN v_msg ~* 'KM reading is missing' THEN 'km'
      WHEN v_msg ~* 'model is missing' THEN 'model'
      WHEN v_msg ~* 'chassis number is not known' THEN 'chassis'
      WHEN v_msg ~* 'employee is paused' THEN 'paused'
      WHEN v_msg ~* 'by hand|no DMS login' THEN 'hand'
      WHEN v_kind = 'blocked' AND v_msg ~* 'no gate SR yet' THEN 'gate_wait'
      WHEN v_kind = 'blocked' AND v_msg ~* 'session warning|another .*session|active session' THEN 'session'
      WHEN v_kind = 'blocked' THEN 'dms'
      ELSE 'check' END;
  END IF;
  v_msg := regexp_replace(regexp_replace(v_msg, '^job card not started, ', ''), ' / next(:| check) .*$', '');
  v_msg := regexp_replace(btrim(v_msg), '\.+$', '');
  PERFORM public.ai_job_card_block(NEW.entity_id::bigint, upper(left(NEW.action, 2)), v_code, upper(left(v_msg, 1)) || substr(v_msg, 2));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_job_card_note (%): %', NEW.entity_id, sqlerrm;
  RETURN NULL;
END $function$;

DO $instr$
DECLARE t text;
BEGIN
  SELECT instructions INTO t FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
  IF strpos(t, 'grid dropdown') = 0 AND strpos(t, 'browser_siebel_lov') > 0 THEN
    UPDATE public.ai_control_agent_registry SET instructions = replace(t,
      'For Mode, Service Type (SR type) and Pickup & Drop use browser_siebel_lov on the field ref (Siebel pick list — never type + Tab alone).',
      'For Mode, Service Type (SR type) and Pickup & Drop on the new SR row: focus the cell, then browser_siebel_lov (grid dropdown). If Mode or Service Type is still blank in the next snapshot, browser_siebel_lov again after a browser_wait.')
     WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
  END IF;
  SELECT instructions INTO t FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';
  IF strpos(t, 'browser_siebel_lov') = 0 AND strpos(t, 'Click "Service Requests:New" once') > 0 THEN
    UPDATE public.ai_control_agent_registry SET instructions = replace(t,
      '3. Click "Service Requests:New" once. In the new row click each cell, take a snapshot, type the value into its input, press Tab, wait:',
      '3. Click "Service Requests:New" once. In the new row set LOV fields with browser_siebel_lov (grid dropdown) for Mode, Service Type and Pickup & Drop; browser_fill + Tab for Chassis and KM. Wait between fields:')
     WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';
  END IF;
END $instr$;

-- RJ14: clear stranded txn, fix block, verify DMS then one retry (no reception_changed cancel).
DO $rj14$ BEGIN
  UPDATE public.ai_os_txn_ledger SET status = 'cleared', cleared_reason = 'No saved SR (DBL-0364 reconcile)', updated_at = now()
   WHERE lower(subject) = 'pv-jc:16338' AND status <> 'cleared';
  UPDATE public.ai_job_card_blocks SET code = 'dms', updated_at = now(),
    reason = 'Retry after txn ledger fix: search DMS first, then one New if still no Accident SR from SEARCH_FROM.'
   WHERE reception_entry_id = 16338;
  UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'Superseded: DBL-0364 ledger fix'
   WHERE input->>'subject' = 'pv-jc:16338' AND status IN ('queued', 'running');
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '1 minute', jsonb_build_object('reason', 'DBL-0364 after ledger clear'));
  PERFORM public.ai_os_kick_runner('dbl-0364-rj14', true);
END $rj14$;

COMMIT;