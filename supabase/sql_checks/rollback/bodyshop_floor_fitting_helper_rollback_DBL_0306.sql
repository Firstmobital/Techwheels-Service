-- Rollback of DBL-0306 (fitting helper on job 3 "Fitting & electrical"):
--   20261231360000_bodyshop_floor_fitting_helper_DBL_0306.sql and 20261231370000_bodyshop_floor_fitting_helper_legacy_DBL_0306.sql.
-- Execution: This file can be run in one go. Safe to run twice.
-- What it does: puts every changed function back exactly as it was before DBL-0306, and puts the two role checks back to
-- the six old roles. Nothing is deleted: the fitting_helper_* columns, their values, their status check and any
-- FITTING_HELPER rows in bodyshop_floor_role_events / bodyshop_floor_role_daily_logs stay. The old role checks are added
-- NOT VALID, so rows saved while the feature was on are kept (new rows must use the old six roles again).
-- After the rollback the old functions do not read the fitting_helper_* columns: a helper still saved there is simply not
-- shown or counted. Roll back the web and app changes first (they write 'fitting:helper').
-- Optional, manual only (clears the slots, keeps the columns): see the commented block at the end.
-- Function bodies: _bodyshop_floor_status_core / bodyshop_floor_role_pipeline_step = DBL-0238; bodyshop_floor_role_label /
-- bodyshop_floor_slots = 20261219130000; bodyshop_floor_assign / bodyshop_floor_qc = DBL-0267;
-- complete_bodyshop_floor_work_role / bodyshop_floor_start_role = 20261220100000; _bodyshop_floor_active_cars_of = DBL-0230;
-- bodyshop_assignments_merge_active_insert / reopen_bodyshop_floor_for_rework / bodyshop_floor_work_user_assigned_to_jc =
-- production as read on 25 Dec 2026, before DBL-0306. Grants are kept by CREATE OR REPLACE.

BEGIN;

