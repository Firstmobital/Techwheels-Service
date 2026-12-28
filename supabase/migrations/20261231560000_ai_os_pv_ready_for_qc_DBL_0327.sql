-- DBL-0327: AI employee "PV Ready For QC". Once an hour (10:20 to 18:20 India time) it looks in the Tata PV workshop DMS for accident job
-- cards where the parts manager has ticked "Parts Entry Complete?", and sets their Sub Status from Open to Ready For QC.
-- The signal is the DMS tick only. The "Parts entry done" tick of the Techwheels app is NOT used (owner, 28 Dec 2026). DMS sends no
-- event and its open job card report is not imported regularly, so the employee has to look: this is the one reason for a timer.
-- Only job cards of active cars in the Repair Tracker are touched, at most 3 per run; more cars start a next run at once.
-- The browser rules refuse any other Sub Status value and any click on the tick boxes, whatever the instructions say.
-- Installed switched OFF (access.pv_ready_qc.enabled = false). A refused login or 3 failed runs in a row switch it off again.
-- Uses the saved login of the PV Accident Job Card employee; the login lease lets only one of them sign in at a time.
-- Rollback: supabase/sql_checks/rollback/ai_os_pv_ready_for_qc_rollback_DBL_0327.sql
BEGIN;

INSERT INTO public.ai_control_agent_registry
  (id, name, department, provider, role, model, execution_environment, execution_mode, tools, max_turns, timeout_seconds, monthly_budget_usd, created_by, access, instructions)
SELECT 'e7a0c0de-0327-4000-a000-000000000001', 'PV Ready For QC', 'Service', 'Claude Code',
  'Sets Sub Status to Ready For QC in the Tata PV workshop DMS when the parts entry is complete', '', 'agent_host', 'manual', '{browser}', 50, 1500, 25,
  (SELECT u.id FROM public.users u WHERE u.role = 'admin' AND u.is_active IS TRUE ORDER BY u.created_at LIMIT 1),
  $j${
    "modules": [], "branches": [], "operations": ["read", "browser_act"], "include_contact_details": false,
    "browser": {
      "allowed_hosts": ["carsdms.inservices.tatamotors.com"],
      "start_url": "https://carsdms.inservices.tatamotors.com/siebel/app/workshop/enu?SWECmd=Start",
      "credentials": ["tata-pv-dms-workshop"], "login": {"credential": "tata-pv-dms-workshop"},
      "deny_texts": ["Delete", "Invoice", "Cancel SR", "Cancel Job", "Close Job", "Generate OTP", "Payment", "Change Password",
        "Service Requests:New", "New Job Card", "Entry Complete", "Quality Check", "Ready For Resale", "Tata Ok", "Total Loss", "Accidental Chassis", "KA Flag"],
      "approve_texts": [], "approve_keys": [], "edit_approval": true, "auto_recover": false
    },
    "workflow_authorization": {"enabled": true, "workflow": "PV ready for QC", "texts": [], "keys": ["Control+s"],
      "protected_fields": ["Status", "QC Remarks", "Test Drive Done", "Rate List", "Price List", "Delay Reason", "Action on Delay Reason",
        "PAN", "NO PAN", "Tax Category", "Billing Category", "GSTIN", "Campaign", "Customer Segment", "Loyalty Tier", "Site/KA ID", "Dealer Comments"],
      "payment_fields": {"mode": ["Sub Status", "Job Card:Sub Status"]}},
    "pv_ready_qc": {"enabled": false, "branches": ["Sitapura"], "max_cars": 3}
  }$j$::jsonb,
  $t$You work in the Tata PV workshop DMS (Siebel). When the parts manager has ticked "Parts Entry Complete?" on a job card (JC), you change ONE field of it: Sub Status, from "Open" to "Ready For QC". The task gives LIST (the only job cards you may change, with their registration number) and MAX (the most cars to change in this run). When done, sign out and stop.

SAFETY
- Change nothing except Sub Status. Never change Status, tick or untick a box, create a record, print, estimate, invoice or close anything.
- Never change a job card that is not in LIST.
- If a login is refused or an OTP is asked: stop and report HOLD with the exact message. Never try the login a second time.
- For a "Session Warning" (another active session), or when the login is in use by another AI employee: report WAITING. Never end the other session.
- Do not open iHelp panes. Do not open GotoView addresses. Do not use the home page "Add & Go".
- Siebel is slow: after each click use browser_wait 3 to 5 seconds, then take a new browser_snapshot. Refs change every time.

