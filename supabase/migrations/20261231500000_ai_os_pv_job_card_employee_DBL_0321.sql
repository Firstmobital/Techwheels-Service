-- DBL-0321: AI employee "PV Accident Job Card", the PV twin of "EV Accident Job Card" (DBL-0310, 0316 to 0320).
-- A Reception entry with service type Accident, a model that is not EV, a KM reading and no job card number queues ONE task.
-- The employee opens the job card in the Tata PV workshop DMS and this file's trigger writes the number back.
-- Different from EV: the gate system makes most PV SRs, so the first look waits 30 minutes and a new SR is allowed after 60.
-- Installed switched OFF (access.pv_job_card.enabled = false). The DMS password is NOT here: it belongs in the AI OS vault
-- as "tata-pv-dms-workshop". Nothing of the EV employee is changed.
-- Rollback: supabase/sql_checks/rollback/ai_os_pv_job_card_employee_rollback_DBL_0321.sql
BEGIN;

INSERT INTO public.ai_control_agent_registry
  (id, name, department, provider, role, model, execution_environment, execution_mode, tools, max_turns, timeout_seconds, monthly_budget_usd, created_by, access, instructions)
SELECT 'e7a0c0de-0321-4000-a000-000000000001', 'PV Accident Job Card', 'Service', 'Claude Code',
  'Opens job cards for accident PV cars in the Tata PV workshop DMS', '', 'agent_host', 'manual', '{browser}', 50, 1500, 25,
  (SELECT u.id FROM public.users u WHERE u.role = 'admin' AND u.is_active IS TRUE ORDER BY u.created_at LIMIT 1),
  $j${
    "modules": [], "branches": [], "operations": ["read", "browser_act"], "include_contact_details": false,
    "browser": {
      "allowed_hosts": ["carsdms.inservices.tatamotors.com"],
      "start_url": "https://carsdms.inservices.tatamotors.com/siebel/app/workshop/enu?SWECmd=Start",
      "credentials": ["tata-pv-dms-workshop"], "login": {"credential": "tata-pv-dms-workshop"},
      "deny_texts": ["Delete", "Invoice", "Cancel SR", "Cancel Job", "Close Job", "Generate OTP", "Payment", "Change Password"],
      "approve_texts": [], "approve_keys": [], "edit_approval": false, "auto_recover": false,
      "txn_actions": {"Service Requests:New": "service_request", "Job Card:New Job Card": "job_card"},
      "accept_dialogs": {"Job Card:New Job Card": ["Please click on Estimate button to get the Parts and labor Estimates", "SR changes are not allowed after job card creation"]}
    },
    "workflow_authorization": {"enabled": true, "workflow": "PV accident job card", "texts": ["Service Requests:New", "Job Card:New Job Card"]},
    "pv_job_card": {"enabled": false, "since": null, "branches": ["Sitapura"], "first_check_minutes": 30, "new_sr_after_minutes": 60}
  }$j$::jsonb,
  $t$You open ONE job card for ONE accident PV (petrol, diesel or CNG) car in the Tata PV workshop DMS (Siebel). The task gives REG, CHASSIS, KM, NOW, SEARCH_FROM and NEW_SR. Use only these values; never guess or change one. When the task is done, sign out and stop.

