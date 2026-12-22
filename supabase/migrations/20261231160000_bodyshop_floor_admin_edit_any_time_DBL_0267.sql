-- DBL-0267. Floor car page: an admin can correct the floor work at any time while the repair is active.
--
-- After the floor was finished nobody could change the team, and a car closed with "Mark floor done without all
-- jobs" could never leave step 5: the step needs "Quality check passed" but the QC function said it was already passed.
--   * bodyshop_floor_assign / add_extra / remove_extra: "already finished" no longer stops an admin (public.is_admin()).
--     Correcting a person does not reopen a job that was done, and the car limit is not applied to finished work.
--   * bodyshop_floor_qc: an admin can record the QC pass after a manager exception (finish time and name are kept).
-- Everyone else: no change. Floor, damage size and hold already worked after the finish (only the page was locked).
-- Functions only; no table, column or data change.
-- Rollback: supabase/sql_checks/rollback/bodyshop_floor_admin_edit_any_time_rollback_DBL_0267.sql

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

CREATE OR REPLACE FUNCTION public.bodyshop_floor_add_extra(p_card_id integer, p_job text, p_slot text, p_employee_code text, p_dealer_code text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  r record;
  v_role text := public._bodyshop_floor_extra_role(p_job, p_slot);
  v_code text := upper(btrim(coalesce(p_employee_code, '')));
  v_name text;
  v_main text;
  v_jc text;
  v_limit integer;
  v_cars integer[];
BEGIN
  IF v_role IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'This job cannot have extra workers.'); END IF;
  IF v_code IN ('', 'NOT_REQUIRED') THEN RETURN jsonb_build_object('ok', false, 'error', 'Pick a person.'); END IF;
  SELECT e.employee_name INTO v_name FROM public.employee_master e
   WHERE upper(btrim(e.employee_code)) = v_code AND coalesce(e.is_active, true) ORDER BY e.id DESC LIMIT 1;
  IF v_name IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Employee not found.'); END IF;

  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, true, p_dealer_code);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL AND NOT public.is_admin() THEN   -- DBL-0267: an admin can still correct it
    RETURN jsonb_build_object('ok', false, 'error', 'Floor work on this car is already finished.');
  END IF;
  v_jc := upper(btrim(coalesce(nullif(btrim((r.o_ba).job_card_number), ''),
                               (SELECT k.job_card_no FROM public.bodyshop_repair_cards k WHERE k.id = p_card_id), '')));
  IF v_jc = '' THEN RETURN jsonb_build_object('ok', false, 'error', 'This car has no job card number yet.'); END IF;

  -- the main person of this slot: extras share the job with them (pay is split only when there is a main person)
  v_main := upper(btrim(coalesce(CASE v_role
    WHEN 'DENTOR' THEN (r.o_ba).dentor_employee_code WHEN 'DENTOR_HELPER' THEN (r.o_ba).dentor_helper_employee_code
    WHEN 'PAINTER' THEN (r.o_ba).painter_employee_code WHEN 'PAINTER_HELPER' THEN (r.o_ba).painter_helper_employee_code
    WHEN 'RUBBING' THEN (r.o_ba).rubbing_employee_code WHEN 'TECHNICIAN' THEN (r.o_ba).technician_employee_code END, '')));
  IF v_main = 'NOT_REQUIRED' THEN RETURN jsonb_build_object('ok', false, 'error', 'This job is marked not needed.'); END IF;
  IF v_main = '' THEN
    RETURN jsonb_build_object('ok', false, 'error',
      CASE WHEN v_role LIKE '%HELPER' THEN 'Pick the helper first, then add more helpers.' ELSE 'Pick the main worker first, then add more.' END);
  END IF;
  IF v_main = v_code THEN RETURN jsonb_build_object('ok', false, 'error', initcap(lower(v_name)) || ' already does this job on this car.'); END IF;
  IF EXISTS (SELECT 1 FROM public.bodyshop_floor_support_assignments sa
              WHERE sa.is_active AND upper(btrim(sa.job_card_number)) = v_jc
                AND upper(btrim(sa.support_role)) = v_role AND upper(btrim(sa.employee_code)) = v_code) THEN
    RETURN jsonb_build_object('ok', false, 'error', initcap(lower(v_name)) || ' is already on this job.');
  END IF;

  -- DBL-0228 car limit (an extra holds the car like the main worker does)
  SELECT coalesce(
           (SELECT l.max_active_cars FROM public.bodyshop_floor_work_limits l WHERE l.scope = 'person' AND l.key = v_code),
           (SELECT l.max_active_cars FROM public.bodyshop_floor_work_limits l WHERE l.scope = 'role' AND l.key = v_role))
    INTO v_limit;
  IF v_limit IS NOT NULL AND (r.o_ba).bs_floor_completed_at IS NULL THEN
    v_cars := public._bodyshop_floor_active_cars_of(v_code);
    IF NOT (p_card_id = ANY (v_cars)) AND coalesce(array_length(v_cars, 1), 0) >= v_limit THEN
      RETURN jsonb_build_object('ok', false, 'code', 'limit_reached', 'limit', v_limit,
        'active_cars', coalesce(array_length(v_cars, 1), 0),
        'error', initcap(lower(v_name)) || ' already has ' || coalesce(array_length(v_cars, 1), 0) || ' active car'
                 || CASE WHEN coalesce(array_length(v_cars, 1), 0) = 1 THEN '' ELSE 's' END
                 || ' (limit ' || v_limit || '). Pick someone else, or finish or move one of their cars first.');
    END IF;
  END IF;

  INSERT INTO public.bodyshop_floor_support_assignments (job_card_number, support_role, employee_code, employee_name, assigned_at, assigned_by, is_active)
  VALUES (v_jc, v_role, v_code, v_name, now(),
          coalesce(nullif(auth.jwt() ->> 'email', ''), nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), '')), true);
  INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, detail, source, actor_code)
  VALUES (p_card_id, (r.o_ba).id, v_jc, lower(p_job),
          public.bodyshop_floor_job_label(lower(p_job)) || ': added ' || initcap(lower(v_name))
            || CASE WHEN v_role LIKE '%HELPER' THEN ' (extra helper)' ELSE ' (extra worker)' END,
          jsonb_build_object('extra', 'added', 'role', v_role, 'code', v_code), 'edited',
          nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''));
  RETURN jsonb_build_object('ok', true);