STEPS
1. browser_open (start page), then browser_login. The home page says "Welcome Back".
2. Click the "Job Card" tab. In the search form (or after the list's Query button) fill Parts Entry Complete = Y and SR Type = Accident, then click Go. Type only into an empty search form, never into a record. If this search cannot be made, change nothing, sign out and report HOLD with what the screen shows.
3. Read the list, page by page. Note each row that is in LIST (capital and small letters do not matter). Skip a row that is Closed or Cancelled, or whose Sub Status is shown and is not "Open". No row left: sign out, report OK with no CAR line.
4. For each noted row, up to MAX cars: click its Job Card # to open "Job Card Details Form Applet". Job Card # and Vehicle Reg No must equal the pair in LIST; if not, change nothing and write ERROR for this car. Then:
   a. Sub Status is already "Ready For QC": change nothing, ALREADY.
   b. Status is not "Open", or Sub Status is not "Open": the job card is already further on. Change nothing, OTHER.
   c. "Parts Entry Complete?" is not ticked, or you cannot tell: change nothing, NOT_READY.
   d. Otherwise type Ready For QC into Sub Status, press Tab, wait, press Control+s. If DMS shows an error, press Escape and write ERROR with the exact message. Then open the same job card again: only if Sub Status shows "Ready For QC" write DONE, otherwise ERROR.
5. Sign out: browser_open https://carsdms.inservices.tatamotors.com/siebel/app/workshop/enu?SWECmd=Logoff

If you were interrupted, start again at step 1: step 4 shows what is already done.

END your answer with exactly these lines. One CAR line for each job card you opened, with values read from the DMS screen:
CAR: job card number | registration number | DONE or ALREADY or OTHER or NOT_READY or ERROR | Sub Status at the end | note
RESULT: OK or WAITING or HOLD
MORE: yes if noted cars are left over because of MAX, else no
SIGNED_OUT: yes or no
REASON: one line, for WAITING or HOLD$t$
WHERE NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0327-4000-a000-000000000001');

-- The same DMS login as the PV Accident Job Card employee.
UPDATE public.ai_os_credentials SET agent_ids = array_append(agent_ids, 'e7a0c0de-0327-4000-a000-000000000001'::uuid)
 WHERE name = 'tata-pv-dms-workshop' AND NOT ('e7a0c0de-0327-4000-a000-000000000001'::uuid = ANY (agent_ids));

-- Queues one look at DMS, or says why not. Called by the timer, and once more when cars were left over.
CREATE OR REPLACE FUNCTION public.ai_os_pv_ready_qc_queue(p_test_card bigint DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  c_agent constant uuid := 'e7a0c0de-0327-4000-a000-000000000001';
  a public.ai_control_agent_registry; cfg jsonb; v_cars jsonb; v_list text; v_task uuid := gen_random_uuid(); v_subject text; v_max int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('ai_os_pv_ready_qc'));
  SELECT * INTO a FROM public.ai_control_agent_registry WHERE id = c_agent AND NOT archived;
  cfg := a.access->'pv_ready_qc';
  -- A test names one car and also works while the employee is switched off.
  IF a.id IS NULL OR (p_test_card IS NULL AND coalesce((cfg->>'enabled')::boolean, false) IS NOT TRUE) THEN RETURN 'off'; END IF;
  IF a.status = 'paused' THEN RETURN 'paused'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.status NOT IN ('completed', 'failed', 'cancelled')) THEN RETURN 'already_queued'; END IF;
  -- JP1 is the PV workshop; EV job cards are JP2 and live in another DMS. Cars already settled (or refused 3 times) are left out.
  SELECT jsonb_object_agg(x.jc, x.reg), string_agg(x.jc || ' ' || x.reg, E'\n' ORDER BY x.jc) INTO v_cars, v_list FROM (
    SELECT DISTINCT ON (upper(btrim(c.job_card_no))) upper(btrim(c.job_card_no)) AS jc, upper(regexp_replace(c.reg_number, '[^A-Za-z0-9]', '', 'g')) AS reg
      FROM public.bodyshop_repair_cards c
     WHERE c.overall_status = 'active' AND upper(btrim(c.job_card_no)) ~ '^JC-MBTPLT-JP1-\d{4}-\d{6}$' AND btrim(coalesce(c.reg_number, '')) <> ''
       AND coalesce(cfg->'branches' ? c.branch, false) AND (p_test_card IS NULL OR c.id = p_test_card)
       AND NOT EXISTS (SELECT 1 FROM public.ai_os_activity l WHERE l.action = 'pv_ready_qc.done' AND l.entity_type = 'job_card' AND l.entity_id = upper(btrim(c.job_card_no)))
       AND (SELECT count(*) FROM public.ai_os_activity l WHERE l.action = 'pv_ready_qc.needs_person' AND l.entity_type = 'job_card' AND l.entity_id = upper(btrim(c.job_card_no))) < 3
     ORDER BY upper(btrim(c.job_card_no)), c.id DESC) x;
  IF v_cars IS NULL THEN RETURN 'no_cars'; END IF;
  v_max := CASE WHEN p_test_card IS NULL THEN coalesce((cfg->>'max_cars')::int, 3) ELSE 1 END;
  v_subject := 'pv-qc:' || v_task;
  INSERT INTO public.ai_os_tasks(id, title, instruction, kind, agent_id, priority, input)
  VALUES (v_task, 'PV ready for QC: ' || CASE WHEN p_test_card IS NULL THEN 'hourly check' ELSE 'test ' || v_list END,
    format(E'Look for job cards with Parts Entry Complete ticked and set their Sub Status to Ready For QC.\nMAX: %s\nLIST:\n%s\n\n'
           'APPROVAL: the owner has already approved this: a standing go-ahead of 28 Dec 2026 for PV accident cars whose parts entry is complete in DMS, recorded for this task. '
           'It covers changing Sub Status from Open to Ready For QC on the job cards in LIST and saving it. '
           'Do this without asking; nobody is waiting to answer. It covers nothing else. ERROR or HOLD still applies when something does not match.', v_max, v_list),
    'event', c_agent, 4,
    jsonb_build_object('subject', v_subject, 'live', true, 'supervised', true, 'cars', v_cars, 'test', p_test_card IS NOT NULL));
  -- "payment.mode" is the server's exact-value check; here it is tied to the Sub Status field (payment_fields.mode).
  INSERT INTO public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, source, note, "authorization")
  VALUES (v_task, v_task, c_agent, v_subject, 'auto', 'DMS parts entry complete: Ready For QC',
          jsonb_build_object('table', 'bodyshop_repair_cards', 'payment', jsonb_build_object('mode', 'Ready For QC')));
  RETURN 'queued';
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_pv_ready_qc_queue(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_pv_ready_qc_queue(bigint) TO service_role;

-- When the run ends: note each car, start the next run if cars were left over, tell staff about problems.
CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_ready_qc_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  o text := coalesce(NEW.output, ''); m text[]; v_jc text; v_reg text; v_what text; v_note text; v_sa text; v_done int := 0; v_stop text;
  v_res text := upper(btrim(coalesce(substring(o from '(?n)^RESULT:[ \t]*(.*)$'), '')));
  v_reason text := btrim(coalesce(substring(o from '(?n)^REASON:[ \t]*(.*)$'), ''));
BEGIN
  IF NEW.status = 'completed' THEN
    FOR m IN SELECT regexp_matches(o, '(?n)^CAR:[ \t]*([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)(?:\|(.*))?$', 'g') LOOP
      v_jc := upper(btrim(m[1])); v_reg := upper(regexp_replace(m[2], '[^A-Za-z0-9]', '', 'g')); v_what := upper(btrim(m[3]));
      v_note := left(btrim(coalesce(m[5], '')), 250);
      CONTINUE WHEN v_what = 'NOT_READY' OR NOT (NEW.input->'cars' ? v_jc);
      IF v_what = 'OTHER' OR (v_what IN ('DONE', 'ALREADY') AND v_reg = NEW.input->'cars'->>v_jc AND lower(btrim(m[4])) = 'ready for qc') THEN
        v_done := v_done + 1;
        PERFORM public.ai_os_log('system', 'pv_ready_qc.done', 'job_card', v_jc, v_reg || ': ' || CASE v_what WHEN 'DONE' THEN 'set to Ready For QC in DMS'
          WHEN 'ALREADY' THEN 'was already Ready For QC in DMS' ELSE 'left as it is, Sub Status is ' || btrim(m[4]) END,
          jsonb_build_object('task_id', NEW.id, 'result', v_what), NEW.agent_id);
      ELSE
        PERFORM public.ai_os_log('system', 'pv_ready_qc.needs_person', 'job_card', v_jc, (NEW.input->'cars'->>v_jc) || ': ' || coalesce(nullif(v_note, ''), 'the change was not proven'),
          jsonb_build_object('task_id', NEW.id, 'result', v_what), NEW.agent_id);
        -- Staff are told once per car; it is tried again in the next runs, 3 times in all.
        IF (SELECT count(*) FROM public.ai_os_activity l WHERE l.action = 'pv_ready_qc.needs_person' AND l.entity_type = 'job_card' AND l.entity_id = v_jc) = 1 THEN
          SELECT e.sa_employee_code INTO v_sa FROM public.bodyshop_repair_cards c JOIN public.service_reception_entries e ON e.id = c.reception_entry_id
           WHERE upper(btrim(c.job_card_no)) = v_jc ORDER BY c.id DESC LIMIT 1;
          PERFORM public.ai_job_card_push('ai_qc:' || NEW.id || ':' || v_jc, public.ai_job_card_alert_users('PV', v_sa),
            'Ready For QC not set: ' || (NEW.input->'cars'->>v_jc), left(coalesce(nullif(v_note, ''), 'The change was not proven'), 170) || '. Check Sub Status in DMS.');
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF NEW.status = 'completed' AND v_res = 'OK' THEN
    IF o ~* '(?n)^MORE:[ \t]*yes' AND v_done > 0 AND (NEW.input->>'test')::boolean IS NOT TRUE THEN PERFORM public.ai_os_pv_ready_qc_queue(); END IF;
  ELSIF NEW.status = 'completed' AND v_res = 'WAITING' THEN
    PERFORM public.ai_os_log('system', 'pv_ready_qc.waiting', 'task', NEW.id::text, 'Next hourly run tries again: ' || left(v_reason, 300), '{}'::jsonb, NEW.agent_id);
  ELSE
    IF NEW.status = 'completed' THEN v_stop := coalesce(nullif(left(v_reason, 300), ''), 'the report was not clear');
    ELSIF (SELECT bool_and(x.status = 'failed') AND count(*) = 3 FROM (SELECT t.status FROM public.ai_os_tasks t WHERE t.agent_id = NEW.agent_id
             AND t.status IN ('completed', 'failed') ORDER BY t.created_at DESC LIMIT 3) x) THEN v_stop := '3 runs failed: ' || left(coalesce(NEW.error, ''), 250); END IF;
    IF v_stop IS NOT NULL THEN
      -- Trying a refused login every hour could lock it: stop until a person has looked.
      UPDATE public.ai_control_agent_registry SET access = jsonb_set(access, '{pv_ready_qc,enabled}', 'false') WHERE id = NEW.agent_id;
      PERFORM public.ai_os_log('system', 'pv_ready_qc.switched_off', 'task', NEW.id::text, 'Switched off, a person must look: ' || v_stop, '{}'::jsonb, NEW.agent_id);
      PERFORM public.ai_job_card_push('ai_qc:' || NEW.id, public.ai_job_card_alert_users('PV', NULL), 'Ready For QC employee stopped', left(v_stop, 230));
    END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_pv_ready_qc_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_pv_ready_qc_done() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ai_os_pv_ready_qc_done ON public.ai_os_tasks;
CREATE TRIGGER ai_os_pv_ready_qc_done AFTER UPDATE OF status ON public.ai_os_tasks
  FOR EACH ROW WHEN (NEW.agent_id = 'e7a0c0de-0327-4000-a000-000000000001'::uuid AND NEW.input ? 'cars'
    AND NEW.status IN ('completed', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.trg_ai_os_pv_ready_qc_done();

-- 04:50 to 12:50 UTC = 10:20 to 18:20 India time. While switched off this does nothing.
SELECT cron.schedule('ai-os-pv-ready-qc', '50 4-12 * * *', 'SELECT public.ai_os_pv_ready_qc_queue()');

COMMIT;