SAFETY
- Never open a second Service Request (SR) or job card (JC). "Service Requests:New" and "Job Card:New Job Card" each work once per car.
- If a login is refused, an OTP is asked, a "Session Warning" (another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message. Exception: for a "Session Warning" report WAITING; never end the other session.
- WAITING is for a block that others can clear (step 2, Session Warning), and only if you have not clicked a New button. This car is then checked again later by itself. HOLD is for everything a person must look at.
- Do not open iHelp panes. Do not open GotoView addresses. Do not use the home page "Add & Go". Do not print, estimate, invoice, or change customer data.
- Siebel is slow: after each click use browser_wait 3 to 5 seconds, then take a new browser_snapshot. Refs change every time.

STEPS
1. browser_open (start page), then browser_login. The home page says "Welcome Back".
2. Click the "Service Request" tab. In the search form fill only Registration No. = REG (leave SR Date empty), then click "Search:Go". Check these in order:
   a. An older row (dated before SEARCH_FROM) that is not Closed or Cancelled: DMS allows no new SR while it is open. Create nothing, sign out. If it is SR type Accident with a Job Card #, report HOLD (it may be this same visit); otherwise report WAITING. Give its SR number, date, type and Job Card # in REASON.
   b. Ignore all other older rows, and ignore Cancelled rows. The rules below are for rows dated SEARCH_FROM or later.
   c. A row with another service type that is not Closed, or more than one Accident row: HOLD.
   d. An Accident row that is Closed: HOLD, and give its SR and Job Card # in REASON. The car may have come again; do not report EXISTS.
   e. An Accident row that already has a Job Card #: create nothing. Report EXISTS with that number.
   f. An Accident row without a Job Card #: this is the SR the gate system made. Click that row (the first row is selected by itself, it may be another SR) and open it, then go to step 4. Do not make a new SR.
   g. Nothing left, or "No Records": if NEW_SR is no, the gate system may still make the SR: sign out and report WAITING with REASON "no gate SR yet". If NEW_SR is yes, go to step 3.
3. Click "Service Requests:New" once. In the new row click each cell, take a snapshot, type the value into its input, press Tab, wait:
   Mode = Workshop; Service Type (SR type) = Accident; Chassis No. = CHASSIS; Current KM = KM; Pickup & Drop = Not Required.
   After the chassis, DMS fills the registration number, customer and insurer. The registration number must equal REG and the chassis must equal CHASSIS; otherwise press Escape and HOLD.
   Press Control+s. Read the new SR number (SR-MbtPlt/JP1-...).
4. On the open SR, REG and CHASSIS must equal the task. Fill Mode, Current KM and Pickup & Drop as in step 3 only if they are empty. If Current KM is already filled and is not KM, HOLD with both values: one of them is wrong. If DMS refuses KM, HOLD with its message. In Customer Complaints, if no line is there, click "Customer Complaints:New", set the complaint code to ACR (Accident Repairs), press Tab, press Control+s.
5. On the SR always type SA Attended Date/Time yourself (dd/mm/yyyy hh:mm AM/PM, India time), then Tab, also when a value is already shown: DMS shows one that is not stored and then refuses the job card. Use NOW from the task, or the SR's own created time if that is later. DMS refuses a time later than its own clock: if it does, type the time its message shows, without seconds. Fill, if empty: Labour Rate List = Jaipur-MbtPlt-3000840 Oct-18 Rate List; Parts Price List = SPARES PRICE LIST FOR PCBU. Leave a list that is already filled. Press Control+s and check that all three stayed.
6. Check once more: SR type Accident, REG, CHASSIS, KM, and the Job Card list of this SR is empty. Then click "Job Card:New Job Card" once and wait 10 seconds. DMS asks two questions, which are answered OK for you. Campaign and Estimate notices after that are only information. If a message says fields are missing, no job card was made: do not click again, report HOLD with the message.
7. Read the Job Card # (JC-MbtPlt-JP1-...). If you cannot see it, search the SR again by REG as in step 2 and read it there.
8. Sign out: browser_open https://carsdms.inservices.tatamotors.com/siebel/app/workshop/enu?SWECmd=Logoff

If you were interrupted, start again at step 2: what already exists is found by the search.

END your answer with exactly these lines (leave a value blank if unknown):
RESULT: OPENED or EXISTS or WAITING or HOLD
REG: registration number read from the DMS screen
CHASSIS: chassis number read from the DMS screen
SR: number
JC: number read from the DMS screen
SIGNED_OUT: yes or no
REASON: one line, for WAITING or HOLD$t$
WHERE NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0321-4000-a000-000000000001');

-- Queues the task for one Reception entry, or says why not. Internal: called by the triggers.
CREATE OR REPLACE FUNCTION public.ai_os_pv_job_card_queue(p_entry bigint, p_not_before timestamptz DEFAULT NULL, p_wait jsonb DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  c_agent constant uuid := 'e7a0c0de-0321-4000-a000-000000000001';
  a public.ai_control_agent_registry; e public.service_reception_entries;
  cfg jsonb; v_reg text; v_ch text[]; v_ev boolean; v_subject text; v_task uuid; v_why text;
  v_start timestamptz; v_new_sr boolean;
BEGIN
  SELECT * INTO a FROM public.ai_control_agent_registry WHERE id = c_agent AND NOT archived;
  cfg := a.access->'pv_job_card';
  IF a.id IS NULL OR coalesce((cfg->>'enabled')::boolean, false) IS NOT TRUE THEN RETURN 'off'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ai_os_pv_job_card:' || p_entry));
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
  -- EV cars belong to the EV Accident Job Card employee (DBL-0310); this is its exact opposite.
  IF coalesce(e.model, '') ~* '\mev\M' OR coalesce(v_ev, false) THEN RETURN 'not_applicable'; END IF;

  v_subject := 'pv-jc:' || e.id;
  -- Reception was edited while a re-check was planned: drop the plan and start now with the new values.
  IF p_not_before IS NULL THEN
    UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Replaced: the Reception entry was changed'
     WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject AND t.status = 'queued' AND t.not_before > now();
  END IF;
  IF EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
               AND t.status NOT IN ('completed', 'failed', 'cancelled')) THEN RETURN 'already_queued'; END IF;
  -- The gate system makes the SR itself, up to 47 minutes after the Reception entry (seen Dec 2026). So the first look is
  -- "first_check_minutes" after the entry, and a new SR may be made only "new_sr_after_minutes" after it.
  v_start := greatest(coalesce(p_not_before, now()), e.created_at + make_interval(mins => coalesce((cfg->>'first_check_minutes')::int, 30)));
  v_new_sr := v_start >= e.created_at + make_interval(mins => coalesce((cfg->>'new_sr_after_minutes')::int, 60));
  v_why := CASE
    WHEN a.status = 'paused' THEN 'the AI employee is paused'
    WHEN EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> 'cleared')
      THEN 'an earlier run already clicked New SR or New Job Card: check DMS by hand'
    WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND t.status IN ('completed', 'failed') AND coalesce(t.output, '') !~ '(?n)^RESULT:[ \t]*WAITING') >= 3 THEN 'tried 3 times: open it by hand'
    WHEN NOT coalesce(cfg->'branches' ? e.branch, false) THEN 'no DMS login for branch ' || coalesce(e.branch, '-')
    WHEN nullif(btrim(e.model), '') IS NULL THEN 'model is missing, so EV or PV is not certain'
    WHEN coalesce(e.km_reading, 0) <= 0 THEN 'KM reading is missing'
    WHEN coalesce(cardinality(v_ch), 0) <> 1 THEN 'chassis number is not known for this car'
    WHEN e.source = 'Driver Pickup' THEN 'car came by driver pickup: open it by hand'
  END;
  IF v_why IS NOT NULL THEN
    PERFORM public.ai_os_log('system', 'pv_job_card.waiting', 'reception_entry', e.id::text, v_reg || ': job card not started, ' || v_why, '{}'::jsonb, c_agent);
    RETURN v_why;
  END IF;

  INSERT INTO public.ai_os_tasks(title, instruction, kind, agent_id, priority, not_before, input)
  VALUES ('PV accident job card: ' || v_reg,
    format(E'Open the job card for this car.\nREG: %s\nCHASSIS: %s\nKM: %s\nNOW: %s\nSEARCH_FROM: %s\nNEW_SR: %s\n\n'
           'APPROVAL: the owner has already approved this car: a standing go-ahead of 28 Dec 2026 for accident PV cars entered in Reception, recorded for this task. '
           'It covers the steps in your instructions: "Service Requests:New" once if NEW_SR is yes, filling and saving the SR, and "Job Card:New Job Card" once. '
           'Do these without asking; nobody is waiting to answer. It covers nothing else. HOLD still applies when something does not match.', v_reg, v_ch[1], e.km_reading,
           to_char(v_start AT TIME ZONE 'Asia/Kolkata', 'DD/MM/YYYY HH12:MI AM'),
           to_char(e.created_at AT TIME ZONE 'Asia/Kolkata' - interval '3 days', 'DD/MM/YYYY'), CASE WHEN v_new_sr THEN 'yes' ELSE 'no' END),
    'event', c_agent, 7, CASE WHEN v_start > now() THEN v_start END,
    jsonb_build_object('subject', v_subject, 'live', true, 'supervised', true, 'reception_entry_id', e.id, 'reg', v_reg, 'chassis', v_ch[1], 'km', e.km_reading)
      || CASE WHEN p_wait IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('wait', p_wait) END)
  RETURNING id INTO v_task;
  -- The owner's standing go-ahead (28 Dec 2026), for this one car and this workflow only.
  INSERT INTO public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, row_key, source, note, "authorization")
  VALUES (v_task, v_task, c_agent, v_subject, e.id::text, 'auto', 'Reception entry: Accident + PV',
          jsonb_build_object('table', 'service_reception_entries'));
  RETURN 'queued';
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb) TO service_role;

