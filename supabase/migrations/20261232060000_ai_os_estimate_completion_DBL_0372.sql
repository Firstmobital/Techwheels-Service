-- DBL-0372: Estimate completion — Watch Live on tasks, infra auto-retry, draft/task reconciliation,
--           read_ev_labour batching support (agent-host), DBL-0334 PV instructions, RJ25/RJ45 recovery.
-- Rollback: supabase/sql_checks/rollback/ai_os_estimate_completion_rollback_DBL_0372.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_error_is_estimate_infra(p_error text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_error, '') ~* 'execution server stopped|stalled waiting on the ai|estimate run stalled|returned no result|timed out after [0-9]+s';
$$;

CREATE OR REPLACE FUNCTION public.ai_os_estimate_task_saved_draft(p_task_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ai_os_activity a
     WHERE a.entity_id = p_task_id::text AND a.action = 'tool.called'
       AND coalesce(a.detail->>'tool', '') = 'save_estimate_draft'
       AND coalesce(a.detail->>'error', 'false') NOT IN ('true', 't'));
$$;

-- Watch Live on estimate tasks (AI OS → Browser tab, same as supervised runs without supervised booking).
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_queue(p_card_id integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s public.bodyshop_ai_estimate_settings; k public.bodyshop_repair_cards; e public.bodyshop_ai_estimates; m public.bodyshop_estimate_media;
  v_reg text; v_model text; v_km integer; v_ch text[]; v_ev boolean; v_known boolean; v_kind text; v_agent uuid; v_n integer; v_why text; v_task uuid;
BEGIN
  SELECT * INTO s FROM public.bodyshop_ai_estimate_settings WHERE id = 1;
  IF NOT coalesce(s.enabled, false) THEN RETURN 'off'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('bodyshop_ai_estimate:' || p_card_id));
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND OR k.overall_status <> 'active' OR k.step IS DISTINCT FROM 2::smallint THEN RETURN 'not_at_step_2'; END IF;
  IF coalesce(k.estimated_amount, 0) > 0 THEN RETURN 'has_estimate'; END IF;
  IF s.branches IS NOT NULL AND NOT (coalesce(k.branch, '') = ANY (s.branches)) THEN RETURN 'branch_off'; END IF;
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id FOR UPDATE;
  IF FOUND AND e.status <> 'collecting' THEN RETURN 'already_' || e.status; END IF;
  SELECT count(*) INTO v_n FROM public.bodyshop_ai_estimate_photos(p_card_id) p WHERE p.slot IS NOT NULL;
  SELECT * INTO m FROM public.bodyshop_estimate_media x WHERE x.repair_card_id = p_card_id AND x.kind = 'video' AND x.is_active;
  IF v_n < s.min_photos OR m.id IS NULL THEN RETURN 'collecting'; END IF;
  IF m.transcript_status IN ('queued', 'processing') THEN RETURN 'writing_down_voice'; END IF;

  v_reg := upper(regexp_replace(coalesce(k.reg_number, ''), '[^A-Za-z0-9]', '', 'g'));
  SELECT nullif(btrim(r.model), ''), r.km_reading INTO v_model, v_km FROM public.service_reception_entries r WHERE r.id = k.reception_entry_id;
  SELECT array_agg(DISTINCT upper(btrim(a.chassis_no))) FILTER (WHERE btrim(coalesce(a.chassis_no, '')) <> ''),
         bool_or(upper(btrim(a.powertrain_type)) = 'EV'), bool_or(btrim(coalesce(a.powertrain_type, '')) <> '')
    INTO v_ch, v_ev, v_known FROM public.all_service_data a WHERE v_reg <> '' AND upper(btrim(a.vehicle_registration_number)) = v_reg;
  v_kind := CASE WHEN coalesce(v_model, '') ~* '\mev\M' OR coalesce(v_ev, false) THEN 'EV' ELSE 'PV' END;
  v_agent := CASE v_kind WHEN 'EV' THEN s.ev_agent_id ELSE s.pv_agent_id END;
  v_why := CASE
    WHEN v_reg = '' THEN 'The car number is missing.'
    WHEN v_model IS NULL AND NOT coalesce(v_known, false) THEN 'The model is missing, so EV or PV is not certain.'
    WHEN v_agent IS NULL THEN 'The ' || v_kind || ' estimate employee is not set up yet.'
    WHEN NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry a WHERE a.id = v_agent AND NOT a.archived AND a.status IS DISTINCT FROM 'paused')
      THEN 'The ' || v_kind || ' estimate employee is paused.'
    WHEN coalesce(e.attempts, 0) >= 5 THEN 'Tried 5 times. Please make this estimate yourself.'
    WHEN coalesce(e.attempts, 0) = 0 AND EXISTS (SELECT 1 FROM public.bodyshop_estimate_media x WHERE x.repair_card_id = p_card_id AND x.is_active AND x.created_at > now() - interval '3 minutes')
      THEN 'The AI starts 3 minutes after your last photo or video. If you have more photos, add them now.' END;
  INSERT INTO public.bodyshop_ai_estimates AS x (repair_card_id, vehicle_kind, wait_reason) VALUES (p_card_id, v_kind, v_why)
  ON CONFLICT (repair_card_id) DO UPDATE SET vehicle_kind = excluded.vehicle_kind, wait_reason = excluded.wait_reason, updated_at = now()
  RETURNING * INTO e;
  IF v_why IS NOT NULL THEN RETURN v_why; END IF;

  INSERT INTO public.ai_os_tasks (title, instruction, kind, agent_id, priority, input)
  VALUES ('Estimate: ' || v_reg,
    format(E'Make the repair estimate for this car from its photos, video and what staff said in the video.\nREG: %s\nMODEL: %s\nCHASSIS: %s\nJOB CARD: %s\nKM: %s\nPAYMENT: %s\n%s\n'
           'Save it as a draft. A person checks and approves it. You do not approve, attach a file, fill the amount or move the car. '
           'If you cannot do it from what is there, say what staff must do.',
           v_reg, coalesce(v_model, '-'), CASE WHEN cardinality(v_ch) = 1 THEN v_ch[1] ELSE 'not certain' END, coalesce(k.job_card_no, '-'),
           coalesce(v_km::text, '-'), coalesce(k.payment_type, '-'), coalesce('NOTE FROM STAFF: ' || e.staff_note || E'\n', '')),
    'event', v_agent, 6,
    jsonb_build_object('subject', 'estimate:' || p_card_id || ':' || (e.attempts + 1), 'bodyshop_estimate_id', e.id, 'repair_card_id', p_card_id,
                       'vehicle_kind', v_kind, 'reg', v_reg, 'chassis', CASE WHEN cardinality(v_ch) = 1 THEN v_ch[1] END, 'live', true))
  RETURNING id INTO v_task;
  UPDATE public.bodyshop_ai_estimates SET status = 'queued', task_id = v_task, attempts = attempts + 1, wait_reason = NULL,
         staff_reason = NULL, updated_at = now() WHERE id = e.id;
  RETURN 'queued';
