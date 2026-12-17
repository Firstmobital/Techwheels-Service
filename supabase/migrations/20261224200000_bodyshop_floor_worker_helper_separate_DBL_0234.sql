-- DBL-0234: the worker and the helper of a floor job are separate (owner, 15 Dec 2026: "when we change worker it must
-- not change helper"). Marking the main worker (dentor / painter) not needed no longer skips the whole job:
--   * _bodyshop_floor_status_core: a job is 'not_needed' only when the worker is not needed AND there is no helper.
--     With a helper the job runs with the helper alone and is 'done' when the helper finishes (before, a finished
--     helper turned the job back to 'not_needed'). New job field worker_not_needed; the not-needed reason is also
--     returned when only the worker is not needed. Everything else in the body = DBL-0222.
--   * bodyshop_floor_assign: marking the worker not needed switches off only the extra workers, not the extra
--     helpers. Everything else = DBL-0230.
-- No table or column change; no data changed.
-- Rollback: re-run _bodyshop_floor_status_core from 20261224110000_bodyshop_floor_board_speed2_DBL_0222.sql and
-- bodyshop_floor_assign from 20261224190000_bodyshop_floor_extra_workers_DBL_0230.sql.

CREATE OR REPLACE FUNCTION public._bodyshop_floor_status_core(p_card public.bodyshop_repair_cards, p_ba public.bodyshop_assignments,
                                                              p_now timestamptz, c public.bodyshop_step_config, p_s5_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sev text := CASE WHEN p_card.damage_severity = 'total_loss' THEN 'major' ELSE p_card.damage_severity END;
  v_size text;
  v_has_ba boolean := p_ba.id IS NOT NULL;
  v_arrived timestamptz;
  v_aa_req boolean;
  v_aa_done boolean;
  v_waiting_aa boolean;
  v_hold boolean;
  v_qc_done boolean;
  v_left_at timestamptz;
  v_jobs jsonb := '[]'::jsonb;
  v_job jsonb;
  v_current text;
  v_prev_end timestamptz;
  v_k integer;
  v_key text;
  v_primary text;
  v_helper text;
  v_worker_nn boolean;
  p record;
  h record;
  v_status text;
  v_start timestamptz;
  v_end timestamptz;
  v_limit integer;
  v_used integer;
  v_timing text;
  v_note record;
  v_workers integer := 0;
  v_not_needed integer := 0;
  v_to_assign integer := 0;
  v_all_work_done boolean := true;
  v_inc_ok boolean := public._bodyshop_floor_role_slot_active(p_ba.supervisor_employee_code);
  v_first_work text;
  v_first_work_assigned boolean;
  v_assign_done boolean;
  v_column text;
  v_extra jsonb;
  v_qc_last record;
  v_edp jsonb;
  -- Step 5 clock (same maths as bodyshop_step_timing, from the card already in hand)
  v_s5_limit integer := p_s5_limit;
  v_s5_held integer := 0;
  v_s5_used integer;
  v_s5_status text;
  v_s5_due timestamptz;
BEGIN
  v_size := coalesce(v_sev, 'medium');
  v_arrived := coalesce(CASE WHEN p_card.step = 5 THEN p_card.step_started_at END,
                        p_card.bodyshop_floor_since_at, p_ba.assigned_at, p_card.received_at, p_card.created_at);
  SELECT a.requested, a.done INTO v_aa_req, v_aa_done FROM public.bodyshop_v2_aa_state(p_card) a;
  v_waiting_aa := coalesce(v_aa_req, false) AND NOT coalesce(v_aa_done, false);
  v_hold := p_card.hold_reason_code IS NOT NULL OR v_waiting_aa;
  v_qc_done := p_ba.bs_floor_completed_at IS NOT NULL OR lower(coalesce(p_card.qc_status, '')) = 'pass';
  v_left_at := CASE WHEN v_qc_done THEN coalesce(p_ba.bs_floor_completed_at, p_card.qc_passed_at, p_card.qc_checked_at) END;
  SELECT q.* INTO v_qc_last FROM public.bodyshop_floor_qc_checks q WHERE q.repair_card_id = p_card.id
   ORDER BY q.created_at DESC LIMIT 1;

  v_prev_end := v_arrived;

  -- jobs 1–4 (work)
  FOR v_k IN 1..4 LOOP
    v_key := public.bodyshop_floor_job_key(v_k);
    v_primary := CASE v_k WHEN 1 THEN 'DENTOR' WHEN 2 THEN 'PAINTER' WHEN 3 THEN 'RUBBING' ELSE 'TECHNICIAN' END;
    v_helper := CASE v_k WHEN 1 THEN 'DENTOR_HELPER' WHEN 2 THEN 'PAINTER_HELPER' END;
    SELECT * INTO p FROM public.bodyshop_floor_slots(p_ba) s WHERE s.floor_role = v_primary;
    -- no helper slot → a row of NULLs with the same shape
    SELECT * INTO h FROM public.bodyshop_floor_slots(p_ba) s WHERE s.floor_role = coalesce(v_helper, '-');
    SELECT n.* INTO v_note FROM public.bodyshop_floor_job_notes n WHERE n.repair_card_id = p_card.id AND n.job_key = v_key;

    v_worker_nn := upper(coalesce(p.employee_code, '')) = 'NOT_REQUIRED' OR coalesce(p.work_status, '') = 'not_required';
    -- DBL-0234: worker and helper are separate. A job is not needed only when the worker is not needed AND there
    -- is no helper; with a helper it runs (and finishes) with the helper alone.
    IF v_worker_nn AND NOT public._bodyshop_floor_role_slot_active(h.employee_code) THEN
      v_status := 'not_needed';
    ELSIF NOT public._bodyshop_floor_role_slot_active(p.employee_code) AND NOT public._bodyshop_floor_role_slot_active(h.employee_code) THEN
      v_status := 'not_assigned';
    ELSIF (NOT public._bodyshop_floor_role_slot_active(p.employee_code) OR p.work_status IN ('completed', 'not_required'))
          AND (NOT public._bodyshop_floor_role_slot_active(h.employee_code) OR h.work_status IN ('completed', 'not_required'))
          AND (public._bodyshop_floor_role_slot_active(p.employee_code) OR public._bodyshop_floor_role_slot_active(h.employee_code)) THEN
      v_status := 'done';
    ELSE
      v_status := 'assigned';   -- resolved below once the current job is known
    END IF;
    -- a finished car: open jobs are treated as done/not needed (floor closed by QC or exception)
    IF v_qc_done AND v_status IN ('not_assigned', 'assigned') THEN
      v_status := CASE WHEN v_status = 'assigned' THEN 'done' ELSE 'not_needed' END;
    END IF;

    v_start := NULL; v_end := NULL; v_used := NULL; v_timing := NULL;
    v_limit := CASE WHEN jsonb_typeof(c.floor_limits -> v_key) = 'object'
                    THEN (c.floor_limits -> v_key ->> v_size)::integer
                    ELSE (c.floor_limits ->> v_key)::integer END;

    IF v_status = 'done' THEN
      v_end := greatest(CASE WHEN public._bodyshop_floor_role_slot_active(p.employee_code) THEN p.out_ts END,
                        CASE WHEN public._bodyshop_floor_role_slot_active(h.employee_code) THEN h.out_ts END);
      v_start := least(v_prev_end, coalesce(v_end, v_prev_end));
    ELSIF v_status IN ('assigned', 'not_assigned') AND v_current IS NULL AND NOT v_qc_done THEN
      v_current := v_key;
      v_start := v_prev_end;
      v_status := CASE WHEN v_status = 'not_assigned' THEN 'not_assigned'
                       WHEN v_hold OR p.work_status = 'hold' OR h.work_status = 'hold' THEN 'on_hold'
                       ELSE 'in_progress' END;
    ELSIF v_status = 'assigned' THEN
      v_status := 'waiting';
    END IF;

    IF v_start IS NOT NULL THEN
      v_used := greatest(public.bodyshop_working_minutes(v_start, coalesce(v_end, p_now))
                         - CASE WHEN c.pause_on_hold THEN public.bodyshop_card_held_working_minutes(p_card.id, v_start, coalesce(v_end, p_now)) ELSE 0 END, 0);
      IF v_end IS NULL AND v_limit IS NOT NULL THEN
        v_timing := CASE WHEN v_used >= v_limit THEN 'overdue'
                         WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon' ELSE 'on_time' END;
      END IF;
    END IF;
    IF v_status = 'done' THEN v_prev_end := coalesce(v_end, v_prev_end); END IF;

    IF v_status NOT IN ('done', 'not_needed') THEN v_all_work_done := false; END IF;
    IF v_status = 'not_needed' THEN v_not_needed := v_not_needed + 1; END IF;
    IF v_status = 'not_assigned' THEN v_to_assign := v_to_assign + 1; END IF;
    v_workers := v_workers
      + CASE WHEN public._bodyshop_floor_role_slot_active(p.employee_code) THEN 1 ELSE 0 END
      + CASE WHEN public._bodyshop_floor_role_slot_active(h.employee_code) THEN 1 ELSE 0 END;
    IF v_first_work IS NULL AND v_status <> 'not_needed' THEN
      v_first_work := v_key;
      v_first_work_assigned := v_status <> 'not_assigned';
    END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object('code', sa.employee_code, 'name', sa.employee_name, 'role', sa.support_role)), '[]'::jsonb)
      INTO v_extra
      FROM public.bodyshop_floor_support_assignments sa
     WHERE sa.is_active AND upper(btrim(sa.job_card_number)) = upper(btrim(coalesce(p_ba.job_card_number, p_card.job_card_no)))
       AND upper(sa.support_role) IN (v_primary, coalesce(v_helper, '-'));

    v_jobs := v_jobs || jsonb_build_array(jsonb_build_object(
      'key', v_key, 'n', v_k, 'label', public.bodyshop_floor_job_label(v_key), 'status', v_status,
      'worker', CASE WHEN public._bodyshop_floor_role_slot_active(p.employee_code)
                     THEN jsonb_build_object('role', v_primary, 'code', p.employee_code, 'name', p.employee_name, 'status', p.work_status, 'done_at', p.out_ts) END,
      'helper', CASE WHEN public._bodyshop_floor_role_slot_active(h.employee_code)
                     THEN jsonb_build_object('role', v_helper, 'code', h.employee_code, 'name', h.employee_name, 'status', h.work_status, 'done_at', h.out_ts) END,
      'has_helper', v_helper IS NOT NULL,
      'extra', v_extra,
      'worker_not_needed', v_worker_nn,
      'not_needed_reason', CASE WHEN v_status = 'not_needed' OR v_worker_nn THEN v_note.not_needed_reason END,
      'not_needed_by', CASE WHEN v_status = 'not_needed' OR v_worker_nn THEN v_note.set_by_code END,
      'started_at', v_start, 'done_at', v_end, 'limit_minutes', v_limit, 'used_minutes', v_used, 'timing', v_timing));
  END LOOP;

  -- job 0: assign a team — incharge set and the first job that is needed has a worker
  v_assign_done := v_qc_done OR (v_inc_ok AND (v_first_work IS NULL OR v_first_work_assigned));
  v_start := v_arrived; v_end := NULL; v_used := NULL; v_timing := NULL;
  v_limit := (c.floor_limits ->> 'assign')::integer;
  IF v_assign_done THEN
    v_end := least(coalesce(greatest(p_ba.assigned_at, p_ba.supervisor_in_ts), v_arrived), p_now);
    v_end := greatest(v_end, v_arrived);
  END IF;
  v_used := greatest(public.bodyshop_working_minutes(v_start, coalesce(v_end, p_now))
                     - CASE WHEN c.pause_on_hold THEN public.bodyshop_card_held_working_minutes(p_card.id, v_start, coalesce(v_end, p_now)) ELSE 0 END, 0);
  IF NOT v_assign_done THEN
    v_timing := CASE WHEN v_used >= v_limit THEN 'overdue' WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon' ELSE 'on_time' END;
  END IF;
  v_jobs := jsonb_build_array(jsonb_build_object(
    'key', 'assign', 'n', 0, 'label', public.bodyshop_floor_job_label('assign'),
    'status', CASE WHEN v_assign_done THEN 'done' WHEN v_inc_ok THEN 'in_progress' ELSE 'not_assigned' END,
    'worker', CASE WHEN v_inc_ok THEN jsonb_build_object('role', 'FLOOR_INCHARGE', 'code', upper(btrim(p_ba.supervisor_employee_code)),
                                                       'name', p_ba.supervisor_employee_name, 'status', p_ba.supervisor_work_status) END,
    'helper', NULL, 'has_helper', false, 'extra', '[]'::jsonb,
    'started_at', v_start, 'done_at', v_end, 'limit_minutes', v_limit, 'used_minutes', v_used, 'timing', v_timing)) || v_jobs;

  -- job 6: quality check (incharge), only once every work job is done / not needed
  v_start := NULL; v_end := NULL; v_used := NULL; v_timing := NULL;
  v_limit := (c.floor_limits ->> 'qc')::integer;
  IF v_all_work_done THEN
    v_start := v_prev_end;
    v_end := CASE WHEN v_qc_done THEN greatest(coalesce(v_left_at, v_prev_end), v_prev_end) END;
    v_used := greatest(public.bodyshop_working_minutes(v_start, coalesce(v_end, p_now))
                       - CASE WHEN c.pause_on_hold THEN public.bodyshop_card_held_working_minutes(p_card.id, v_start, coalesce(v_end, p_now)) ELSE 0 END, 0);
    IF NOT v_qc_done THEN
      v_timing := CASE WHEN v_used >= v_limit THEN 'overdue' WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon' ELSE 'on_time' END;
    END IF;
  END IF;
  v_jobs := v_jobs || jsonb_build_array(jsonb_build_object(
    'key', 'qc', 'n', 6, 'label', public.bodyshop_floor_job_label('qc'),
    'status', CASE WHEN v_qc_done THEN 'done' WHEN NOT v_all_work_done THEN 'waiting'
                   WHEN v_hold THEN 'on_hold' WHEN NOT v_inc_ok THEN 'not_assigned' ELSE 'in_progress' END,
    'worker', CASE WHEN v_inc_ok THEN jsonb_build_object('role', 'FLOOR_INCHARGE', 'code', upper(btrim(p_ba.supervisor_employee_code)),
                                                       'name', p_ba.supervisor_employee_name) END,
    'helper', NULL, 'has_helper', false, 'extra', '[]'::jsonb,
    'last_check', CASE WHEN v_qc_last.id IS NOT NULL THEN jsonb_build_object('result', v_qc_last.result, 'defect', v_qc_last.defect_type,
                       'back_to', v_qc_last.back_to_job, 'note', v_qc_last.note, 'at', v_qc_last.created_at, 'by', v_qc_last.checked_by_code) END,
    'started_at', v_start, 'done_at', v_end, 'limit_minutes', v_limit, 'used_minutes', v_used, 'timing', v_timing));

  IF v_current IS NULL AND NOT v_qc_done AND v_all_work_done THEN v_current := 'qc'; END IF;
  IF NOT v_assign_done AND NOT v_qc_done THEN v_current := 'assign'; END IF;

  v_column := CASE
    WHEN v_qc_done THEN 'ready_ri'
    WHEN v_current = 'assign' THEN 'waiting_team'
    ELSE coalesce(v_current, 'qc') END;

  -- EDP tag
  SELECT * INTO p FROM (SELECT p_ba.edp_employee_code AS code, p_ba.edp_employee_name AS name, lower(btrim(coalesce(p_ba.edp_work_status, ''))) AS st) z;
  v_edp := jsonb_build_object(
    'status', CASE WHEN upper(coalesce(p.code, '')) = 'NOT_REQUIRED' OR p.st = 'not_required' THEN 'not_needed'
                   WHEN NOT public._bodyshop_floor_role_slot_active(p.code) THEN 'not_assigned'
                   WHEN p.st = 'completed' THEN 'done' ELSE 'in_progress' END,
    'code', p.code, 'name', p.name);

  -- Step 5 clock: same maths as bodyshop_step_timing(p_card.id, p_now), from the card already in hand
  -- (bodyshop_step_timing read the card again under card RLS, ≈6 ms a call, and ran for every car).
  IF p_card.step = 5 THEN
    IF c.pause_on_hold THEN
      v_s5_held := public.bodyshop_card_held_working_minutes(p_card.id, p_card.step_started_at, p_now);
    END IF;
    v_s5_used := greatest(public.bodyshop_working_minutes(p_card.step_started_at, p_now) - v_s5_held, 0);
    IF p_card.overall_status <> 'active' OR v_s5_limit IS NULL THEN
      v_s5_status := NULL;
      v_s5_due := NULL;
    ELSE
      v_s5_status := CASE
        WHEN v_s5_used >= v_s5_limit THEN 'overdue'
        WHEN v_s5_used * 100 >= v_s5_limit * c.due_soon_pct THEN 'due_soon'
        ELSE 'on_time' END;
      v_s5_due := public.bodyshop_add_working_minutes(p_card.step_started_at, v_s5_limit + v_s5_held);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'repair_card_id', p_card.id,
    'assignment_id', p_ba.id,
    'column', v_column,
    'current_job', v_current,
    'current_job_label', public.bodyshop_floor_job_label(v_current),
    'jobs', v_jobs,
    'edp', v_edp,
    'on_hold', v_hold,
    'hold_reason', p_card.hold_reason_code,
    'hold_note', p_card.hold_note,
    'waiting_extra_approval', v_waiting_aa,
    'incharge', CASE WHEN v_inc_ok THEN jsonb_build_object('code', upper(btrim(p_ba.supervisor_employee_code)), 'name', p_ba.supervisor_employee_name) END,
    'damage_size', v_sev,
    'damage_size_missing', v_sev IS NULL,
    'arrived_at', v_arrived,
    'floor_done', v_qc_done,
    'left_floor_at', v_left_at,
    'reopened_count', coalesce(p_ba.bs_floor_reopen_count, 0),
    'crew', jsonb_build_object('workers', v_workers, 'not_needed', v_not_needed, 'to_assign', v_to_assign),
    'step5', CASE WHEN p_card.step = 5 THEN jsonb_build_object('status', v_s5_status, 'used_minutes', v_s5_used,
                                                               'limit_minutes', v_s5_limit, 'due_at', v_s5_due) END,
    'has_assignment', v_has_ba
  );