-- ── 1. Functions of 20261231360000 ──────────────────────────────────────────
-- bodyshop_floor_role_pipeline_step (as in 20261225150000_bodyshop_floor_fitting_before_rubbing_DBL_0238.sql)
CREATE OR REPLACE FUNCTION public.bodyshop_floor_role_pipeline_step(p_role text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(btrim(coalesce(p_role, '')))
    WHEN 'DENTOR_HELPER' THEN 1 WHEN 'DENTOR' THEN 1
    WHEN 'PAINTER_HELPER' THEN 2 WHEN 'PAINTER' THEN 2
    WHEN 'TECHNICIAN' THEN 3 WHEN 'RUBBING' THEN 4 END $$;

-- bodyshop_floor_role_label (as in 20261219130000_bodyshop_steps_v1_floor_app.sql)
CREATE OR REPLACE FUNCTION public.bodyshop_floor_role_label(p_role text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(btrim(coalesce(p_role, '')))
    WHEN 'DENTOR_HELPER' THEN 'Denter helper' WHEN 'DENTOR' THEN 'Denter' WHEN 'PAINTER_HELPER' THEN 'Painter helper'
    WHEN 'PAINTER' THEN 'Painter' WHEN 'TECHNICIAN' THEN 'Technician' WHEN 'RUBBING' THEN 'Rubbing' END $$;

-- bodyshop_floor_slots (as in 20261219130000_bodyshop_steps_v1_floor_app.sql)
CREATE OR REPLACE FUNCTION public.bodyshop_floor_slots(ba public.bodyshop_assignments)
RETURNS TABLE (floor_role text, step integer, employee_code text, employee_name text, work_status text, in_ts timestamptz, out_ts timestamptz)
LANGUAGE sql IMMUTABLE AS $$
  SELECT x.r, public.bodyshop_floor_role_pipeline_step(x.r), upper(btrim(x.c)), x.n, lower(btrim(coalesce(x.s, ''))), x.i, x.o
    FROM (VALUES
      ('DENTOR_HELPER', ba.dentor_helper_employee_code, ba.dentor_helper_employee_name, ba.dentor_helper_work_status, ba.dentor_helper_in_ts, ba.dentor_helper_out_ts),
      ('DENTOR', ba.dentor_employee_code, ba.dentor_employee_name, ba.dentor_work_status, ba.dentor_in_ts, ba.dentor_out_ts),
      ('PAINTER_HELPER', ba.painter_helper_employee_code, ba.painter_helper_employee_name, ba.painter_helper_work_status, ba.painter_helper_in_ts, ba.painter_helper_out_ts),
      ('PAINTER', ba.painter_employee_code, ba.painter_employee_name, ba.painter_work_status, ba.painter_in_ts, ba.painter_out_ts),
      ('TECHNICIAN', ba.technician_employee_code, ba.technician_employee_name, ba.technician_work_status, ba.technician_in_ts, ba.technician_out_ts),
      ('RUBBING', ba.rubbing_employee_code, ba.rubbing_employee_name, ba.rubbing_work_status, ba.rubbing_in_ts, ba.rubbing_out_ts)
    ) x(r, c, n, s, i, o) $$;

-- _bodyshop_floor_status_core (as in 20261225150000_bodyshop_floor_fitting_before_rubbing_DBL_0238.sql)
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
    -- DBL-0238: roles follow the job key, not its number, so the order lives only in bodyshop_floor_job_key and
    -- bodyshop_floor_role_pipeline_step
    v_primary := CASE v_key WHEN 'denting' THEN 'DENTOR' WHEN 'painting' THEN 'PAINTER' WHEN 'fitting' THEN 'TECHNICIAN' ELSE 'RUBBING' END;
    v_helper := CASE v_key WHEN 'denting' THEN 'DENTOR_HELPER' WHEN 'painting' THEN 'PAINTER_HELPER' END;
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

-- bodyshop_floor_assign (as in 20261231160000_bodyshop_floor_admin_edit_any_time_DBL_0267.sql)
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
  v_slot record;
  v_keep_done boolean := false;   -- DBL-0267: the person is put on work that is already done
  v_at timestamptz := now();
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
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL AND NOT public.is_admin() THEN   -- DBL-0267: an admin can still correct it
    RETURN jsonb_build_object('ok', false, 'error', 'Floor work on this car is already finished.');
  END IF;

  -- DBL-0267: an admin correcting who did a job must not reopen it. A slot that was done stays done; on a finished
  -- floor a newly named person is done as of the finish time (unless an earlier job was left open by a manager
  -- exception: the job-order rule would refuse that, so the slot stays open like the others).
  IF public.is_admin() AND NOT v_nn AND v_role NOT IN ('SUPERVISOR', 'EDP') THEN
    SELECT * INTO v_slot FROM public.bodyshop_floor_slots(r.o_ba) s WHERE s.floor_role = v_role;
    v_at := coalesce(v_slot.out_ts, (r.o_ba).bs_floor_completed_at, now());
    v_keep_done := (v_slot.work_status = 'completed' AND public._bodyshop_floor_role_slot_active(v_slot.employee_code))
      OR ((r.o_ba).bs_floor_completed_at IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM public.bodyshop_floor_slots(r.o_ba) b
             WHERE b.step < v_slot.step AND public._bodyshop_floor_role_slot_active(b.employee_code)
               AND b.work_status NOT IN ('completed', 'not_required')));
  END IF;

  -- DBL-0228: active car limit (the person's own number, else the job's number).
  IF NOT v_nn AND NOT v_keep_done AND (r.o_ba).bs_floor_completed_at IS NULL
     AND v_role IN ('DENTOR', 'DENTOR_HELPER', 'PAINTER', 'PAINTER_HELPER', 'RUBBING', 'TECHNICIAN') THEN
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

  IF NOT v_keep_done THEN v_at := now(); END IF;
  v_status := CASE WHEN v_nn THEN 'not_required' WHEN v_keep_done THEN 'completed' ELSE 'work_inprocess' END;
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
    dentor_in_ts = CASE WHEN v_role = 'DENTOR' AND NOT v_nn THEN coalesce(dentor_in_ts, v_at) ELSE dentor_in_ts END,
    dentor_out_ts = CASE WHEN v_role = 'DENTOR' AND v_keep_done THEN v_at ELSE dentor_out_ts END,
    dentor_helper_employee_code = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_code ELSE dentor_helper_employee_code END,
    dentor_helper_employee_name = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_name ELSE dentor_helper_employee_name END,
    dentor_helper_work_status = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_status ELSE dentor_helper_work_status END,
    dentor_helper_in_ts = CASE WHEN v_role = 'DENTOR_HELPER' AND NOT v_nn THEN coalesce(dentor_helper_in_ts, v_at) ELSE dentor_helper_in_ts END,
    dentor_helper_out_ts = CASE WHEN v_role = 'DENTOR_HELPER' AND v_keep_done THEN v_at ELSE dentor_helper_out_ts END,
    painter_employee_code = CASE WHEN v_role = 'PAINTER' THEN v_code ELSE painter_employee_code END,
    painter_employee_name = CASE WHEN v_role = 'PAINTER' THEN v_name ELSE painter_employee_name END,
    painter_work_status = CASE WHEN v_role = 'PAINTER' THEN v_status ELSE painter_work_status END,
    painter_in_ts = CASE WHEN v_role = 'PAINTER' AND NOT v_nn THEN coalesce(painter_in_ts, v_at) ELSE painter_in_ts END,
    painter_out_ts = CASE WHEN v_role = 'PAINTER' AND v_keep_done THEN v_at ELSE painter_out_ts END,
    painter_helper_employee_code = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_code ELSE painter_helper_employee_code END,
    painter_helper_employee_name = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_name ELSE painter_helper_employee_name END,
    painter_helper_work_status = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_status ELSE painter_helper_work_status END,
    painter_helper_in_ts = CASE WHEN v_role = 'PAINTER_HELPER' AND NOT v_nn THEN coalesce(painter_helper_in_ts, v_at) ELSE painter_helper_in_ts END,
    painter_helper_out_ts = CASE WHEN v_role = 'PAINTER_HELPER' AND v_keep_done THEN v_at ELSE painter_helper_out_ts END,
    rubbing_employee_code = CASE WHEN v_role = 'RUBBING' THEN v_code ELSE rubbing_employee_code END,
    rubbing_employee_name = CASE WHEN v_role = 'RUBBING' THEN v_name ELSE rubbing_employee_name END,
    rubbing_work_status = CASE WHEN v_role = 'RUBBING' THEN v_status ELSE rubbing_work_status END,
    rubbing_in_ts = CASE WHEN v_role = 'RUBBING' AND NOT v_nn THEN coalesce(rubbing_in_ts, v_at) ELSE rubbing_in_ts END,
    rubbing_out_ts = CASE WHEN v_role = 'RUBBING' AND v_keep_done THEN v_at ELSE rubbing_out_ts END,
    technician_employee_code = CASE WHEN v_role = 'TECHNICIAN' THEN v_code ELSE technician_employee_code END,
    technician_employee_name = CASE WHEN v_role = 'TECHNICIAN' THEN v_name ELSE technician_employee_name END,
    technician_work_status = CASE WHEN v_role = 'TECHNICIAN' THEN v_status ELSE technician_work_status END,
    technician_in_ts = CASE WHEN v_role = 'TECHNICIAN' AND NOT v_nn THEN coalesce(technician_in_ts, v_at) ELSE technician_in_ts END,
    technician_out_ts = CASE WHEN v_role = 'TECHNICIAN' AND v_keep_done THEN v_at ELSE technician_out_ts END,
    edp_employee_code = CASE WHEN v_role = 'EDP' THEN v_code ELSE edp_employee_code END,
    edp_employee_name = CASE WHEN v_role = 'EDP' THEN v_name ELSE edp_employee_name END,
    edp_work_status = CASE WHEN v_role = 'EDP' AND NOT v_nn AND public.is_admin() AND edp_work_status = 'completed' THEN edp_work_status
                           WHEN v_role = 'EDP' THEN v_status ELSE edp_work_status END,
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

-- complete_bodyshop_floor_work_role (as in 20261220100000_bodyshop_floor_v2.sql)
CREATE OR REPLACE FUNCTION public.complete_bodyshop_floor_work_role(
  p_job_card_number text,
  p_floor_role text,
  p_actor_email text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_jc text := upper(trim(p_job_card_number));
  v_role text := upper(trim(p_floor_role));
  v_row public.bodyshop_assignments%ROWTYPE;
  v_me text := upper(trim(public.my_employee_code()));
  v_active int;
  v_code text;
  v_actor text := nullif(trim(p_actor_email), '');
BEGIN
  IF v_jc = '' OR v_role = '' THEN
    RETURN jsonb_build_object('error', 'Job card and role are required');
  END IF;
  IF v_role NOT IN ('DENTOR','DENTOR_HELPER','PAINTER','PAINTER_HELPER','TECHNICIAN','RUBBING') THEN
    RETURN jsonb_build_object('error', 'Invalid floor role');
  END IF;
  IF NOT public.has_module_modify('bodyshop_floor_work') THEN
    RETURN jsonb_build_object('error', 'Floor Work modify permission required');
  END IF;

  SELECT ba.* INTO v_row FROM public.bodyshop_assignments ba
   WHERE upper(trim(ba.job_card_number)) = v_jc AND ba.is_active = true
   ORDER BY (SELECT CASE WHEN public._bodyshop_floor_role_slot_active(s.employee_code) THEN 1 ELSE 0 END
               FROM public.bodyshop_floor_slots(ba) s WHERE s.floor_role = v_role) DESC NULLS LAST,
            ba.id DESC
   LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Active assignment not found'); END IF;
  IF NOT public.dealer_code_in_scope(v_row.dealer_code) THEN
    RETURN jsonb_build_object('error', 'Dealer scope denied');
  END IF;
  IF v_row.bs_floor_completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'Bodyshop floor already completed for this vehicle');
  END IF;

  SELECT s.employee_code INTO v_code FROM public.bodyshop_floor_slots(v_row) s WHERE s.floor_role = v_role;
  IF v_code IS DISTINCT FROM v_me AND NOT public.is_admin() THEN
    RETURN jsonb_build_object('error', 'You are not assigned to this role slot');
  END IF;

  v_active := public.bodyshop_floor_active_step(v_row);
  IF v_active IS NULL THEN
    RETURN jsonb_build_object('error', 'No active pipeline step for this vehicle');
  END IF;
  IF public.bodyshop_floor_role_pipeline_step(v_role) <> v_active THEN
    RETURN jsonb_build_object('error', 'This role is not active on the pipeline yet');
  END IF;

  PERFORM set_config('bodyshop.floor_source', 'app', true);
  UPDATE public.bodyshop_assignments
  SET
    dentor_work_status = CASE WHEN v_role = 'DENTOR' THEN 'completed' ELSE dentor_work_status END,
    dentor_out_ts = CASE WHEN v_role = 'DENTOR' THEN COALESCE(dentor_out_ts, now()) ELSE dentor_out_ts END,
    dentor_completed_by = CASE WHEN v_role = 'DENTOR' THEN v_actor ELSE dentor_completed_by END,
    dentor_helper_work_status = CASE WHEN v_role = 'DENTOR_HELPER' THEN 'completed' ELSE dentor_helper_work_status END,
    dentor_helper_out_ts = CASE WHEN v_role = 'DENTOR_HELPER' THEN COALESCE(dentor_helper_out_ts, now()) ELSE dentor_helper_out_ts END,
    dentor_helper_completed_by = CASE WHEN v_role = 'DENTOR_HELPER' THEN v_actor ELSE dentor_helper_completed_by END,
    painter_work_status = CASE WHEN v_role = 'PAINTER' THEN 'completed' ELSE painter_work_status END,
    painter_out_ts = CASE WHEN v_role = 'PAINTER' THEN COALESCE(painter_out_ts, now()) ELSE painter_out_ts END,
    painter_completed_by = CASE WHEN v_role = 'PAINTER' THEN v_actor ELSE painter_completed_by END,
    painter_helper_work_status = CASE WHEN v_role = 'PAINTER_HELPER' THEN 'completed' ELSE painter_helper_work_status END,
    painter_helper_out_ts = CASE WHEN v_role = 'PAINTER_HELPER' THEN COALESCE(painter_helper_out_ts, now()) ELSE painter_helper_out_ts END,
    painter_helper_completed_by = CASE WHEN v_role = 'PAINTER_HELPER' THEN v_actor ELSE painter_helper_completed_by END,
    technician_work_status = CASE WHEN v_role = 'TECHNICIAN' THEN 'completed' ELSE technician_work_status END,
    technician_out_ts = CASE WHEN v_role = 'TECHNICIAN' THEN COALESCE(technician_out_ts, now()) ELSE technician_out_ts END,
    technician_completed_by = CASE WHEN v_role = 'TECHNICIAN' THEN v_actor ELSE technician_completed_by END,
    rubbing_work_status = CASE WHEN v_role = 'RUBBING' THEN 'completed' ELSE rubbing_work_status END,
    rubbing_out_ts = CASE WHEN v_role = 'RUBBING' THEN COALESCE(rubbing_out_ts, now()) ELSE rubbing_out_ts END,
    rubbing_completed_by = CASE WHEN v_role = 'RUBBING' THEN v_actor ELSE rubbing_completed_by END
  WHERE id = v_row.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- bodyshop_floor_start_role (as in 20261220100000_bodyshop_floor_v2.sql)
CREATE OR REPLACE FUNCTION public.bodyshop_floor_start_role(p_job_card_number text, p_role text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_role text := upper(btrim(coalesce(p_role, '')));
  r public.bodyshop_assignments;
  v_slot record;
  v_err text;
  v_status text;
  v_active integer;
  v_wait text;
  v_card integer;
BEGIN
  SELECT * INTO v_slot FROM public.bodyshop_floor_my_slot(p_job_card_number, v_role);
  r := v_slot.o_row;
  v_err := v_slot.o_error;
  IF v_err IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', v_err); END IF;
  SELECT s.work_status INTO v_status FROM public.bodyshop_floor_slots(r) s WHERE s.floor_role = v_role;
  IF v_status IN ('completed', 'not_required') THEN RETURN jsonb_build_object('ok', false, 'error', 'This job is already done.'); END IF;
  v_active := public.bodyshop_floor_active_step(r);
  IF v_active IS NOT NULL AND public.bodyshop_floor_role_pipeline_step(v_role) > v_active THEN
    SELECT public.bodyshop_floor_role_label(s.floor_role) INTO v_wait FROM public.bodyshop_floor_slots(r) s
     WHERE s.step = v_active AND public._bodyshop_floor_role_slot_active(s.employee_code)
       AND s.work_status NOT IN ('completed', 'not_required')
     ORDER BY (s.floor_role LIKE '%HELPER') LIMIT 1;
    RETURN jsonb_build_object('ok', false, 'error', 'Wait for the ' || lower(coalesce(v_wait, 'previous job')) || ' to finish first.');
  END IF;

  UPDATE public.bodyshop_assignments SET
    dentor_helper_work_status = CASE WHEN v_role = 'DENTOR_HELPER' THEN 'work_inprocess' ELSE dentor_helper_work_status END,
    dentor_work_status = CASE WHEN v_role = 'DENTOR' THEN 'work_inprocess' ELSE dentor_work_status END,
    painter_helper_work_status = CASE WHEN v_role = 'PAINTER_HELPER' THEN 'work_inprocess' ELSE painter_helper_work_status END,
    painter_work_status = CASE WHEN v_role = 'PAINTER' THEN 'work_inprocess' ELSE painter_work_status END,
    technician_work_status = CASE WHEN v_role = 'TECHNICIAN' THEN 'work_inprocess' ELSE technician_work_status END,
    rubbing_work_status = CASE WHEN v_role = 'RUBBING' THEN 'work_inprocess' ELSE rubbing_work_status END
  WHERE id = r.id;

  SELECT k.id INTO v_card FROM public.bodyshop_repair_cards k
   WHERE k.id = r.repair_card_id OR (r.repair_card_id IS NULL AND upper(btrim(k.job_card_no)) = upper(btrim(r.job_card_number)))
   ORDER BY k.id DESC LIMIT 1;
  INSERT INTO public.bodyshop_floor_role_events (assignment_id, repair_card_id, job_card_number, floor_role, employee_code, event)
  VALUES (r.id, v_card, r.job_card_number, v_role, upper(btrim(coalesce(public.my_employee_code(), ''))), 'start');
  RETURN jsonb_build_object('ok', true);
END $$;

-- bodyshop_floor_qc (as in 20261231160000_bodyshop_floor_admin_edit_any_time_DBL_0267.sql)
CREATE OR REPLACE FUNCTION public.bodyshop_floor_qc(p_card_id integer, p_pass boolean, p_defect text DEFAULT NULL,
  p_back_to text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r record;
  st jsonb;
  v_me text := nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), '');
  v_who text := coalesce((SELECT e.employee_name FROM public.employee_master e WHERE upper(btrim(e.employee_code)) = v_me LIMIT 1),
                         auth.jwt() ->> 'email', 'Floor incharge');
  v_back text;
  v_job jsonb;
  v_roles text[];
  v_late boolean := false;   -- DBL-0267
BEGIN
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  st := public.bodyshop_floor_status_of(r.o_card, r.o_ba, now());
  -- DBL-0267: floor closed by a manager exception = finished without a quality check, so step 5 could never be
  -- completed. An admin can record the pass afterwards.
  v_late := coalesce(p_pass, false) AND public.is_admin() AND (r.o_ba).bs_floor_completed_at IS NOT NULL
            AND lower(btrim(coalesce((r.o_card).qc_status, ''))) <> 'pass';
  IF coalesce((st->>'floor_done')::boolean, false) AND NOT v_late THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Quality check is already passed.');
  END IF;
  IF st->>'current_job' IS DISTINCT FROM 'qc' AND NOT v_late THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Quality check opens when every job is done or not needed.');
  END IF;

  PERFORM set_config('bodyshop.floor_source', 'edited', true);
  IF p_pass THEN
    INSERT INTO public.bodyshop_floor_qc_checks (repair_card_id, assignment_id, result, note, checked_by_code)
    VALUES (p_card_id, (r.o_ba).id, 'pass', nullif(btrim(coalesce(p_note, '')), ''), v_me);
    -- old per-role QC table, so the existing reports keep working. One row per job card and role
    -- (unique), dealer code required: replace the role's row, as the classic floor page does.
    INSERT INTO public.bodyshop_floor_worker_role_qc AS q
      (job_card_number, repair_card_id, dealer_code, floor_role, employee_code, qc_status, fail_reason, checked_by_name, checked_at)
    SELECT DISTINCT ON (s.floor_role)
           (r.o_ba).job_card_number, p_card_id, (r.o_ba).dealer_code, s.floor_role, upper(btrim(s.employee_code)), 'pass', NULL, v_who, now()
      FROM public.bodyshop_floor_slots(r.o_ba) s
     WHERE s.floor_role IN ('DENTOR', 'PAINTER', 'TECHNICIAN') AND public._bodyshop_floor_role_slot_active(s.employee_code)
     ORDER BY s.floor_role
    ON CONFLICT (job_card_number, floor_role) DO UPDATE
       SET repair_card_id = EXCLUDED.repair_card_id, dealer_code = EXCLUDED.dealer_code, employee_code = EXCLUDED.employee_code,
           qc_status = 'pass', fail_reason = NULL, checked_by_name = EXCLUDED.checked_by_name, checked_at = EXCLUDED.checked_at,
           updated_at = now();
    UPDATE public.bodyshop_assignments
       SET bs_floor_completed_at = coalesce(bs_floor_completed_at, now()),   -- a late pass keeps the exception's time and name
           bs_floor_completed_by = CASE WHEN v_late THEN bs_floor_completed_by ELSE v_who END,
           supervisor_work_status = CASE WHEN public._bodyshop_floor_role_slot_active(supervisor_employee_code) THEN 'completed' ELSE supervisor_work_status END,
           supervisor_out_ts = CASE WHEN public._bodyshop_floor_role_slot_active(supervisor_employee_code) THEN coalesce(supervisor_out_ts, now()) ELSE supervisor_out_ts END
     WHERE id = (r.o_ba).id;
    UPDATE public.bodyshop_repair_cards
       SET qc_status = 'pass', qc_checked_at = now(), qc_checked_by = v_who, qc_passed_at = now(), qc_passed_by = v_who,
           floor_status = 'completed'
     WHERE id = p_card_id;
    IF v_late THEN
      INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, source, actor_code)
      VALUES (p_card_id, (r.o_ba).id, (r.o_ba).job_card_number, 'qc', 'Quality check passed (recorded by an admin after the floor was closed)', 'edited', v_me);
    END IF;
    RETURN jsonb_build_object('ok', true, 'result', 'pass');
  END IF;

  IF p_defect IS NULL OR p_defect NOT IN ('colour_mismatch','dust','orange_peel','runs_sags','denting_finish','fitting_gap','other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose the defect.');
  END IF;
  IF p_defect = 'other' AND length(btrim(coalesce(p_note, ''))) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Describe the defect.');
  END IF;
  v_back := coalesce(nullif(lower(btrim(coalesce(p_back_to, ''))), ''),
                     CASE p_defect WHEN 'denting_finish' THEN 'denting' WHEN 'fitting_gap' THEN 'fitting' ELSE 'painting' END);
  SELECT j INTO v_job FROM jsonb_array_elements(st->'jobs') j WHERE j->>'key' = v_back;
  IF v_job IS NULL OR v_job->>'status' <> 'done' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose a job that was done to send the car back to.');
  END IF;
  v_roles := CASE v_back WHEN 'denting' THEN ARRAY['DENTOR','DENTOR_HELPER'] WHEN 'painting' THEN ARRAY['PAINTER','PAINTER_HELPER']
                         WHEN 'rubbing' THEN ARRAY['RUBBING'] ELSE ARRAY['TECHNICIAN'] END;

  INSERT INTO public.bodyshop_floor_qc_checks (repair_card_id, assignment_id, result, defect_type, back_to_job, note, checked_by_code)
  VALUES (p_card_id, (r.o_ba).id, 'fail', p_defect, v_back, nullif(btrim(coalesce(p_note, '')), ''), v_me);
  INSERT INTO public.bodyshop_floor_worker_role_qc AS q
    (job_card_number, repair_card_id, dealer_code, floor_role, employee_code, qc_status, fail_reason, checked_by_name, checked_at)
  SELECT DISTINCT ON (s.floor_role)
         (r.o_ba).job_card_number, p_card_id, (r.o_ba).dealer_code, s.floor_role, upper(btrim(s.employee_code)), 'fail',
         p_defect || coalesce(': ' || nullif(btrim(p_note), ''), ''), v_who, now()
    FROM public.bodyshop_floor_slots(r.o_ba) s
   WHERE s.floor_role = ANY (v_roles) AND s.floor_role IN ('DENTOR', 'PAINTER', 'TECHNICIAN')
     AND public._bodyshop_floor_role_slot_active(s.employee_code)
   ORDER BY s.floor_role
  ON CONFLICT (job_card_number, floor_role) DO UPDATE
     SET repair_card_id = EXCLUDED.repair_card_id, dealer_code = EXCLUDED.dealer_code, employee_code = EXCLUDED.employee_code,
         qc_status = 'fail', fail_reason = EXCLUDED.fail_reason, checked_by_name = EXCLUDED.checked_by_name, checked_at = EXCLUDED.checked_at,
         updated_at = now();
  -- reopen the job (completion times are kept in the history and the QC log)
  UPDATE public.bodyshop_assignments SET
    dentor_work_status = CASE WHEN 'DENTOR' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_employee_code) THEN 'work_inprocess' ELSE dentor_work_status END,
    dentor_out_ts = CASE WHEN 'DENTOR' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_employee_code) THEN NULL ELSE dentor_out_ts END,
    dentor_helper_work_status = CASE WHEN 'DENTOR_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_helper_employee_code) THEN 'work_inprocess' ELSE dentor_helper_work_status END,
    dentor_helper_out_ts = CASE WHEN 'DENTOR_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(dentor_helper_employee_code) THEN NULL ELSE dentor_helper_out_ts END,
    painter_work_status = CASE WHEN 'PAINTER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_employee_code) THEN 'work_inprocess' ELSE painter_work_status END,
    painter_out_ts = CASE WHEN 'PAINTER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_employee_code) THEN NULL ELSE painter_out_ts END,
    painter_helper_work_status = CASE WHEN 'PAINTER_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_helper_employee_code) THEN 'work_inprocess' ELSE painter_helper_work_status END,
    painter_helper_out_ts = CASE WHEN 'PAINTER_HELPER' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(painter_helper_employee_code) THEN NULL ELSE painter_helper_out_ts END,
    rubbing_work_status = CASE WHEN 'RUBBING' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(rubbing_employee_code) THEN 'work_inprocess' ELSE rubbing_work_status END,
    rubbing_out_ts = CASE WHEN 'RUBBING' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(rubbing_employee_code) THEN NULL ELSE rubbing_out_ts END,
    technician_work_status = CASE WHEN 'TECHNICIAN' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(technician_employee_code) THEN 'work_inprocess' ELSE technician_work_status END,
    technician_out_ts = CASE WHEN 'TECHNICIAN' = ANY (v_roles) AND public._bodyshop_floor_role_slot_active(technician_employee_code) THEN NULL ELSE technician_out_ts END,
    bs_floor_reopen_count = coalesce(bs_floor_reopen_count, 0) + 1,
    bs_floor_last_reopened_at = now(),
    bs_floor_last_reopen_reason = 'QC fail: ' || replace(p_defect, '_', ' ') || coalesce(' — ' || nullif(btrim(p_note), ''), '')
  WHERE id = (r.o_ba).id;
  UPDATE public.bodyshop_repair_cards
     SET qc_status = 'fail', qc_checked_at = now(), qc_checked_by = v_who, qc_defect_type = p_defect,
         qc_fail_reason = nullif(btrim(coalesce(p_note, '')), '')
   WHERE id = p_card_id;
  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (p_card_id, (r.o_card).step, 'qc_fail', jsonb_build_object('reg_number', (r.o_card).reg_number, 'defect', p_defect,
          'back_to', v_back, 'note', p_note), auth.uid());
  RETURN jsonb_build_object('ok', true, 'result', 'fail', 'back_to', v_back);