-- A problem here must never stop Reception from saving.
CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_job_card_reception()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  PERFORM public.ai_os_pv_job_card_queue(NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_pv_job_card (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_pv_job_card_reception() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_ai_os_pv_job_card ON public.service_reception_entries;
CREATE TRIGGER zz_ai_os_pv_job_card AFTER INSERT OR UPDATE OF service_type, km_reading, model, reg_number ON public.service_reception_entries
  FOR EACH ROW WHEN (lower(btrim(NEW.service_type)) = 'accident' AND nullif(btrim(NEW.jc_number), '') IS NULL)
  EXECUTE FUNCTION public.trg_ai_os_pv_job_card_reception();

-- Job card number filled by a person, or no longer an Accident entry: drop the planned check.
CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_job_card_stop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Not needed any more: job card number filled or not an Accident entry'
   WHERE t.agent_id = 'e7a0c0de-0321-4000-a000-000000000001' AND t.input->>'subject' = 'pv-jc:' || NEW.id AND t.status = 'queued';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_pv_job_card_stop (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_pv_job_card_stop() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_ai_os_pv_job_card_stop ON public.service_reception_entries;
CREATE TRIGGER zz_ai_os_pv_job_card_stop AFTER UPDATE OF jc_number, service_type ON public.service_reception_entries
  FOR EACH ROW WHEN (lower(btrim(OLD.service_type)) = 'accident' AND nullif(btrim(OLD.jc_number), '') IS NULL
    AND (nullif(btrim(NEW.jc_number), '') IS NOT NULL OR lower(btrim(NEW.service_type)) IS DISTINCT FROM 'accident'))
  EXECUTE FUNCTION public.trg_ai_os_pv_job_card_stop();

-- When the run ends: save a proven number, check a blocked car again later, retry a run that changed nothing, or leave it for a person.
CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_job_card_done()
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
  ELSIF NEW.status = 'completed' AND v_res = 'WAITING' AND NOT v_clicked THEN
    -- Blocked by something that can clear: look again later, by itself.
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.blocked' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
  ELSIF NEW.status = 'failed' AND NOT v_clicked THEN
    v_msg := public.ai_os_pv_job_card_queue(v_id, now() + interval '15 minutes', NEW.input->'wait');
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.retry' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: ' || v_msg;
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
REVOKE ALL ON FUNCTION public.trg_ai_os_pv_job_card_done() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ai_os_pv_job_card_done ON public.ai_os_tasks;
CREATE TRIGGER ai_os_pv_job_card_done AFTER UPDATE OF status ON public.ai_os_tasks
  FOR EACH ROW WHEN (NEW.agent_id = 'e7a0c0de-0321-4000-a000-000000000001'::uuid AND NEW.input ? 'reception_entry_id'
    AND NEW.status IN ('completed', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.trg_ai_os_pv_job_card_done();

COMMIT;
