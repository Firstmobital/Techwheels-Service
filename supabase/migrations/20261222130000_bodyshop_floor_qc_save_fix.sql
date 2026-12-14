-- DBL-0220: Floor quality check "Pass" / "Fail" failed for every car.
--
-- bodyshop_floor_qc() also writes the classic per-role QC table bodyshop_floor_worker_role_qc,
-- so the old reports keep working. On production that table has
--   * dealer_code NOT NULL         -> the function never set it: "null value in column dealer_code"
--   * UNIQUE (job_card_number, floor_role) -> a car that already has a row for the role (from the
--                                    classic page, or a QC fail) could not get a second one
-- so the whole call rolled back and nothing was saved (bodyshop_floor_qc_checks had 0 rows).
--
-- Fix: write the role rows as one upsert per job card and role, with the assignment's dealer code
-- (always set on bodyshop_assignments), replacing the role's row as the classic floor page does
-- (bodyshopFloorWorkerRoleQc.ts: update the existing row, fail_reason cleared on pass).
-- Nothing else in the function changes. No table, column or data change.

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
BEGIN
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, false);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  st := public.bodyshop_floor_status_of(r.o_card, r.o_ba, now());
  IF coalesce((st->>'floor_done')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Quality check is already passed.');
  END IF;
  IF st->>'current_job' IS DISTINCT FROM 'qc' THEN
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
       SET bs_floor_completed_at = now(), bs_floor_completed_by = v_who,
           supervisor_work_status = CASE WHEN public._bodyshop_floor_role_slot_active(supervisor_employee_code) THEN 'completed' ELSE supervisor_work_status END,
           supervisor_out_ts = CASE WHEN public._bodyshop_floor_role_slot_active(supervisor_employee_code) THEN coalesce(supervisor_out_ts, now()) ELSE supervisor_out_ts END
     WHERE id = (r.o_ba).id;
    UPDATE public.bodyshop_repair_cards
       SET qc_status = 'pass', qc_checked_at = now(), qc_checked_by = v_who, qc_passed_at = now(), qc_passed_by = v_who,
           floor_status = 'completed'
     WHERE id = p_card_id;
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