END $$;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_ai_estimate_task()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates;
BEGIN
  IF NEW.status = 'running' THEN
    UPDATE public.bodyshop_ai_estimates SET status = 'working', updated_at = now() WHERE task_id = NEW.id AND status = 'queued';
  ELSIF NEW.status = 'failed' AND NEW.attempts < NEW.max_attempts AND public.ai_os_error_is_estimate_infra(NEW.error)
        AND NOT public.ai_os_estimate_task_saved_draft(NEW.id) THEN
    UPDATE public.ai_os_tasks SET status = 'queued', runner_id = NULL,
           error = left('Retrying after a technical interruption: ' || coalesce(NEW.error, ''), 480),
           finished_at = NULL, attempts = GREATEST(0, NEW.attempts - 1), not_before = now() + interval '1 minute'
     WHERE id = NEW.id;
    UPDATE public.bodyshop_ai_estimates SET status = 'queued', staff_reason = NULL, updated_at = now()
     WHERE task_id = NEW.id AND status IN ('queued', 'working', 'needs_staff');
    RETURN NULL;
  ELSIF NEW.status IN ('completed', 'failed', 'cancelled') THEN
    IF public.ai_os_estimate_task_saved_draft(NEW.id) OR EXISTS (
         SELECT 1 FROM public.bodyshop_ai_estimates x WHERE x.task_id = NEW.id AND x.status = 'draft') THEN
      RETURN NULL;
    END IF;
    UPDATE public.bodyshop_ai_estimates SET status = 'needs_staff', updated_at = now(),
           staff_reason = 'The AI could not finish this estimate. Send it again, or make it yourself.'
     WHERE task_id = NEW.id AND status IN ('queued', 'working') RETURNING * INTO e;
    IF FOUND THEN PERFORM public.bodyshop_ai_estimate_alert(e.id, 'needs_staff'); END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'trg_bodyshop_ai_estimate_task: %', SQLERRM;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.ai_os_runner_recover_stale(p_stale_seconds integer DEFAULT 120)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE n integer; m integer; e integer := 0; r integer := 0;
