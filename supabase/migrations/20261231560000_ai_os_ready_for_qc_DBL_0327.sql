-- DBL-0327: Sub Status "Ready For QC" in the Tata workshop DMS, EV and PV. No new AI employee: the two that already open accident job
-- cards ("EV / PV Accident Job Card") get one small extra task with their own login.
-- Once an hour (10:20 to 18:20 India time) they look for accident job cards where the parts manager has ticked "Parts Entry Complete?"
-- in DMS and set Sub Status from Open to Ready For QC. The tick of the Techwheels app is NOT used (owner, 28 Dec 2026).
-- Only job cards of active Repair Tracker cars, at most 2 per run; more cars start a next run at once.
-- Installed switched OFF (access.ready_qc.enabled = false). A refused login or 3 failed runs in a row switch it off again.
-- Rollback: supabase/sql_checks/rollback/ai_os_ready_for_qc_rollback_DBL_0327.sql
BEGIN;

-- Settings, and browser rules: Sub Status takes only the value approved for the task, the fields below are never typed into,
-- the boxes below are never clicked. Opening job cards uses none of these.
UPDATE public.ai_control_agent_registry a
   SET access = jsonb_set(jsonb_set(jsonb_set(a.access,
     '{ready_qc}', '{"enabled": false, "branches": ["Sitapura"], "max_cars": 2}'),
     '{workflow_authorization}', (a.access->'workflow_authorization') || '{"payment_fields": {"mode": ["Sub Status"]},
       "protected_fields": ["QC Remarks", "Test Drive Done", "Delay Reason", "Action on Delay Reason", "PAN", "NO PAN", "Tax Category", "Billing Category", "GSTIN", "Dealer Comments"]}'),
     '{browser,deny_texts}', (a.access->'browser'->'deny_texts') || '["Job Entry Complete", "Ready For Resale", "Total Loss Vehicle", "Accidental Chassis"]')
 WHERE a.id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001') AND NOT a.access ? 'ready_qc';

