-- DBL-0310: AI employee "EV Accident Job Card".
-- A Reception entry with service type Accident, an EV model, a KM reading and no job card number queues ONE task.
-- The employee opens the job card in the Tata EV workshop DMS and this file's trigger writes the number back.
-- Installed switched OFF (access.ev_job_card.enabled = false): it needs the browser host from the same change
-- (access.browser.accept_dialogs). The DMS password is NOT here: it is in the AI OS vault as "tata-ev-dms-workshop".
-- Rollback: supabase/sql_checks/rollback/ai_os_ev_job_card_employee_rollback_DBL_0310.sql
BEGIN;

INSERT INTO public.ai_control_agent_registry
  (id, name, department, provider, role, model, execution_environment, execution_mode, tools, max_turns, timeout_seconds, monthly_budget_usd, created_by, access, instructions)
SELECT 'e7a0c0de-0310-4000-a000-000000000001', 'EV Accident Job Card', 'Service', 'Claude Code',
  'Opens job cards for accident EV cars in the Tata EV workshop DMS', '', 'agent_host', 'manual', '{browser}', 50, 1500, 25,
  (SELECT u.id FROM public.users u WHERE u.role = 'admin' AND u.is_active IS TRUE ORDER BY u.created_at LIMIT 1),
  $j${
    "modules": [], "branches": [], "operations": ["read", "browser_act"], "include_contact_details": false,
    "browser": {
      "allowed_hosts": ["evcarsdms.inservices.tatamotors.com"],
      "start_url": "https://evcarsdms.inservices.tatamotors.com/siebel/app/workshop/enu?SWECmd=Start",
      "credentials": ["tata-ev-dms-workshop"], "login": {"credential": "tata-ev-dms-workshop"},
      "deny_texts": ["Delete", "Invoice", "Cancel SR", "Cancel Job", "Close Job", "Generate OTP", "Payment", "Change Password"],
      "approve_texts": [], "approve_keys": [], "edit_approval": false, "auto_recover": false,
      "txn_actions": {"Service Requests:New": "service_request", "Job Card:New Job Card": "job_card"},
      "accept_dialogs": {"Job Card:New Job Card": ["Please click on Estimate button to get the Parts and labor Estimates", "SR changes are not allowed after job card creation"]}
    },
    "workflow_authorization": {"enabled": true, "workflow": "EV accident job card", "texts": ["Service Requests:New", "Job Card:New Job Card"]},
    "ev_job_card": {"enabled": false, "since": null, "branches": ["Sitapura"]}
  }$j$::jsonb,
  $t$You open ONE job card for ONE accident EV car in the Tata EV workshop DMS (Siebel). The task gives REG, CHASSIS, KM and today's date. Use only these values; never guess or change one. When the task is done, sign out and stop.

SAFETY
- Never open a second Service Request (SR) or job card (JC). "Service Requests:New" and "Job Card:New Job Card" each work once per car.
- If a login is refused, an OTP is asked, a "Session Warning" (another active session) appears, or a value on screen does not match the task: change nothing more, sign out if signed in, and report HOLD with the exact message.
- Do not open iHelp panes. Do not open GotoView addresses. Do not use the home page "Add & Go". Do not print, estimate, invoice, or change customer data.
- Siebel is slow: after each click use browser_wait 3 to 5 seconds, then take a new browser_snapshot. Refs change every time.

STEPS
1. browser_open (start page), then browser_login. The home page says "Welcome Back".
2. Click the "Service Request" tab. In the search form fill Registration No. = REG and SR Date = ">= " and the SEARCH_FROM date, then click "Search:Go".
   - "No Records" on the list: there is nothing yet, go to step 3.
   - A row for REG with SR type Accident that already has a Job Card #: do not create anything. Report EXISTS with that number.
   - A row for REG with SR type Accident and no Job Card # (the gate app often makes it): open that SR and go to step 4. Do not make a new SR. Fill only what is empty; Current KM must be KM.
   - A row with another service type, or more than one possible row: HOLD.
3. Click "Service Requests:New" once. In the new row click each cell, take a snapshot, type the value into its input, press Tab, wait:
   Mode = Workshop; Service Type (SR type) = Accident; Chassis No. = CHASSIS; Current KM = KM; Pickup & Drop = Not Required.
   After the chassis, DMS fills the registration number, customer and insurer. The registration number must equal REG and the chassis must equal CHASSIS; otherwise press Escape and HOLD.
   Press Control+s. Read the new SR number (SR-MbtPlt/...).
4. Open the SR. In Customer Complaints, if no line is there, click "Customer Complaints:New", set the complaint code to ACR (Accident Repairs), press Tab, press Control+s.
5. On the SR fill, if empty: SA Attended Date/Time = NOW from the task moved forward to the current time (dd/mm/yyyy hh:mm AM/PM, India time); Labour Rate List = Jaipur-MbtPlt-500A840 Oct-18 Rate List; Parts Price List = SPARES PRICE LIST FOR TPEM. Press Control+s and check that all three stayed.
6. Check once more: SR type Accident, REG, CHASSIS, KM. Then click "Job Card:New Job Card" once and wait 10 seconds. DMS asks two questions, which are answered OK for you. If a message says fields are missing, no job card was made: do not click again, report HOLD with the message.
7. Read the Job Card # (JC-MbtPlt-JP2-...). If you cannot see it, search the SR again by REG as in step 2 and read it there.
8. Sign out: browser_open https://evcarsdms.inservices.tatamotors.com/siebel/app/workshop/enu?SWECmd=Logoff

If you were interrupted, start again at step 2: what already exists is found by the search.

END your answer with exactly these lines (leave a value blank if unknown):
RESULT: OPENED or EXISTS or HOLD
REG: registration number read from the DMS screen
CHASSIS: chassis number read from the DMS screen
SR: number
JC: number read from the DMS screen
SIGNED_OUT: yes or no
REASON: one line, for HOLD$t$
WHERE NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0310-4000-a000-000000000001');

-- Queues the task for one Reception entry, or says why not. Internal: called by the trigger and by the retry.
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
    format(E'Open the job card for this car.\nREG: %s\nCHASSIS: %s\nKM: %s\nNOW: %s\nSEARCH_FROM: %s', v_reg, v_ch[1], e.km_reading,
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

-- A problem here must never stop Reception from saving.
CREATE OR REPLACE FUNCTION public.trg_ai_os_ev_job_card_reception()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  PERFORM public.ai_os_ev_job_card_queue(NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_ev_job_card (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_ev_job_card_reception() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_ai_os_ev_job_card ON public.service_reception_entries;
CREATE TRIGGER zz_ai_os_ev_job_card AFTER INSERT OR UPDATE OF service_type, km_reading, model, reg_number ON public.service_reception_entries
  FOR EACH ROW WHEN (lower(btrim(NEW.service_type)) = 'accident' AND nullif(btrim(NEW.jc_number), '') IS NULL)
  EXECUTE FUNCTION public.trg_ai_os_ev_job_card_reception();

-- When the run ends: save a proven number, retry a run that changed nothing, or leave it for a person.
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
REVOKE ALL ON FUNCTION public.trg_ai_os_ev_job_card_done() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ai_os_ev_job_card_done ON public.ai_os_tasks;
CREATE TRIGGER ai_os_ev_job_card_done AFTER UPDATE OF status ON public.ai_os_tasks
  FOR EACH ROW WHEN (NEW.agent_id = 'e7a0c0de-0310-4000-a000-000000000001'::uuid AND NEW.input ? 'reception_entry_id'
    AND NEW.status IN ('completed', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.trg_ai_os_ev_job_card_done();

COMMIT;