BEGIN
  m := public.ai_os_sweep_stalled_live_runs(p_stale_seconds);

  UPDATE public.ai_os_tasks t
     SET status = 'queued',
         runner_id = NULL,
         error = 'Estimate run stalled waiting on the AI; retrying automatically',
         attempts = CASE WHEN t.attempts > 1 THEN t.attempts - 1 ELSE t.attempts END,
         state = CASE WHEN coalesce((t.state->>'turns')::int, 0) = 0 THEN NULL ELSE t.state END
   WHERE t.status = 'running'
     AND t.input ? 'bodyshop_estimate_id'
     AND t.claimed_at < now() - interval '35 minutes'
     AND coalesce((t.state->>'turns')::int, 0) = 0
     AND NOT EXISTS (
       SELECT 1 FROM public.ai_os_activity a
        WHERE a.action = 'tool.called' AND (a.entity_id = t.id::text OR a.detail->>'task_id' = t.id::text));
  GET DIAGNOSTICS e = ROW_COUNT;

  UPDATE public.ai_os_tasks t
     SET status = 'completed', error = NULL, finished_at = now()
   WHERE t.status = 'running'
     AND t.input ? 'bodyshop_estimate_id'
     AND t.claimed_at < now() - make_interval(secs => p_stale_seconds)
     AND public.ai_os_estimate_task_saved_draft(t.id);
  GET DIAGNOSTICS r = ROW_COUNT;

  UPDATE public.ai_os_tasks t
     SET status = case when t.attempts >= t.max_attempts then 'failed' else 'queued' end,
         error = case when t.attempts >= t.max_attempts then 'Execution server stopped responding' else t.error end,
         finished_at = case when t.attempts >= t.max_attempts then now() else null end,
         runner_id = null,
         attempts = case when t.attempts >= t.max_attempts then t.attempts else greatest(0, t.attempts - 1) end,
         not_before = case when t.attempts < t.max_attempts then now() + interval '90 seconds' else t.not_before end
   WHERE t.status = 'running'
     AND t.claimed_at < now() - make_interval(secs => p_stale_seconds)
     AND coalesce(t.input->>'live', '') <> 'true'
     AND NOT (t.input ? 'bodyshop_estimate_id' AND public.ai_os_estimate_task_saved_draft(t.id))
     AND (
       NOT EXISTS (SELECT 1 FROM public.ai_os_runners r WHERE r.id = t.runner_id
                   AND r.last_heartbeat_at > now() - make_interval(secs => p_stale_seconds))
       OR EXISTS (SELECT 1 FROM public.ai_os_runners r WHERE r.id = t.runner_id
                  AND (r.capabilities->>'max_task_seconds') ~ '^[0-9]{1,5}$'
                  AND t.claimed_at < now() - make_interval(secs => (r.capabilities->>'max_task_seconds')::integer + 30))
       OR (t.heartbeat_at IS NOT NULL AND t.heartbeat_at < now() - make_interval(secs => greatest(p_stale_seconds * 2, 180)))
     );
  GET DIAGNOSTICS n = ROW_COUNT;

  UPDATE public.ai_os_approvals SET status = 'expired' WHERE status = 'pending' AND expires_at < now();
  UPDATE public.ai_os_tasks t SET status = 'failed', error = 'Approval expired', finished_at = now()
   WHERE t.status = 'awaiting_approval'
     AND EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status = 'expired')
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status = 'pending');
  UPDATE public.ai_os_tasks t SET status = 'failed', error = 'Rejected by approver', finished_at = now()
   WHERE t.status = 'awaiting_approval'
     AND EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.kind = 'workflow_step' AND a.status = 'rejected')
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status = 'pending');
  UPDATE public.ai_os_tasks t SET status = 'queued'
   WHERE t.status = 'awaiting_approval'
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status IN ('pending', 'expired'))
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.kind = 'workflow_step' AND a.status = 'rejected')
     AND CASE WHEN t.kind = 'workflow_step'
              THEN EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.kind = 'workflow_step' AND a.status = 'approved')
              ELSE EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status IN ('approved', 'rejected')) END;
  INSERT INTO public.ai_os_approvals(task_id, agent_id, kind, action, summary, payload)
  SELECT t.id, t.agent_id, 'workflow_step', 'workflow_step',
         left(format('Start workflow step "%s": %s', t.title, left(t.instruction, 500)), 4000),
         jsonb_build_object('run_id', t.workflow_run_id, 'step', t.workflow_step_key)
    FROM public.ai_os_tasks t
   WHERE t.status = 'awaiting_approval' AND t.kind = 'workflow_step'
     AND t.created_at < now() - make_interval(secs => greatest(p_stale_seconds, 60))
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id);
  PERFORM public.ai_os_wake_waiting_parents(array(SELECT p.id FROM public.ai_os_tasks p WHERE p.status = 'waiting'));
  UPDATE public.ai_os_runners SET status = 'offline'
   WHERE status <> 'offline' AND last_heartbeat_at < now() - make_interval(secs => p_stale_seconds);
  DELETE FROM public.ai_os_runners WHERE status = 'offline' AND last_heartbeat_at < now() - interval '7 days';
  RETURN n + m + e + r;
