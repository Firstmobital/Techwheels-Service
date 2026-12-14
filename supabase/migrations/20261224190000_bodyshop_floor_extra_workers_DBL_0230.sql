-- DBL-0230: several workers on the same job (e.g. two dentors on one car), from the floor car page.
-- Extra workers live in the existing table bodyshop_floor_support_assignments (one row per person; the old floor
-- page and the incharge app already write it, and pay already splits each job's share between the main worker and
-- that role's extras). New SECURITY DEFINER functions bodyshop_floor_add_extra / bodyshop_floor_remove_extra write
-- it with the same rights check as bodyshop_floor_assign, the car limit (DBL-0228), and a floor history line.
-- Also:
--   * _bodyshop_floor_active_cars_of counts a car where the person is an extra (car limits);
--   * bodyshop_floor_assign: marking a job not needed stops its extras (as the incharge app does), and a person
--     made the main worker/helper stops being an extra on that role. Body otherwise = DBL-0228.
-- Extras are switched off (is_active = false), never deleted. No table or column change.
-- Rollback: re-run _bodyshop_floor_active_cars_of and bodyshop_floor_assign from
-- 20261224170000_bodyshop_floor_work_limits_DBL_0228.sql; the two new functions can stay.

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

  -- DBL-0230: keep the extra workers in step with the main slot.
  --   * job (or helper) marked not needed: its extras stop (as the incharge app does), so they take no pay share;
  --   * a person made the main worker or helper: they are no longer also an extra on that role.
  v_jc := upper(btrim(coalesce(nullif(btrim((r.o_ba).job_card_number), ''),
                               (SELECT k.job_card_no FROM public.bodyshop_repair_cards k WHERE k.id = p_card_id), '')));
  IF v_jc <> '' AND v_role NOT IN ('SUPERVISOR', 'EDP') THEN
    UPDATE public.bodyshop_floor_support_assignments sa SET is_active = false
     WHERE sa.is_active AND upper(btrim(sa.job_card_number)) = v_jc
       AND (CASE WHEN v_nn AND lower(coalesce(p_slot, 'worker')) = 'worker'
                 THEN upper(btrim(sa.support_role)) IN (v_role, v_role || '_HELPER')
                 WHEN v_nn THEN upper(btrim(sa.support_role)) = v_role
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

-- Role of a job slot that can have extras (the six floor work roles), NULL otherwise.
CREATE OR REPLACE FUNCTION public._bodyshop_floor_extra_role(p_job text, p_slot text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(coalesce(p_job, '')) || ':' || lower(coalesce(p_slot, 'worker'))
    WHEN 'denting:worker' THEN 'DENTOR' WHEN 'denting:helper' THEN 'DENTOR_HELPER'
    WHEN 'painting:worker' THEN 'PAINTER' WHEN 'painting:helper' THEN 'PAINTER_HELPER'
    WHEN 'rubbing:worker' THEN 'RUBBING' WHEN 'fitting:worker' THEN 'TECHNICIAN' END $$;

-- Add one more worker to a job (or one more helper). Same rights as bodyshop_floor_assign.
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
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL THEN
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

-- Take an extra worker off a job (switched off, never deleted). Same rights as bodyshop_floor_assign.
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
  IF (r.o_ba).bs_floor_completed_at IS NOT NULL THEN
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

REVOKE ALL ON FUNCTION public._bodyshop_floor_extra_role(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._bodyshop_floor_extra_role(text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_add_extra(integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_add_extra(integer, text, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_remove_extra(integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_remove_extra(integer, text, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public._bodyshop_floor_active_cars_of(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._bodyshop_floor_active_cars_of(text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) TO authenticated, service_role;
