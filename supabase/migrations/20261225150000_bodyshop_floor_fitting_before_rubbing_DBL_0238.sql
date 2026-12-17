-- DBL-0238: floor job order — fitting & electrical now comes before rubbing & polish (owner, 17 Dec 2026: "we want
-- to interchange job no 3 and job no 4, as rubbing and polish is done after fitting and electrical").
-- New order: 1 Denting → 2 Painting → 3 Fitting & electrical → 4 Rubbing & polish → EDP → Quality check.
--   * bodyshop_floor_role_pipeline_step: TECHNICIAN = 3, RUBBING = 4 (was RUBBING 3, TECHNICIAN 4). Everything that
--     sequences the floor reads this: the job-order trigger (no Done while an earlier job is open), app start / done,
--     my floor jobs ("waiting for"), "your turn" alerts.
--   * bodyshop_floor_job_key: 3 = 'fitting', 4 = 'rubbing' (board columns JOB 3 / JOB 4, status jobs array).
--   * _bodyshop_floor_status_core: picks the job's roles by job key instead of job number. Everything else in the
--     body = DBL-0234.
-- Job limits are stored per job key (fitting 4h, rubbing 3h), so they move with the job. Job labels are unchanged.
-- No table or column change; no data changed. Cars already on the floor are re-read in the new order: a car whose
-- rubbing is open while fitting is still open now waits on fitting first.
-- Rollback: re-run bodyshop_floor_role_pipeline_step and bodyshop_floor_job_key from 20261220100000_bodyshop_floor_v2.sql
-- and _bodyshop_floor_status_core from 20261224200000_bodyshop_floor_worker_helper_separate_DBL_0234.sql.

CREATE OR REPLACE FUNCTION public.bodyshop_floor_role_pipeline_step(p_role text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(btrim(coalesce(p_role, '')))
    WHEN 'DENTOR_HELPER' THEN 1 WHEN 'DENTOR' THEN 1
    WHEN 'PAINTER_HELPER' THEN 2 WHEN 'PAINTER' THEN 2
    WHEN 'TECHNICIAN' THEN 3 WHEN 'RUBBING' THEN 4 END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_job_key(p_job integer)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_job WHEN 0 THEN 'assign' WHEN 1 THEN 'denting' WHEN 2 THEN 'painting'
    WHEN 3 THEN 'fitting' WHEN 4 THEN 'rubbing' WHEN 5 THEN 'edp' WHEN 6 THEN 'qc' END $$;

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

REVOKE ALL ON FUNCTION public._bodyshop_floor_status_core(public.bodyshop_repair_cards, public.bodyshop_assignments, timestamptz, public.bodyshop_step_config, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._bodyshop_floor_status_core(public.bodyshop_repair_cards, public.bodyshop_assignments, timestamptz, public.bodyshop_step_config, integer) TO authenticated, service_role;
