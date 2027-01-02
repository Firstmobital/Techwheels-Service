-- Run after the migration, in one transaction. Always ends with an error, so nothing is kept: "DBL-0401 OK ..." is a pass.
DO $t$
DECLARE
  c_agent constant uuid := 'e7a0c0de-0322-4000-a000-000000000001';
  v_e bigint := 17417; -- a finished PV accident entry (RJ60CB4821)
  k public.ai_os_tasks; r text; m1 numeric; m2 numeric; m3 numeric; m4 numeric;
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true); -- no triggers, this transaction only
  UPDATE public.service_reception_entries SET jc_number = NULL, created_at = now() WHERE id = v_e;
  DELETE FROM public.ai_job_card_blocks WHERE reception_entry_id = v_e;
  UPDATE public.ai_os_txn_ledger SET status = 'cleared' WHERE lower(subject) = 'pv-jc:' || v_e;
  r := public.ai_os_pv_job_card_queue(v_e);
  SELECT * INTO k FROM public.ai_os_tasks WHERE agent_id = c_agent AND input->>'subject' = 'pv-jc:' || v_e AND status = 'queued';
  IF r <> 'queued' OR k.not_before IS NOT NULL OR k.instruction !~ 'NEW_SR: no' THEN RAISE EXCEPTION 'first look: % % %', r, k.not_before, left(k.instruction, 200); END IF;

  -- first look ends with no gate SR, 3 minutes after the entry
  UPDATE public.service_reception_entries SET created_at = now() - interval '3 minutes' WHERE id = v_e;
  DELETE FROM public.ai_os_live_approvals WHERE task_id = k.id; DELETE FROM public.ai_os_tasks WHERE id = k.id;
  k.status := 'completed'; k.output := E'RESULT: WAITING\nREG:\nCHASSIS:\nSR:\nJC:\nSIGNED_OUT: yes\nREASON: no gate SR yet';
  PERFORM public.ai_os_job_card_finish(k, 'PV');
  SELECT * INTO STRICT k FROM public.ai_os_tasks WHERE agent_id = c_agent AND input->>'subject' = 'pv-jc:' || v_e AND status = 'queued';
  m1 := extract(epoch FROM k.not_before - now()) / 60;
  IF k.instruction !~ 'NEW_SR: no' THEN RAISE EXCEPTION 'second look must not make an SR'; END IF;

  -- second look ends 36 minutes after the entry
  UPDATE public.service_reception_entries SET created_at = now() - interval '36 minutes' WHERE id = v_e;
  DELETE FROM public.ai_os_live_approvals WHERE task_id = k.id; DELETE FROM public.ai_os_tasks WHERE id = k.id;
  k.status := 'completed'; k.output := E'RESULT: WAITING\nREASON: no gate SR yet';
  PERFORM public.ai_os_job_card_finish(k, 'PV');
  SELECT * INTO STRICT k FROM public.ai_os_tasks WHERE agent_id = c_agent AND input->>'subject' = 'pv-jc:' || v_e AND status = 'queued';
  m2 := extract(epoch FROM k.not_before - now()) / 60;
  IF k.instruction !~ 'NEW_SR: yes' OR round(m2) <> 24 THEN RAISE EXCEPTION 'third look: % min, %', m2, left(k.instruction, 200); END IF;

  -- past the hour: normal times, never an immediate loop
  UPDATE public.service_reception_entries SET created_at = now() - interval '70 minutes' WHERE id = v_e;
  DELETE FROM public.ai_os_live_approvals WHERE task_id = k.id; DELETE FROM public.ai_os_tasks WHERE id = k.id;
  k.status := 'completed'; k.output := E'RESULT: WAITING\nREASON: no gate SR yet';
  PERFORM public.ai_os_job_card_finish(k, 'PV');
  SELECT extract(epoch FROM not_before - now()) / 60 INTO STRICT m3 FROM public.ai_os_tasks WHERE agent_id = c_agent AND input->>'subject' = 'pv-jc:' || v_e AND status = 'queued';
  IF m3 < 29 THEN RAISE EXCEPTION 'after the hour: % min', m3; END IF;

  -- another reason keeps its own time
  UPDATE public.service_reception_entries SET created_at = now() - interval '50 minutes' WHERE id = v_e;
  SELECT * INTO STRICT k FROM public.ai_os_tasks WHERE agent_id = c_agent AND input->>'subject' = 'pv-jc:' || v_e AND status = 'queued';
  DELETE FROM public.ai_os_live_approvals WHERE task_id = k.id; DELETE FROM public.ai_os_tasks WHERE id = k.id;
  k.status := 'completed'; k.input := k.input - 'wait'; k.output := E'RESULT: WAITING\nREASON: Session Warning';
  PERFORM public.ai_os_job_card_finish(k, 'PV');
  SELECT extract(epoch FROM not_before - now()) / 60 INTO STRICT m4 FROM public.ai_os_tasks WHERE agent_id = c_agent AND input->>'subject' = 'pv-jc:' || v_e AND status = 'queued';
  IF m4 < 29 THEN RAISE EXCEPTION 'other reason: % min', m4; END IF;
  RAISE EXCEPTION 'DBL-0401 OK: first look at once; then +% min, +% min, later +% min, other reason +% min', round(m1), round(m2), round(m3), round(m4);
END $t$;
