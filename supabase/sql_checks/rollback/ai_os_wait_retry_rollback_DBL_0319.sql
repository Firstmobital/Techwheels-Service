-- Rollback of DBL-0319: functions and instructions as in DBL-0318. Planned checks are cancelled.
BEGIN;

UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'DBL-0319 rolled back'
 WHERE status = 'queued' AND input ? 'wait';
DROP TRIGGER IF EXISTS zz_ai_os_ev_job_card_stop ON public.service_reception_entries;
DROP FUNCTION IF EXISTS public.trg_ai_os_ev_job_card_stop();
DROP FUNCTION IF EXISTS public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb);
CREATE OR REPLACE FUNCTION public.ai_os_ev_job_card_queue(p_entry bigint, p_not_before timestamptz DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  c_agent constant uuid := 'e7a0c0de-0310-4000-a000-000000000001';
  a public.ai_control_agent_registry; e public.service_reception_entries;
  cfg jsonb; v_reg text; v_ch text[]; v_ev boolean; v_subject text; v_task uuid; v_why text;
  ist timestamp := now() AT TIME ZONE 'Asia/Kolkata';
BEGIN
  SELECT * INTO a FROM public.ai_control_agent_registry WHERE id = c_agent AND NOT archived;
  cfg := a.access->'ev_job_card';
  IF a.id IS NULL OR coalesce((cfg->>'enabled')::boolean, false) IS NOT TRUE THEN RETURN 'off'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ai_os_ev_job_card:' || p_entry));
  SELECT * INTO e FROM public.service_reception_entries WHERE id = p_entry;
  IF e.id IS NULL OR lower(btrim(coalesce(e.service_type, ''))) <> 'accident' OR nullif(btrim(e.jc_number), '') IS NOT NULL
     OR cfg->>'since' IS NULL OR e.created_at < (cfg->>'since')::timestamptz THEN RETURN 'not_applicable'; END IF;
  v_reg := upper(regexp_replace(e.reg_number, '[^A-Za-z0-9]', '', 'g'));
  SELECT array_agg(DISTINCT upper(btrim(s.chassis_no))) FILTER (WHERE btrim(coalesce(s.chassis_no, '')) <> ''), bool_or(upper(btrim(s.powertrain_type)) = 'EV')
    INTO v_ch, v_ev FROM public.all_service_data s WHERE upper(btrim(s.vehicle_registration_number)) = v_reg;
  -- Some cars have no registration number in the service data: use their closed job cards then.
  IF v_ch IS NULL THEN
    SELECT array_agg(DISTINCT upper(btrim(j.chassis_number))) INTO v_ch FROM public.job_card_closed_data j
     WHERE upper(btrim(j.vehicle_registration_number)) = v_reg AND btrim(coalesce(j.chassis_number, '')) <> '';
  END IF;
  -- "portal" is not used: it says PV for EV cars received at Sitapura.
  IF NOT (coalesce(e.model, '') ~* '\mev\M' OR coalesce(v_ev, false)) THEN RETURN 'not_applicable'; END IF;

  v_subject := 'ev-jc:' || e.id;
  IF EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
               AND t.status NOT IN ('completed', 'failed', 'cancelled')) THEN RETURN 'already_queued'; END IF;
  v_why := CASE
    WHEN a.status = 'paused' THEN 'the AI employee is paused'
    WHEN EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> 'cleared')
      THEN 'an earlier run already clicked New SR or New Job Card: check DMS by hand'
    WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject) >= 3 THEN 'tried 3 times: open it by hand'
    WHEN NOT coalesce(cfg->'branches' ? e.branch, false) THEN 'no DMS login for branch ' || coalesce(e.branch, '-')
    WHEN coalesce(e.km_reading, 0) <= 0 THEN 'KM reading is missing'
    WHEN coalesce(cardinality(v_ch), 0) <> 1 THEN 'chassis number is not known for this car'
    WHEN e.source = 'Driver Pickup' THEN 'car came by driver pickup: open it by hand'
  END;
  IF v_why IS NOT NULL THEN
    PERFORM public.ai_os_log('system', 'ev_job_card.waiting', 'reception_entry', e.id::text, v_reg || ': job card not started, ' || v_why, '{}'::jsonb, c_agent);
    RETURN v_why;
  END IF;

  INSERT INTO public.ai_os_tasks(title, instruction, kind, agent_id, priority, not_before, input)
  VALUES ('EV accident job card: ' || v_reg,
    format(E'Open the job card for this car.\nREG: %s\nCHASSIS: %s\nKM: %s\nNOW: %s\nSEARCH_FROM: %s\n\n'
           'APPROVAL: the owner has already approved this car: a standing go-ahead of 25 Dec 2026 for accident EV cars entered in Reception, recorded for this task. '
           'It covers the steps in your instructions: "Service Requests:New" once, filling and saving that SR, and "Job Card:New Job Card" once. '
           'Do these without asking; nobody is waiting to answer. It covers nothing else. HOLD still applies when something does not match.', v_reg, v_ch[1], e.km_reading,
           to_char(ist, 'DD/MM/YYYY HH12:MI AM'), to_char(ist - interval '3 days', 'DD/MM/YYYY')),
    'event', c_agent, 7, p_not_before,
    jsonb_build_object('subject', v_subject, 'live', true, 'supervised', true, 'reception_entry_id', e.id, 'reg', v_reg, 'chassis', v_ch[1], 'km', e.km_reading))
  RETURNING id INTO v_task;
  -- The owner's standing go-ahead (25 Dec 2026), for this one car and this workflow only.
  INSERT INTO public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, row_key, source, note, "authorization")
  VALUES (v_task, v_task, c_agent, v_subject, e.id::text, 'auto', 'Reception entry: Accident + EV',
          jsonb_build_object('table', 'service_reception_entries'));
  RETURN 'queued';
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_ev_job_card_queue(bigint, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_ev_job_card_queue(bigint, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_ai_os_ev_job_card_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  o text := coalesce(NEW.output, ''); v_id bigint := (NEW.input->>'reception_entry_id')::bigint;
  v_res text := upper(btrim(coalesce(substring(o from '(?n)^RESULT:[ \t]*(.*)$'), '')));
  v_jc text := upper(btrim(coalesce(substring(o from '(?n)^JC:[ \t]*(.*)$'), '')));
  v_reg text := upper(regexp_replace(coalesce(substring(o from '(?n)^REG:[ \t]*(.*)$'), ''), '[^A-Za-z0-9]', '', 'g'));
  v_ch text := upper(btrim(coalesce(substring(o from '(?n)^CHASSIS:[ \t]*(.*)$'), '')));
  v_reason text := btrim(coalesce(substring(o from '(?n)^REASON:[ \t]*(.*)$'), ''));
  v_clicked boolean; v_jc_clicked boolean; v_n int; v_action text; v_msg text;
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
  ELSIF NEW.status = 'failed' AND NOT v_clicked THEN
    v_msg := public.ai_os_ev_job_card_queue(v_id, now() + interval '15 minutes');
    v_action := CASE WHEN v_msg = 'queued' THEN 'ev_job_card.retry' ELSE 'ev_job_card.needs_person' END;
    v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: ' || v_msg;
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

CREATE OR REPLACE FUNCTION public.ai_os_cron_runner_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  BEGIN
    PERFORM public.ai_os_runner_recover_stale(120);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'ai_os_runner_recover_stale: %', SQLERRM;
  END;

  IF NOT coalesce((SELECT s.execution_enabled FROM public.ai_os_settings s WHERE id = 1), false) THEN
    RETURN;
  END IF;

  IF NOT (
    EXISTS (
      SELECT 1 FROM public.ai_os_tasks t
      WHERE t.status IN ('queued', 'running')
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM public.ai_os_workflow_runs r
      WHERE r.status IN ('queued', 'running')
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM public.ai_os_events e
      WHERE e.created_at > now() - interval '2 minutes'
      LIMIT 1
    )
  ) THEN
    RETURN;
  END IF;

  PERFORM public.ai_os_kick_runner('cron', false);
END;
$function$;

DO $do$
DECLARE n int;
BEGIN
  UPDATE public.ai_control_agent_registry SET instructions = replace(replace(replace(replace(instructions, $a$(another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message. Exception: for a "Session Warning" report WAITING.
- WAITING is for a block that others can clear (step 2, Session Warning), and only if you have not clicked a New button. This car is then checked again later by itself. HOLD is for everything a person must look at.$a$, $b$(another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message.$b$), $a$Create nothing: sign out, report WAITING, and give its SR number$a$, $b$Create nothing: HOLD, and give its SR number$b$), $a$RESULT: OPENED or EXISTS or WAITING or HOLD$a$, $b$RESULT: OPENED or EXISTS or HOLD$b$), $a$REASON: one line, for WAITING or HOLD$a$, $b$REASON: one line, for HOLD$b$)
   WHERE id = 'e7a0c0de-0310-4000-a000-000000000001' AND position($a$(another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message. Exception: for a "Session Warning" report WAITING.
- WAITING is for a block that others can clear (step 2, Session Warning), and only if you have not clicked a New button. This car is then checked again later by itself. HOLD is for everything a person must look at.$a$ in instructions) > 0 AND position($a$Create nothing: sign out, report WAITING, and give its SR number$a$ in instructions) > 0 AND position($a$RESULT: OPENED or EXISTS or WAITING or HOLD$a$ in instructions) > 0 AND position($a$REASON: one line, for WAITING or HOLD$a$ in instructions) > 0;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'the instructions are not the expected text'; END IF;
END $do$;

DROP FUNCTION IF EXISTS public.ai_os_wait_next(uuid, timestamptz, integer);
COMMIT;