END $function$;

-- DBL-0334: PV Estimate Tata-first labour instructions (idempotent).
DO $dbl0334$
DECLARE v text;
  v_pairs text[] := ARRAY[
    [$a$No source: leave it empty (null). The line stays in the estimate, and a person fills it.$a$,
     $a$No source: leave it empty (null). The line stays in the estimate, and a person fills it. The one exception is a NEARBY labour rate (below).$a$],
    [$a$4. pv_past_labour, twice, one after the other: scope family with 20 cars; then with_parts with all big parts you change and the glass that comes out (20 cars). Then ask again with words, which costs no time. A job from another model is right when its name fits: past cards of some models bill it at Rs. 0.$a$,
     $a$4. Labour, one after the other:
   a. pv_past_labour, scope family with 12 cars: shows the usual paint type of this family and today's price of an hour.
   b. pv_tata_labour, ONE call with every job of your list and every painted panel. Also ask simple words for work without a clear name: MUD, GRILL, LOCK, BEADING, TRIM, HARNESS. This is Tata's own list for this model and comes before everything else.
   c. Only for jobs that are not in Tata's list: pv_past_labour again with words (badges are called MASCOT), which costs no time; then, if something is still missing, with_parts (12 cars).$a$],
    [$a$- kind labour: labour_code, hours and rate as pv_past_labour gives them;$a$,
     $a$- kind labour: labour_code, hours and rate as pv_tata_labour gives them; only if Tata has no such job, as pv_past_labour gives them;$a$],
    [$a$  Use the job made for this part. A code for another job is a wrong code. If no past job fits, still add the line, with labour_code, hours and rate null.$a$,
     $a$  Use the job made for this part. A code for another job is a wrong code. A job of 4 hours or more for an inner metal panel (wheel arch inner, tail light housing) is not the plastic liner or the lamp.
  No exact job: use a NEARBY rate (owner's rule): the closest similar job of this model that a look-up showed, same kind of work, similar size and fixing. Emblem, garnish, spat, vent, bracket, number plate: a small fitting job, not a large one. Take its hours; labour_code null, because the code is for another job. rate_source must start with "Nearby rate, please check: " and then name the job code and hours used. Nothing similar at all, e.g. cutting and welding: leave hours and rate null. Never a nearby price for a part or for paint.$a$],
    [$a$- Dent repair and panel beating have no fixed rate in the DMS: add the line with an empty rate.$a$,
     $a$- Dent repair and panel beating: 1.5 hours for each dented panel at today's price of an hour, labour_code null, rate_source "Nearby rate, please check: standard 1.5 h for dent repair".$a$],
    [$a$in simple English: which rates are missing,$a$,
     $a$in simple English: which labour rates are nearby rates, which rates are missing,$a$]
  ];
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0330-4000-a000-000000000001' FOR UPDATE;
  IF v IS NULL THEN RETURN; END IF;
  IF position('pv_tata_labour' IN v) > 0 THEN RETURN; END IF;
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF position(v_pairs[i][1] IN v) = 0 THEN RAISE EXCEPTION 'DBL-0334: PV instructions text % not found', i; END IF;
    v := replace(v, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  IF length(v) > 8000 THEN RAISE EXCEPTION 'DBL-0334: instructions too long (% chars)', length(v); END IF;
  UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = 'e7a0c0de-0330-4000-a000-000000000001';
END $dbl0334$;

-- RJ25CB5581 (1995): complete missing labour/paint rates. RJ45CW5313 (1991): finish estimate without new media.
DO $recover$
DECLARE v_msg text;
BEGIN
  UPDATE public.bodyshop_ai_estimates
     SET status = 'collecting', staff_reason = NULL,
         staff_note = 'Continue this estimate: read_estimate_car gives earlier_lines. Fill every missing labour and paint rate (read_ev_labour accepts the full job list). Merge into one save_estimate_draft with every line sourced. Do not use estimate_needs_staff for DMS or runner problems.'
   WHERE repair_card_id = 1995 AND status = 'draft';
  IF FOUND THEN v_msg := public.bodyshop_ai_estimate_queue(1995); END IF;

  UPDATE public.bodyshop_ai_estimates
     SET status = 'collecting', staff_reason = NULL,
         staff_note = 'Finish the repair estimate from the existing photos and video. Do not ask for new media. Save one complete draft.'
   WHERE repair_card_id = 1991 AND status = 'needs_staff';
  IF FOUND THEN PERFORM public.bodyshop_ai_estimate_queue(1991); END IF;

  UPDATE public.ai_os_tasks t SET status = 'completed', error = NULL, finished_at = coalesce(t.finished_at, now())
   WHERE t.input->>'repair_card_id' IN ('1995', '1991')
     AND t.status = 'failed'
     AND public.ai_os_estimate_task_saved_draft(t.id);

  BEGIN PERFORM public.ai_os_kick_runner('estimate-dbl-0372', true); EXCEPTION WHEN OTHERS THEN NULL; END;
END $recover$;

COMMIT;