END $$;

-- _bodyshop_floor_active_cars_of (as in 20261224190000_bodyshop_floor_extra_workers_DBL_0230.sql)
CREATE OR REPLACE FUNCTION public._bodyshop_floor_active_cars_of(p_code text, p_now timestamptz DEFAULT now())
RETURNS integer[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_cfg public.bodyshop_step_config;
  v_s5_limit integer;
  v_ids integer[];
BEGIN
  IF v_code IN ('', 'NOT_REQUIRED') THEN RETURN ARRAY[]::integer[]; END IF;
  SELECT * INTO v_cfg FROM public.bodyshop_step_config WHERE id = 1;
  SELECT s.limit_minutes INTO v_s5_limit FROM public.bodyshop_step_settings s WHERE s.step = 5;
  SELECT coalesce(array_agg(DISTINCT x.id ORDER BY x.id), ARRAY[]::integer[]) INTO v_ids
    FROM (
      SELECT k.id, public._bodyshop_floor_status_core(k, z.ba, p_now, v_cfg, v_s5_limit) AS st
        FROM public.bodyshop_repair_cards k
        JOIN LATERAL (   -- same row as bodyshop_floor_assignment_for(k)
          SELECT ba FROM public.bodyshop_assignments ba
           WHERE ba.is_active
             AND (ba.repair_card_id = k.id
                  OR (ba.repair_card_id IS NULL AND btrim(coalesce(k.job_card_no, '')) <> ''
                      AND upper(btrim(ba.job_card_number)) = upper(btrim(k.job_card_no))))
           ORDER BY (ba.repair_card_id = k.id) DESC NULLS LAST, ba.id DESC
           LIMIT 1) z ON true
       WHERE k.overall_status = 'active' AND k.step = 5
         AND (z.ba).bs_floor_completed_at IS NULL
         AND (v_code IN (upper(btrim(coalesce((z.ba).dentor_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).dentor_helper_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).painter_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).painter_helper_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).rubbing_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).technician_employee_code, ''))))
              -- DBL-0230: or an extra worker on this car
              OR EXISTS (SELECT 1 FROM public.bodyshop_floor_support_assignments sa
                          WHERE sa.is_active AND upper(btrim(sa.employee_code)) = v_code
                            AND upper(btrim(sa.job_card_number)) = upper(btrim(coalesce((z.ba).job_card_number, k.job_card_no)))))
      OFFSET 0
    ) x
   WHERE NOT coalesce((x.st->>'floor_done')::boolean, false)
     AND coalesce(x.st->>'column', '') <> 'ready_ri'
     AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(coalesce(x.st->'jobs', '[]'::jsonb)) j
              CROSS JOIN LATERAL (SELECT j->'worker' UNION ALL SELECT j->'helper'          -- DBL-0230: extras count too
                                  UNION ALL SELECT e FROM jsonb_array_elements(coalesce(j->'extra', '[]'::jsonb)) e) p(person)
        WHERE j->>'key' IN ('denting', 'painting', 'rubbing', 'fitting')
          AND coalesce(j->>'status', '') NOT IN ('done', 'not_needed')
          AND upper(btrim(coalesce(p.person->>'code', ''))) = v_code
          AND lower(coalesce(p.person->>'status', '')) <> 'completed');
  RETURN v_ids;
