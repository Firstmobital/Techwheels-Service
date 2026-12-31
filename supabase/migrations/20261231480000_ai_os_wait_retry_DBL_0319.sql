-- DBL-0319: a blocked AI task checks again by itself until the block is gone.
-- Standard for every AI employee: ai_os_wait_next() gives the time of the next check. Default: after 30 min, 1 h, 2 h,
-- then every 3 h, 09:30-19:00 India time, 5 days at most. Per employee: access.wait_retry.
-- The next check is a queued task with not_before: the agent host sleeps until then.
-- First user: EV Accident Job Card (RESULT: WAITING, only if no New button was clicked).
--   Reception edited: checked at once. Job card number filled or no longer Accident: the planned check is cancelled.
-- ai_os_cron_runner_tick: a task planned for later no longer calls the runner every minute.
-- Rollback: supabase/sql_checks/rollback/ai_os_wait_retry_rollback_DBL_0319.sql
BEGIN;

-- p_since: when the task was blocked first; p_checks: checks done so far. NULL = stop, a person must look.
CREATE OR REPLACE FUNCTION public.ai_os_wait_next(p_agent uuid, p_since timestamptz, p_checks integer)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  cfg jsonb := '{"after_minutes": [30, 60, 120, 180], "from": "09:30", "to": "19:00", "days": 5}'::jsonb
    || coalesce((SELECT a.access->'wait_retry' FROM public.ai_control_agent_registry a WHERE a.id = p_agent), '{}'::jsonb);
  steps jsonb := cfg->'after_minutes';
  t timestamp;
BEGIN
  t := (now() + make_interval(mins => (steps->>(least(greatest(p_checks, 1), jsonb_array_length(steps)) - 1))::int)) AT TIME ZONE 'Asia/Kolkata';
  IF t::time > (cfg->>'to')::time THEN t := (t::date + 1) + (cfg->>'from')::time;
  ELSIF t::time < (cfg->>'from')::time THEN t := t::date + (cfg->>'from')::time; END IF;
  IF t AT TIME ZONE 'Asia/Kolkata' > p_since + make_interval(days => (cfg->>'days')::int) THEN RETURN NULL; END IF;
  RETURN t AT TIME ZONE 'Asia/Kolkata';
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_wait_next(uuid, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_wait_next(uuid, timestamptz, integer) TO service_role;

DROP FUNCTION IF EXISTS public.ai_os_ev_job_card_queue(bigint, timestamptz);
CREATE OR REPLACE FUNCTION public.ai_os_ev_job_card_queue(p_entry bigint, p_not_before timestamptz DEFAULT NULL, p_wait jsonb DEFAULT NULL)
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
  -- Reception was edited while a re-check was planned: drop the plan and start now with the new values.
  IF p_not_before IS NULL THEN
    UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Replaced: the Reception entry was changed'
     WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject AND t.status = 'queued' AND t.not_before > now();
  END IF;
  IF EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
               AND t.status NOT IN ('completed', 'failed', 'cancelled')) THEN RETURN 'already_queued'; END IF;
  v_why := CASE
    WHEN a.status = 'paused' THEN 'the AI employee is paused'
    WHEN EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> 'cleared')
      THEN 'an earlier run already clicked New SR or New Job Card: check DMS by hand'
    WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND t.status IN ('completed', 'failed') AND coalesce(t.output, '') !~ '(?n)^RESULT:[ \t]*WAITING') >= 3 THEN 'tried 3 times: open it by hand'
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
    jsonb_build_object('subject', v_subject, 'live', true, 'supervised', true, 'reception_entry_id', e.id, 'reg', v_reg, 'chassis', v_ch[1], 'km', e.km_reading)
      || CASE WHEN p_wait IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('wait', p_wait) END)
  RETURNING id INTO v_task;
  -- The owner's standing go-ahead (25 Dec 2026), for this one car and this workflow only.
  INSERT INTO public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, row_key, source, note, "authorization")
  VALUES (v_task, v_task, c_agent, v_subject, e.id::text, 'auto', 'Reception entry: Accident + EV',
          jsonb_build_object('table', 'service_reception_entries'));
  RETURN 'queued';
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb) TO service_role;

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
    -- Blocked by something that can clear: look again later, by itself.
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_ev_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'ev_job_card.blocked' ELSE 'ev_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
  ELSIF NEW.status = 'failed' AND NOT v_clicked THEN
    v_msg := public.ai_os_ev_job_card_queue(v_id, now() + interval '15 minutes', NEW.input->'wait');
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

-- Nothing left to do for this entry: cancel the planned check.
CREATE OR REPLACE FUNCTION public.trg_ai_os_ev_job_card_stop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Not needed any more: job card number filled or not an Accident entry'
   WHERE t.agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND t.input->>'subject' = 'ev-jc:' || NEW.id AND t.status = 'queued';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_ev_job_card_stop (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_ev_job_card_stop() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_ai_os_ev_job_card_stop ON public.service_reception_entries;
CREATE TRIGGER zz_ai_os_ev_job_card_stop AFTER UPDATE OF jc_number, service_type ON public.service_reception_entries
  FOR EACH ROW WHEN (lower(btrim(OLD.service_type)) = 'accident' AND nullif(btrim(OLD.jc_number), '') IS NULL
    AND (nullif(btrim(NEW.jc_number), '') IS NOT NULL OR lower(btrim(NEW.service_type)) IS DISTINCT FROM 'accident'))
  EXECUTE FUNCTION public.trg_ai_os_ev_job_card_stop();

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
      WHERE t.status = 'running' OR (t.status = 'queued' AND (t.not_before IS NULL OR t.not_before <= now()))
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
  UPDATE public.ai_control_agent_registry SET instructions = replace(replace(replace(replace(instructions, $a$(another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message.$a$, $b$(another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message. Exception: for a "Session Warning" report WAITING.
- WAITING is for a block that others can clear (step 2, Session Warning), and only if you have not clicked a New button. This car is then checked again later by itself. HOLD is for everything a person must look at.$b$), $a$Create nothing: HOLD, and give its SR number$a$, $b$Create nothing: sign out, report WAITING, and give its SR number$b$), $a$RESULT: OPENED or EXISTS or HOLD$a$, $b$RESULT: OPENED or EXISTS or WAITING or HOLD$b$), $a$REASON: one line, for HOLD$a$, $b$REASON: one line, for WAITING or HOLD$b$)
   WHERE id = 'e7a0c0de-0310-4000-a000-000000000001' AND position($a$(another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message.$a$ in instructions) > 0 AND position($a$Create nothing: HOLD, and give its SR number$a$ in instructions) > 0 AND position($a$RESULT: OPENED or EXISTS or HOLD$a$ in instructions) > 0 AND position($a$REASON: one line, for HOLD$a$ in instructions) > 0;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'the instructions are not the expected text'; END IF;
END $do$;

COMMIT;
