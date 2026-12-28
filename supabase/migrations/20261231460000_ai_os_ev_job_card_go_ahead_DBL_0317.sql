-- DBL-0317: the EV Accident Job Card task says that the owner's standing go-ahead covers this car.
-- The first real run (28 Dec 2026) stopped before the SR to ask for an approval that was already recorded
-- in ai_os_live_approvals. Text of the task only: same checks, same once-per-car ledger, no rows changed.
-- Rollback: supabase/sql_checks/rollback/ai_os_ev_job_card_go_ahead_rollback_DBL_0317.sql
BEGIN;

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

COMMIT;