END $function$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_assign(p_card_id integer, p_job text, p_slot text, p_employee_code text, p_not_needed_reason text DEFAULT NULL::text, p_dealer_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  v_role text;
  v_code text := upper(btrim(coalesce(p_employee_code, '')));
  v_name text;
  v_nn boolean := v_code = '' OR v_code = 'NOT_REQUIRED';
  v_reason text := nullif(btrim(coalesce(p_not_needed_reason, '')), '');
  v_status text;
  v_limit integer;
  v_cars integer[];
  v_jc text;
BEGIN
  v_role := CASE lower(coalesce(p_job, '')) || ':' || lower(coalesce(p_slot, 'worker'))
    WHEN 'assign:worker' THEN 'SUPERVISOR' WHEN 'denting:worker' THEN 'DENTOR' WHEN 'denting:helper' THEN 'DENTOR_HELPER'
    WHEN 'painting:worker' THEN 'PAINTER' WHEN 'painting:helper' THEN 'PAINTER_HELPER' WHEN 'rubbing:worker' THEN 'RUBBING'
    WHEN 'fitting:worker' THEN 'TECHNICIAN' WHEN 'edp:worker' THEN 'EDP' END;
  IF v_role IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown job.'); END IF;
  IF v_nn AND v_role = 'SUPERVISOR' THEN RETURN jsonb_build_object('ok', false, 'error', 'Choose the floor incharge.'); END IF;
  IF v_nn AND lower(coalesce(p_slot, 'worker')) = 'worker' AND (v_reason IS NULL OR length(v_reason) < 3) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Give a short reason why this job is not needed.');
  END IF;
  IF NOT v_nn THEN
    SELECT e.employee_name INTO v_name FROM public.employee_master e
     WHERE upper(btrim(e.employee_code)) = v_code AND coalesce(e.is_active, true) ORDER BY e.id DESC LIMIT 1;
    IF v_name IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Employee not found.'); END IF;
  END IF;

  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, true, p_dealer_code);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Floor work on this car is already finished.');
  END IF;

  -- DBL-0228: active car limit (the person's own number, else the job's number).
  IF NOT v_nn AND v_role IN ('DENTOR', 'DENTOR_HELPER', 'PAINTER', 'PAINTER_HELPER', 'RUBBING', 'TECHNICIAN') THEN
    SELECT coalesce(
             (SELECT l.max_active_cars FROM public.bodyshop_floor_work_limits l WHERE l.scope = 'person' AND l.key = v_code),
             (SELECT l.max_active_cars FROM public.bodyshop_floor_work_limits l WHERE l.scope = 'role' AND l.key = v_role))
      INTO v_limit;
    IF v_limit IS NOT NULL THEN
      v_cars := public._bodyshop_floor_active_cars_of(v_code);
      IF NOT (p_card_id = ANY (v_cars)) AND coalesce(array_length(v_cars, 1), 0) >= v_limit THEN
        RETURN jsonb_build_object('ok', false, 'code', 'limit_reached', 'limit', v_limit,
          'active_cars', coalesce(array_length(v_cars, 1), 0),
          'error', initcap(lower(v_name)) || ' already has ' || coalesce(array_length(v_cars, 1), 0) || ' active car'
                   || CASE WHEN coalesce(array_length(v_cars, 1), 0) = 1 THEN '' ELSE 's' END
                   || ' (limit ' || v_limit || '). Pick someone else, or finish or move one of their cars first.');
      END IF;
    END IF;
  END IF;

  v_status := CASE WHEN v_nn THEN 'not_required' ELSE 'work_inprocess' END;
  IF v_nn AND lower(coalesce(p_slot, 'worker')) = 'helper' THEN v_code := NULL; v_status := NULL; END IF;  -- no helper
  IF v_nn AND v_code IS NOT NULL THEN v_code := 'NOT_REQUIRED'; v_name := 'Not Required'; END IF;

  -- DBL-0230/0231: keep the extra workers in step with the main slot.
  --   * a slot marked not needed: that slot's extras stop. The worker and the helper are separate (DBL-0234):
  --     marking the worker not needed leaves the helper and the extra helpers as they are;
  --   * a person made the main worker or helper: they are no longer also an extra on that role.
  v_jc := upper(btrim(coalesce(nullif(btrim((r.o_ba).job_card_number), ''),
                               (SELECT k.job_card_no FROM public.bodyshop_repair_cards k WHERE k.id = p_card_id), '')));
  IF v_jc <> '' AND v_role NOT IN ('SUPERVISOR', 'EDP') THEN
    UPDATE public.bodyshop_floor_support_assignments sa SET is_active = false
     WHERE sa.is_active AND upper(btrim(sa.job_card_number)) = v_jc
       AND (CASE WHEN v_nn THEN upper(btrim(sa.support_role)) = v_role
                 ELSE upper(btrim(sa.support_role)) = v_role AND upper(btrim(sa.employee_code)) = v_code END);
  END IF;

  PERFORM set_config('bodyshop.floor_source', 'edited', true);
  UPDATE public.bodyshop_assignments SET
    supervisor_employee_code = CASE WHEN v_role = 'SUPERVISOR' THEN v_code ELSE supervisor_employee_code END,
    supervisor_employee_name = CASE WHEN v_role = 'SUPERVISOR' THEN v_name ELSE supervisor_employee_name END,
    supervisor_work_status = CASE WHEN v_role = 'SUPERVISOR' THEN coalesce(nullif(supervisor_work_status, ''), 'work_inprocess') ELSE supervisor_work_status END,
    supervisor_in_ts = CASE WHEN v_role = 'SUPERVISOR' THEN coalesce(supervisor_in_ts, now()) ELSE supervisor_in_ts END,
    dentor_employee_code = CASE WHEN v_role = 'DENTOR' THEN v_code ELSE dentor_employee_code END,
    dentor_employee_name = CASE WHEN v_role = 'DENTOR' THEN v_name ELSE dentor_employee_name END,
    dentor_work_status = CASE WHEN v_role = 'DENTOR' THEN v_status ELSE dentor_work_status END,
    dentor_in_ts = CASE WHEN v_role = 'DENTOR' AND NOT v_nn THEN coalesce(dentor_in_ts, now()) ELSE dentor_in_ts END,
    dentor_helper_employee_code = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_code ELSE dentor_helper_employee_code END,
    dentor_helper_employee_name = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_name ELSE dentor_helper_employee_name END,
    dentor_helper_work_status = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_status ELSE dentor_helper_work_status END,
    dentor_helper_in_ts = CASE WHEN v_role = 'DENTOR_HELPER' AND NOT v_nn THEN coalesce(dentor_helper_in_ts, now()) ELSE dentor_helper_in_ts END,
    painter_employee_code = CASE WHEN v_role = 'PAINTER' THEN v_code ELSE painter_employee_code END,
    painter_employee_name = CASE WHEN v_role = 'PAINTER' THEN v_name ELSE painter_employee_name END,
    painter_work_status = CASE WHEN v_role = 'PAINTER' THEN v_status ELSE painter_work_status END,
    painter_in_ts = CASE WHEN v_role = 'PAINTER' AND NOT v_nn THEN coalesce(painter_in_ts, now()) ELSE painter_in_ts END,
    painter_helper_employee_code = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_code ELSE painter_helper_employee_code END,
    painter_helper_employee_name = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_name ELSE painter_helper_employee_name END,
    painter_helper_work_status = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_status ELSE painter_helper_work_status END,
    painter_helper_in_ts = CASE WHEN v_role = 'PAINTER_HELPER' AND NOT v_nn THEN coalesce(painter_helper_in_ts, now()) ELSE painter_helper_in_ts END,
    rubbing_employee_code = CASE WHEN v_role = 'RUBBING' THEN v_code ELSE rubbing_employee_code END,
    rubbing_employee_name = CASE WHEN v_role = 'RUBBING' THEN v_name ELSE rubbing_employee_name END,
    rubbing_work_status = CASE WHEN v_role = 'RUBBING' THEN v_status ELSE rubbing_work_status END,
    rubbing_in_ts = CASE WHEN v_role = 'RUBBING' AND NOT v_nn THEN coalesce(rubbing_in_ts, now()) ELSE rubbing_in_ts END,
    technician_employee_code = CASE WHEN v_role = 'TECHNICIAN' THEN v_code ELSE technician_employee_code END,
    technician_employee_name = CASE WHEN v_role = 'TECHNICIAN' THEN v_name ELSE technician_employee_name END,
    technician_work_status = CASE WHEN v_role = 'TECHNICIAN' THEN v_status ELSE technician_work_status END,
    technician_in_ts = CASE WHEN v_role = 'TECHNICIAN' AND NOT v_nn THEN coalesce(technician_in_ts, now()) ELSE technician_in_ts END,
    edp_employee_code = CASE WHEN v_role = 'EDP' THEN v_code ELSE edp_employee_code END,
    edp_employee_name = CASE WHEN v_role = 'EDP' THEN v_name ELSE edp_employee_name END,
    edp_work_status = CASE WHEN v_role = 'EDP' THEN v_status ELSE edp_work_status END,
    edp_in_ts = CASE WHEN v_role = 'EDP' AND NOT v_nn THEN coalesce(edp_in_ts, now()) ELSE edp_in_ts END
  WHERE id = (r.o_ba).id;

  IF v_role NOT IN ('SUPERVISOR') AND lower(coalesce(p_slot, 'worker')) = 'worker' THEN
    IF v_nn THEN
      INSERT INTO public.bodyshop_floor_job_notes (repair_card_id, job_key, not_needed_reason, set_by_code)
      VALUES (p_card_id, lower(p_job), v_reason, nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''))
      ON CONFLICT (repair_card_id, job_key) DO UPDATE
        SET not_needed_reason = EXCLUDED.not_needed_reason, set_by = auth.uid(), set_by_code = EXCLUDED.set_by_code, set_at = now();
    ELSE
      UPDATE public.bodyshop_floor_job_notes SET not_needed_reason = NULL, set_by = auth.uid(), set_at = now()
       WHERE repair_card_id = p_card_id AND job_key = lower(p_job) AND not_needed_reason IS NOT NULL;
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'assignment_id', (r.o_ba).id);
END $function$;

REVOKE ALL ON FUNCTION public._bodyshop_floor_status_core(public.bodyshop_repair_cards, public.bodyshop_assignments, timestamptz, public.bodyshop_step_config, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._bodyshop_floor_status_core(public.bodyshop_repair_cards, public.bodyshop_assignments, timestamptz, public.bodyshop_step_config, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) TO authenticated, service_role;