END $$;

-- ── 2. Functions of 20261231370000 (production bodies before DBL-0306) ──────
CREATE OR REPLACE FUNCTION public.bodyshop_assignments_merge_active_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  old public.bodyshop_assignments%ROWTYPE;
BEGIN
  IF coalesce(NEW.is_active, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  SELECT *
  INTO old
  FROM public.bodyshop_assignments
  WHERE is_active = true
    AND upper(btrim(job_card_number)) = upper(btrim(coalesce(NEW.job_card_number, '')))
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  UPDATE public.bodyshop_assignments
  SET is_active = false
  WHERE id = old.id;

  NEW.repair_card_id := COALESCE(NEW.repair_card_id, old.repair_card_id);
  NEW.reception_entry_id := COALESCE(NEW.reception_entry_id, old.reception_entry_id);
  NEW.dealer_code := COALESCE(NULLIF(btrim(NEW.dealer_code), ''), old.dealer_code);
  NEW.bs_floor_completed_at := COALESCE(NEW.bs_floor_completed_at, old.bs_floor_completed_at);
  NEW.bs_floor_completed_by := COALESCE(NEW.bs_floor_completed_by, old.bs_floor_completed_by);

  NEW.dentor_employee_code := COALESCE(NEW.dentor_employee_code, old.dentor_employee_code);
  NEW.dentor_employee_name := COALESCE(NEW.dentor_employee_name, old.dentor_employee_name);
  NEW.dentor_work_status := COALESCE(NEW.dentor_work_status, old.dentor_work_status);
  NEW.dentor_in_ts := COALESCE(NEW.dentor_in_ts, old.dentor_in_ts);
  NEW.dentor_remark := COALESCE(NEW.dentor_remark, old.dentor_remark);
  NEW.dentor_out_ts := COALESCE(NEW.dentor_out_ts, old.dentor_out_ts);
  NEW.dentor_completed_by := COALESCE(NEW.dentor_completed_by, old.dentor_completed_by);

  NEW.painter_employee_code := COALESCE(NEW.painter_employee_code, old.painter_employee_code);
  NEW.painter_employee_name := COALESCE(NEW.painter_employee_name, old.painter_employee_name);
  NEW.painter_work_status := COALESCE(NEW.painter_work_status, old.painter_work_status);
  NEW.painter_in_ts := COALESCE(NEW.painter_in_ts, old.painter_in_ts);
  NEW.painter_remark := COALESCE(NEW.painter_remark, old.painter_remark);
  NEW.painter_out_ts := COALESCE(NEW.painter_out_ts, old.painter_out_ts);
  NEW.painter_completed_by := COALESCE(NEW.painter_completed_by, old.painter_completed_by);

  NEW.technician_employee_code := COALESCE(NEW.technician_employee_code, old.technician_employee_code);
  NEW.technician_employee_name := COALESCE(NEW.technician_employee_name, old.technician_employee_name);
  NEW.technician_work_status := COALESCE(NEW.technician_work_status, old.technician_work_status);
  NEW.technician_in_ts := COALESCE(NEW.technician_in_ts, old.technician_in_ts);
  NEW.technician_remark := COALESCE(NEW.technician_remark, old.technician_remark);
  NEW.technician_out_ts := COALESCE(NEW.technician_out_ts, old.technician_out_ts);
  NEW.technician_completed_by := COALESCE(NEW.technician_completed_by, old.technician_completed_by);

  NEW.supervisor_employee_code := COALESCE(NEW.supervisor_employee_code, old.supervisor_employee_code);
  NEW.supervisor_employee_name := COALESCE(NEW.supervisor_employee_name, old.supervisor_employee_name);
  NEW.supervisor_work_status := COALESCE(NEW.supervisor_work_status, old.supervisor_work_status);
  NEW.supervisor_in_ts := COALESCE(NEW.supervisor_in_ts, old.supervisor_in_ts);
  NEW.supervisor_remark := COALESCE(NEW.supervisor_remark, old.supervisor_remark);
  NEW.supervisor_out_ts := COALESCE(NEW.supervisor_out_ts, old.supervisor_out_ts);
  NEW.supervisor_completed_by := COALESCE(NEW.supervisor_completed_by, old.supervisor_completed_by);

  NEW.dentor_helper_employee_code := COALESCE(NEW.dentor_helper_employee_code, old.dentor_helper_employee_code);
  NEW.dentor_helper_employee_name := COALESCE(NEW.dentor_helper_employee_name, old.dentor_helper_employee_name);
  NEW.dentor_helper_work_status := COALESCE(NEW.dentor_helper_work_status, old.dentor_helper_work_status);
  NEW.dentor_helper_in_ts := COALESCE(NEW.dentor_helper_in_ts, old.dentor_helper_in_ts);
  NEW.dentor_helper_remark := COALESCE(NEW.dentor_helper_remark, old.dentor_helper_remark);
  NEW.dentor_helper_out_ts := COALESCE(NEW.dentor_helper_out_ts, old.dentor_helper_out_ts);
  NEW.dentor_helper_completed_by := COALESCE(NEW.dentor_helper_completed_by, old.dentor_helper_completed_by);

  NEW.painter_helper_employee_code := COALESCE(NEW.painter_helper_employee_code, old.painter_helper_employee_code);
  NEW.painter_helper_employee_name := COALESCE(NEW.painter_helper_employee_name, old.painter_helper_employee_name);
  NEW.painter_helper_work_status := COALESCE(NEW.painter_helper_work_status, old.painter_helper_work_status);
  NEW.painter_helper_in_ts := COALESCE(NEW.painter_helper_in_ts, old.painter_helper_in_ts);
  NEW.painter_helper_remark := COALESCE(NEW.painter_helper_remark, old.painter_helper_remark);
  NEW.painter_helper_out_ts := COALESCE(NEW.painter_helper_out_ts, old.painter_helper_out_ts);
  NEW.painter_helper_completed_by := COALESCE(NEW.painter_helper_completed_by, old.painter_helper_completed_by);

  NEW.rubbing_employee_code := COALESCE(NEW.rubbing_employee_code, old.rubbing_employee_code);
  NEW.rubbing_employee_name := COALESCE(NEW.rubbing_employee_name, old.rubbing_employee_name);
  NEW.rubbing_work_status := COALESCE(NEW.rubbing_work_status, old.rubbing_work_status);
  NEW.rubbing_in_ts := COALESCE(NEW.rubbing_in_ts, old.rubbing_in_ts);
  NEW.rubbing_remark := COALESCE(NEW.rubbing_remark, old.rubbing_remark);
  NEW.rubbing_out_ts := COALESCE(NEW.rubbing_out_ts, old.rubbing_out_ts);
  NEW.rubbing_completed_by := COALESCE(NEW.rubbing_completed_by, old.rubbing_completed_by);

  NEW.edp_employee_code := COALESCE(NEW.edp_employee_code, old.edp_employee_code);
  NEW.edp_employee_name := COALESCE(NEW.edp_employee_name, old.edp_employee_name);
  NEW.edp_work_status := COALESCE(NEW.edp_work_status, old.edp_work_status);
  NEW.edp_in_ts := COALESCE(NEW.edp_in_ts, old.edp_in_ts);
  NEW.edp_remark := COALESCE(NEW.edp_remark, old.edp_remark);
  NEW.edp_out_ts := COALESCE(NEW.edp_out_ts, old.edp_out_ts);
  NEW.edp_completed_by := COALESCE(NEW.edp_completed_by,old.edp_completed_by);

  NEW.parts_incharge_employee_code := COALESCE(NEW.parts_incharge_employee_code, old.parts_incharge_employee_code);
  NEW.parts_incharge_employee_name := COALESCE(NEW.parts_incharge_employee_name, old.parts_incharge_employee_name);
  NEW.parts_incharge_work_status := COALESCE(NEW.parts_incharge_work_status, old.parts_incharge_work_status);
  NEW.parts_incharge_in_ts := COALESCE(NEW.parts_incharge_in_ts, old.parts_incharge_in_ts);
  NEW.parts_incharge_remark := COALESCE(NEW.parts_incharge_remark, old.parts_incharge_remark);
  NEW.parts_incharge_out_ts := COALESCE(NEW.parts_incharge_out_ts, old.parts_incharge_out_ts);
  NEW.parts_incharge_completed_by := COALESCE(NEW.parts_incharge_completed_by, old.parts_incharge_completed_by);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reopen_bodyshop_floor_for_rework(p_job_card_number text, p_reason text DEFAULT NULL::text, p_reset_worker_roles boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_jc text := upper(trim(p_job_card_number));
  v_row public.bodyshop_assignments%ROWTYPE;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_reset boolean := coalesce(p_reset_worker_roles, true);
  v_remark_line text;
  v_reset_count int := 0;
BEGIN
  IF v_jc = '' THEN
    RETURN jsonb_build_object('error', 'Job card number is required');
  END IF;

  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RETURN jsonb_build_object('error', 'Reopen reason is required (at least 3 characters)');
  END IF;

  IF NOT (
    public.is_admin()
    OR public.has_module_modify('bodyshop_floor')
    OR public.user_is_linked_bodyshop_floor_incharge()
  ) THEN
    RETURN jsonb_build_object('error', 'Only Admin or Floor Incharge can reopen the floor for rework');
  END IF;

  SELECT * INTO v_row
  FROM public.bodyshop_assignments ba
  WHERE upper(trim(ba.job_card_number)) = v_jc
    AND ba.is_active = true
  ORDER BY ba.id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Active floor assignment not found for this job card');
  END IF;

  IF NOT public.dealer_code_in_scope(v_row.dealer_code) THEN
    RETURN jsonb_build_object('error', 'Dealer scope denied');
  END IF;

  IF v_row.bs_floor_completed_at IS NULL THEN
    RETURN jsonb_build_object('error', 'Floor is not marked complete — nothing to reopen');
  END IF;

  IF v_reset THEN
    IF public._bodyshop_floor_role_slot_active(v_row.supervisor_employee_code)
       AND lower(coalesce(trim(v_row.supervisor_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.dentor_employee_code)
       AND lower(coalesce(trim(v_row.dentor_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.dentor_helper_employee_code)
       AND lower(coalesce(trim(v_row.dentor_helper_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.painter_employee_code)
       AND lower(coalesce(trim(v_row.painter_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.painter_helper_employee_code)
       AND lower(coalesce(trim(v_row.painter_helper_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.technician_employee_code)
       AND lower(coalesce(trim(v_row.technician_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
    IF public._bodyshop_floor_role_slot_active(v_row.rubbing_employee_code)
       AND lower(coalesce(trim(v_row.rubbing_work_status), '')) = 'completed' THEN
      v_reset_count := v_reset_count + 1;
    END IF;
  END IF;

  v_remark_line :=
    'Rework reopen #' || (coalesce(v_row.bs_floor_reopen_count, 0) + 1)::text
    || ' ('
    || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')
    || ' IST): '
    || v_reason;

  UPDATE public.bodyshop_assignments ba
  SET
    bs_floor_completed_at = NULL,
    bs_floor_completed_by = NULL,
    bs_floor_reopen_count = coalesce(ba.bs_floor_reopen_count, 0) + 1,
    bs_floor_last_reopened_at = now(),
    bs_floor_last_reopen_reason = v_reason,
    supervisor_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_in_ts),
    supervisor_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_in_ts),
    supervisor_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_out_ts),
    supervisor_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.supervisor_employee_code, ba.supervisor_work_status, ba.supervisor_completed_by),
    supervisor_remark = trim(both E'\n' from concat(coalesce(ba.supervisor_remark, ''), E'\n', v_remark_line)),
    dentor_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_in_ts),
    dentor_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_in_ts),
    dentor_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_out_ts),
    dentor_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.dentor_employee_code, ba.dentor_work_status, ba.dentor_completed_by),
    dentor_helper_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_in_ts),
    dentor_helper_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_in_ts),
    dentor_helper_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_out_ts),
    dentor_helper_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.dentor_helper_employee_code, ba.dentor_helper_work_status, ba.dentor_helper_completed_by),
    painter_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_in_ts),
    painter_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_in_ts),
    painter_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_out_ts),
    painter_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.painter_employee_code, ba.painter_work_status, ba.painter_completed_by),
    painter_helper_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_in_ts),
    painter_helper_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_in_ts),
    painter_helper_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_out_ts),
    painter_helper_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.painter_helper_employee_code, ba.painter_helper_work_status, ba.painter_helper_completed_by),
    technician_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_in_ts),
    technician_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_in_ts),
    technician_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_out_ts),
    technician_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.technician_employee_code, ba.technician_work_status, ba.technician_completed_by),
    rubbing_work_status = public._bodyshop_floor_status_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_in_ts),
    rubbing_in_ts = public._bodyshop_floor_in_ts_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_in_ts),
    rubbing_out_ts = public._bodyshop_floor_out_ts_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_out_ts),
    rubbing_completed_by = public._bodyshop_floor_completed_by_after_reopen(v_reset, ba.rubbing_employee_code, ba.rubbing_work_status, ba.rubbing_completed_by),
    updated_at = now()
  WHERE ba.id = v_row.id;

  RETURN jsonb_build_object(
    'ok', true,
    'assignment_id', v_row.id,
    'job_card_number', v_jc,
    'roles_reset_to_in_process', v_reset_count,
    'reset_worker_roles', v_reset,
    'bs_floor_reopen_count', coalesce(v_row.bs_floor_reopen_count, 0) + 1,
    'reopen_reason', v_reason
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_work_user_assigned_to_jc(p_job_card_number text, p_floor_role text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH me AS (
    SELECT upper(trim(public.my_employee_code())) AS code
  ),
  jc AS (
    SELECT upper(trim(coalesce(p_job_card_number, ''))) AS k
  ),
  role AS (
    SELECT upper(trim(coalesce(p_floor_role, ''))) AS r
  )
  SELECT EXISTS (
    SELECT 1
    FROM public.bodyshop_assignments ba, me, jc, role
    WHERE ba.is_active = true
      AND me.code <> ''
      AND (
        upper(trim(ba.job_card_number)) = jc.k
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(rc.job_card_no)) = upper(trim(ba.job_card_number))
            AND upper(trim(coalesce(rc.reg_number, ''))) = jc.k
        )
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(coalesce(rc.reg_number, ''))) = upper(trim(ba.job_card_number))
            AND upper(trim(rc.job_card_no)) = jc.k
        )
      )
      AND (
        (role.r = 'DENTOR' AND upper(trim(ba.dentor_employee_code)) = me.code)
        OR (role.r = 'DENTOR_HELPER' AND upper(trim(ba.dentor_helper_employee_code)) = me.code)
        OR (role.r = 'PAINTER' AND upper(trim(ba.painter_employee_code)) = me.code)
        OR (role.r = 'PAINTER_HELPER' AND upper(trim(ba.painter_helper_employee_code)) = me.code)
        OR (role.r = 'TECHNICIAN' AND upper(trim(ba.technician_employee_code)) = me.code)
        OR (role.r = 'RUBBING' AND upper(trim(ba.rubbing_employee_code)) = me.code)
      )
  )
  OR EXISTS (
    SELECT 1
    FROM public.bodyshop_floor_support_assignments s, me, jc, role
    WHERE s.is_active = true
      AND me.code <> ''
      AND upper(trim(s.support_role)) = role.r
      AND upper(trim(s.employee_code)) = me.code
      AND (
        upper(trim(s.job_card_number)) = jc.k
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(rc.job_card_no)) = upper(trim(s.job_card_number))
            AND upper(trim(coalesce(rc.reg_number, ''))) = jc.k
        )
        OR EXISTS (
          SELECT 1
          FROM public.bodyshop_repair_cards rc
          WHERE upper(trim(coalesce(rc.reg_number, ''))) = upper(trim(s.job_card_number))
            AND upper(trim(rc.job_card_no)) = jc.k
        )
      )
  );