-- Queues one look at DMS, or says why not. Called by the timer, and once more when cars were left over.
CREATE OR REPLACE FUNCTION public.ai_os_ready_qc_queue(p_side text, p_test_card bigint DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  c_agent constant uuid := CASE p_side WHEN 'EV' THEN 'e7a0c0de-0310-4000-a000-000000000001' WHEN 'PV' THEN 'e7a0c0de-0322-4000-a000-000000000001' END;
  a public.ai_control_agent_registry; cfg jsonb; v_cars jsonb; v_list text; v_task uuid := gen_random_uuid(); v_subject text; v_max int;
BEGIN
  IF c_agent IS NULL THEN RAISE EXCEPTION 'side must be EV or PV'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ai_os_ready_qc:' || p_side));
  SELECT * INTO a FROM public.ai_control_agent_registry WHERE id = c_agent AND NOT archived;
  cfg := a.access->'ready_qc';
  -- A test names one car and also works while this is switched off.
  IF a.id IS NULL OR cfg IS NULL OR (p_test_card IS NULL AND coalesce((cfg->>'enabled')::boolean, false) IS NOT TRUE) THEN RETURN 'off'; END IF;
  IF a.status = 'paused' THEN RETURN 'paused'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input ? 'ready_qc' AND t.status NOT IN ('completed', 'failed', 'cancelled')) THEN RETURN 'already_queued'; END IF;
  -- JP1 = PV workshop, JP2 = EV workshop. Cars already settled (or refused 3 times) are left out.
  SELECT jsonb_object_agg(x.jc, x.reg), string_agg(x.jc || ' ' || x.reg, E'\n' ORDER BY x.jc) INTO v_cars, v_list FROM (
    SELECT DISTINCT ON (upper(btrim(c.job_card_no))) upper(btrim(c.job_card_no)) AS jc, upper(regexp_replace(c.reg_number, '[^A-Za-z0-9]', '', 'g')) AS reg
      FROM public.bodyshop_repair_cards c
     WHERE c.overall_status = 'active' AND upper(btrim(c.job_card_no)) ~ (CASE p_side WHEN 'PV' THEN '^JC-MBTPLT-JP1' ELSE '^JC-MBTPLT-JP2' END || '-\d{4}-\d{6}$')
       AND btrim(coalesce(c.reg_number, '')) <> '' AND coalesce(cfg->'branches' ? c.branch, false) AND (p_test_card IS NULL OR c.id = p_test_card)
       AND NOT EXISTS (SELECT 1 FROM public.ai_os_activity l WHERE l.action = 'ready_qc.done' AND l.entity_type = 'job_card' AND l.entity_id = upper(btrim(c.job_card_no)))
       AND (SELECT count(*) FROM public.ai_os_activity l WHERE l.action = 'ready_qc.needs_person' AND l.entity_type = 'job_card' AND l.entity_id = upper(btrim(c.job_card_no))) < 3
     ORDER BY upper(btrim(c.job_card_no)), c.id DESC) x;
  IF v_cars IS NULL THEN RETURN 'no_cars'; END IF;
  v_max := CASE WHEN p_test_card IS NULL THEN coalesce((cfg->>'max_cars')::int, 2) ELSE 1 END;
  v_subject := 'ready-qc:' || v_task;
  INSERT INTO public.ai_os_tasks(id, title, instruction, kind, agent_id, priority, input)
  VALUES (v_task, p_side || ' ready for QC: ' || CASE WHEN p_test_card IS NULL THEN 'hourly check' ELSE 'test ' || v_list END,
    replace(replace(replace($t$This is NOT a job card opening task: use only the steps below. Your safety rules still apply (login refused or OTP: HOLD; Session Warning or login in use: WAITING; Siebel is slow: wait and take a new snapshot after each click).
When the parts manager has ticked "Parts Entry Complete?" on an accident job card (JC), change ONE field of it: Sub Status, from "Open" to "Ready For QC".
MAX: @MAX@ (most cars to change in this run)
LIST (the only job cards you may change, with their registration number):
@LIST@

APPROVAL: the owner has already approved this, a standing go-ahead of 28 Dec 2026 recorded for this task: change Sub Status from Open to Ready For QC on the job cards in LIST and save it. Do this without asking; nobody is waiting to answer. It covers nothing else: no other field, no tick box, no New, Estimate, Update, print, invoice or close, no other job card.

A. FIND
1. browser_open (start page), browser_login.
@FIND@
4. Note each row that is in LIST and has Status Open (capital and small letters do not matter). Go on with "Next record set" for at most 5 pages. No row noted: go to C and report OK.
B. CHANGE, for each noted row, newest first, up to MAX cars
5. Click the "Service Request" tab, search Registration No. = its registration number, click the newest Accident SR row, wait, and read the Job Card list below it. Not this JC: try the next Accident row. Click the Job Card # link to open the job card.
6. On the job card, Job Card # and Vehicle Reg No must equal the pair in LIST; otherwise change nothing and write ERROR. Read Status, Sub Status and "Parts Entry Complete?":
   a. Sub Status is already "Ready For QC": change nothing, ALREADY.
   b. Status is not "Open", or Sub Status is not "Open": change nothing, OTHER.
   c. "Parts Entry Complete?" is not ticked, or you cannot tell: change nothing, NOT_READY.
   d. You cannot see a Sub Status field: change nothing, ERROR.
   e. Otherwise type Ready For QC into Sub Status, press Tab, wait, press Control+s. If DMS shows an error, press Escape and write ERROR with the exact message. Then open the same job card again as in step 5: only if Sub Status shows "Ready For QC" write DONE, otherwise ERROR.
C. Sign out with the Logoff address.

If you were interrupted, start again: step 6 shows what is already done.
END your answer with exactly these lines instead of your usual ones. One CAR line for each job card you opened, with values read from the DMS screen:
CAR: job card number | registration number | DONE or ALREADY or OTHER or NOT_READY or ERROR | Sub Status at the end | note
RESULT: OK or WAITING or HOLD
MORE: yes if noted cars are left over because of MAX, else no
SIGNED_OUT: yes or no
REASON: one line, for WAITING or HOLD$t$, '@MAX@', v_max::text), '@LIST@', v_list), '@FIND@', CASE p_side
      WHEN 'PV' THEN $f$2. Site Map > link "Job Cards" (under Order). The list "Job Cards" opens. Click "Job Cards:Query".
3. In the empty query row click each cell, take a snapshot, then fill it: SR Type = Accident, Status = Open, Parts Entry Complete = checked. Then click "Job Cards:Go"; if nothing happens, use the menu item "Execute Query". Never fill anything outside the query row.$f$
      ELSE $f$2. Site Map > link "Job Cards" (under Order). In the select "S_A1_tgs" choose "Job Card Details". Click "Job Card Details:Query" and check that the form is empty.
3. In this empty form fill only Service Request Type = Accident and "Parts Entry Complete?" = checked, then click "Job Card Details:Go". The first record opens in the form: do not type there. In the select "S_A3_tgs" (or "S_A1_tgs") choose "Job Cards" to see the rows.$f$ END),
    'event', c_agent, 4,
    jsonb_build_object('subject', v_subject, 'live', true, 'supervised', true, 'ready_qc', p_side, 'cars', v_cars, 'test', p_test_card IS NOT NULL));
  -- "payment.mode" is the server's exact-value check; here it is tied to the Sub Status field (payment_fields.mode).
  INSERT INTO public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, source, note, "authorization")
  VALUES (v_task, v_task, c_agent, v_subject, 'auto', 'DMS parts entry complete: Ready For QC',
          jsonb_build_object('table', 'bodyshop_repair_cards', 'payment', jsonb_build_object('mode', 'Ready For QC')));
  RETURN 'queued';
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_ready_qc_queue(text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_ready_qc_queue(text, bigint) TO service_role;

-- When the run ends: note each car, start the next run if cars were left over, tell staff about problems.
CREATE OR REPLACE FUNCTION public.trg_ai_os_ready_qc_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  o text := coalesce(NEW.output, ''); m text[]; v_side text := NEW.input->>'ready_qc';
  v_jc text; v_reg text; v_what text; v_note text; v_sa text; v_done int := 0; v_stop text;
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
        PERFORM public.ai_os_log('system', 'ready_qc.done', 'job_card', v_jc, v_reg || ': ' || CASE v_what WHEN 'DONE' THEN 'set to Ready For QC in DMS'
          WHEN 'ALREADY' THEN 'was already Ready For QC in DMS' ELSE 'left as it is, Sub Status is ' || btrim(m[4]) END,
          jsonb_build_object('task_id', NEW.id, 'result', v_what), NEW.agent_id);
      ELSE
        PERFORM public.ai_os_log('system', 'ready_qc.needs_person', 'job_card', v_jc, (NEW.input->'cars'->>v_jc) || ': ' || coalesce(nullif(v_note, ''), 'the change was not proven'),
          jsonb_build_object('task_id', NEW.id, 'result', v_what), NEW.agent_id);
        -- Staff are told once per car; it is tried again in the next runs, 3 times in all.
        IF (SELECT count(*) FROM public.ai_os_activity l WHERE l.action = 'ready_qc.needs_person' AND l.entity_type = 'job_card' AND l.entity_id = v_jc) = 1 THEN
          SELECT e.sa_employee_code INTO v_sa FROM public.bodyshop_repair_cards c JOIN public.service_reception_entries e ON e.id = c.reception_entry_id
           WHERE upper(btrim(c.job_card_no)) = v_jc ORDER BY c.id DESC LIMIT 1;
          PERFORM public.ai_job_card_push('ai_qc:' || NEW.id || ':' || v_jc, public.ai_job_card_alert_users(v_side, v_sa),
            'Ready For QC not set: ' || (NEW.input->'cars'->>v_jc), left(coalesce(nullif(v_note, ''), 'The change was not proven'), 170) || '. Check Sub Status in DMS.');
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF NEW.status = 'completed' AND v_res = 'OK' THEN
    IF o ~* '(?n)^MORE:[ \t]*yes' AND v_done > 0 AND (NEW.input->>'test')::boolean IS NOT TRUE THEN PERFORM public.ai_os_ready_qc_queue(v_side); END IF;
  ELSIF NEW.status = 'completed' AND v_res = 'WAITING' THEN
    PERFORM public.ai_os_log('system', 'ready_qc.waiting', 'task', NEW.id::text, v_side || ': next hourly run tries again: ' || left(v_reason, 300), '{}'::jsonb, NEW.agent_id);
  ELSE
    IF NEW.status = 'completed' THEN v_stop := coalesce(nullif(left(v_reason, 300), ''), 'the report was not clear');
    ELSIF (SELECT bool_and(x.status = 'failed') AND count(*) = 3 FROM (SELECT t.status FROM public.ai_os_tasks t WHERE t.agent_id = NEW.agent_id AND t.input ? 'ready_qc'
             AND t.status IN ('completed', 'failed') ORDER BY t.created_at DESC LIMIT 3) x) THEN v_stop := '3 runs failed: ' || left(coalesce(NEW.error, ''), 250); END IF;
    IF v_stop IS NOT NULL THEN
      -- Trying a refused login every hour could lock it: stop this check until a person has looked. Opening job cards goes on.
      UPDATE public.ai_control_agent_registry SET access = jsonb_set(access, '{ready_qc,enabled}', 'false') WHERE id = NEW.agent_id;
      PERFORM public.ai_os_log('system', 'ready_qc.switched_off', 'task', NEW.id::text, v_side || ' Ready For QC check switched off, a person must look: ' || v_stop, '{}'::jsonb, NEW.agent_id);
      PERFORM public.ai_job_card_push('ai_qc:' || NEW.id, public.ai_job_card_alert_users(v_side, NULL), v_side || ' Ready For QC check stopped', left(v_stop, 230));
    END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_ready_qc_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_ready_qc_done() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ai_os_ready_qc_done ON public.ai_os_tasks;
CREATE TRIGGER ai_os_ready_qc_done AFTER UPDATE OF status ON public.ai_os_tasks
  FOR EACH ROW WHEN (NEW.input ? 'ready_qc' AND NEW.status IN ('completed', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.trg_ai_os_ready_qc_done();

-- 04:50 to 12:50 UTC = 10:20 to 18:20 India time. While switched off this does nothing.
SELECT cron.schedule('ai-os-ready-qc', '50 4-12 * * *', $$SELECT public.ai_os_ready_qc_queue('PV'), public.ai_os_ready_qc_queue('EV')$$);

COMMIT;