END $function$;

CREATE OR REPLACE FUNCTION public.bodyshop_floor_remove_extra(p_card_id integer, p_job text, p_slot text, p_employee_code text, p_dealer_code text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  r record;
  v_role text := public._bodyshop_floor_extra_role(p_job, p_slot);
  v_code text := upper(btrim(coalesce(p_employee_code, '')));
  v_jc text;
  v_name text;
BEGIN
  IF v_role IS NULL OR v_code = '' THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown job.'); END IF;
  SELECT * INTO r FROM public.bodyshop_floor_row_for_edit(p_card_id, true, p_dealer_code);
  IF r.o_error IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', r.o_error); END IF;
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL AND NOT public.is_admin() THEN   -- DBL-0267: an admin can still correct it
    RETURN jsonb_build_object('ok', false, 'error', 'Floor work on this car is already finished.');
  END IF;
  v_jc := upper(btrim(coalesce(nullif(btrim((r.o_ba).job_card_number), ''),
                               (SELECT k.job_card_no FROM public.bodyshop_repair_cards k WHERE k.id = p_card_id), '')));
  UPDATE public.bodyshop_floor_support_assignments sa SET is_active = false
   WHERE sa.is_active AND upper(btrim(sa.job_card_number)) = v_jc
     AND upper(btrim(sa.support_role)) = v_role AND upper(btrim(sa.employee_code)) = v_code
  RETURNING sa.employee_name INTO v_name;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'This person is not an extra on this job.'); END IF;
  INSERT INTO public.bodyshop_floor_history (repair_card_id, assignment_id, job_card_number, job_key, what, detail, source, actor_code)
  VALUES (p_card_id, (r.o_ba).id, v_jc, lower(p_job),
          public.bodyshop_floor_job_label(lower(p_job)) || ': removed ' || initcap(lower(coalesce(v_name, v_code)))
            || CASE WHEN v_role LIKE '%HELPER' THEN ' (extra helper)' ELSE ' (extra worker)' END,
          jsonb_build_object('extra', 'removed', 'role', v_role, 'code', v_code), 'edited',
          nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''));
  RETURN jsonb_build_object('ok', true);
END $function$;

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

REVOKE ALL ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_add_extra(integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_add_extra(integer, text, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_remove_extra(integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_remove_extra(integer, text, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_qc(integer, boolean, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_qc(integer, boolean, text, text, text) TO authenticated, service_role;