$function$;


-- ── 3. Role checks: the six old roles again (NOT VALID: existing rows are kept) ─
ALTER TABLE public.bodyshop_floor_role_events DROP CONSTRAINT IF EXISTS bodyshop_floor_role_events_floor_role_check;
ALTER TABLE public.bodyshop_floor_role_events ADD CONSTRAINT bodyshop_floor_role_events_floor_role_check
  CHECK (floor_role = ANY (ARRAY['DENTOR'::text, 'DENTOR_HELPER'::text, 'PAINTER'::text, 'PAINTER_HELPER'::text,
                                 'TECHNICIAN'::text, 'RUBBING'::text])) NOT VALID;
DO $$
BEGIN
  IF to_regclass('public.bodyshop_floor_role_daily_logs') IS NOT NULL THEN
    ALTER TABLE public.bodyshop_floor_role_daily_logs DROP CONSTRAINT IF EXISTS bodyshop_floor_role_daily_logs_role_check;
    ALTER TABLE public.bodyshop_floor_role_daily_logs ADD CONSTRAINT bodyshop_floor_role_daily_logs_role_check
      CHECK (floor_role = ANY (ARRAY['DENTOR'::text, 'DENTOR_HELPER'::text, 'PAINTER'::text, 'PAINTER_HELPER'::text,
                                     'TECHNICIAN'::text, 'RUBBING'::text])) NOT VALID;
  END IF;
END $$;

COMMIT;

-- ── Optional, manual only: clear the fitting helper slots (columns and history stay) ─
-- Run by hand only if the owner asks for it. Check first which cars have one:
--   SELECT id, job_card_number, fitting_helper_employee_code, fitting_helper_work_status
--     FROM public.bodyshop_assignments WHERE fitting_helper_employee_code IS NOT NULL;
-- UPDATE public.bodyshop_assignments
--    SET fitting_helper_employee_code = NULL, fitting_helper_employee_name = NULL, fitting_helper_work_status = NULL,
--        fitting_helper_in_ts = NULL, fitting_helper_out_ts = NULL, fitting_helper_completed_by = NULL
--  WHERE fitting_helper_employee_code IS NOT NULL;
