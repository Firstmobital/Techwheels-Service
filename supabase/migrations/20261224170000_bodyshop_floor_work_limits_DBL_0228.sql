-- DBL-0228: Floor team "active car" limits.
-- A manager sets, in the Team load tab of /bodyshop-floor, how many active cars each job may hold at once
-- (e.g. a dentor 2) and, when needed, a different number for one person. bodyshop_floor_assign then refuses
-- to give that person another car while they are at the limit.
--
-- "Active car" = the same cars the Team load tab counts as "Cars given": an active card on the floor
-- (step 5, floor not finished, not in "Ready for RI"), where the person is the worker or helper of a job that
-- is not done or not needed, and their own part of that job is not completed. One car counts once, even when
-- the person has two jobs on it (e.g. denting and fitting).
-- The limit used: the person's own number if set, else the number for the job being given. No number = no limit.
-- Assigning the same person again on a car they already hold never counts as a new car.
--
-- New table only (no existing table changed). bodyshop_floor_assign below is production's
-- body (14 Dec 2026, same as 20261220100000_bodyshop_floor_v2.sql) with only the limit check added.
-- Rollback: re-run bodyshop_floor_assign from 20261220100000_bodyshop_floor_v2.sql; the table and the
-- new functions can stay (nothing else reads them).

CREATE TABLE IF NOT EXISTS public.bodyshop_floor_work_limits (
  id bigserial PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('role', 'person')),
  key text NOT NULL,
  max_active_cars integer CHECK (max_active_cars BETWEEN 1 AND 20),
  updated_by uuid DEFAULT auth.uid(),
  updated_by_code text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope, key)
);
COMMENT ON TABLE public.bodyshop_floor_work_limits IS
  'DBL-0228: most active floor cars at once, per job (scope role, key DENTOR...) or per person (scope person, key employee code). NULL = no limit. Written only through bodyshop_floor_set_work_limit.';

ALTER TABLE public.bodyshop_floor_work_limits ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bodyshop_floor_work_limits'
                 AND policyname = 'bodyshop_floor_work_limits_select') THEN
    CREATE POLICY bodyshop_floor_work_limits_select ON public.bodyshop_floor_work_limits
      FOR SELECT TO authenticated USING ((SELECT public.bodyshop_floor_can_view()));
  END IF;
END $$;
REVOKE ALL ON public.bodyshop_floor_work_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bodyshop_floor_work_limits TO authenticated;
GRANT ALL ON public.bodyshop_floor_work_limits TO service_role;
REVOKE ALL ON SEQUENCE public.bodyshop_floor_work_limits_id_seq FROM PUBLIC, anon, authenticated;

-- Active floor cars of one person (all dealers): card ids. Internal, used by bodyshop_floor_assign.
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
         AND v_code IN (upper(btrim(coalesce((z.ba).dentor_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).dentor_helper_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).painter_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).painter_helper_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).rubbing_employee_code, ''))),
                        upper(btrim(coalesce((z.ba).technician_employee_code, ''))))
      OFFSET 0
    ) x
   WHERE NOT coalesce((x.st->>'floor_done')::boolean, false)
     AND coalesce(x.st->>'column', '') <> 'ready_ri'
     AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(coalesce(x.st->'jobs', '[]'::jsonb)) j
              CROSS JOIN LATERAL (VALUES (j->'worker'), (j->'helper')) p(person)
        WHERE j->>'key' IN ('denting', 'painting', 'rubbing', 'fitting')
          AND coalesce(j->>'status', '') NOT IN ('done', 'not_needed')
          AND upper(btrim(coalesce(p.person->>'code', ''))) = v_code
          AND lower(coalesce(p.person->>'status', '')) <> 'completed');
  RETURN v_ids;
END $$;

-- Limits for the Team load tab: {can_edit, roles: {DENTOR: 2, ...}, people: {CODE: 3, ...}} (only set numbers).
CREATE OR REPLACE FUNCTION public.bodyshop_floor_work_limits_get()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.bodyshop_floor_can_view() THEN
    RETURN jsonb_build_object('can_edit', false, 'roles', '{}'::jsonb, 'people', '{}'::jsonb);
  END IF;
  RETURN jsonb_build_object(
    'can_edit', public.bodyshop_is_step_manager(),
    'roles', coalesce((SELECT jsonb_object_agg(l.key, l.max_active_cars) FROM public.bodyshop_floor_work_limits l
                        WHERE l.scope = 'role' AND l.max_active_cars IS NOT NULL), '{}'::jsonb),
    'people', coalesce((SELECT jsonb_object_agg(l.key, l.max_active_cars) FROM public.bodyshop_floor_work_limits l
                         WHERE l.scope = 'person' AND l.max_active_cars IS NOT NULL), '{}'::jsonb));
END $$;

-- Set or clear (p_max NULL) one limit. Manager only.
CREATE OR REPLACE FUNCTION public.bodyshop_floor_set_work_limit(p_scope text, p_key text, p_max integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_scope text := lower(btrim(coalesce(p_scope, '')));
  v_key text := upper(btrim(coalesce(p_key, '')));
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change the car limits.');
  END IF;
  IF v_scope NOT IN ('role', 'person') THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown limit.'); END IF;
  IF v_scope = 'role' AND v_key NOT IN ('DENTOR', 'DENTOR_HELPER', 'PAINTER', 'PAINTER_HELPER', 'RUBBING', 'TECHNICIAN') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Unknown job.');
  END IF;
  IF v_scope = 'person' AND NOT EXISTS (SELECT 1 FROM public.employee_master e WHERE upper(btrim(e.employee_code)) = v_key) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Employee not found.');
  END IF;
  IF p_max IS NOT NULL AND (p_max < 1 OR p_max > 20) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The limit must be between 1 and 20 cars.');
  END IF;
  INSERT INTO public.bodyshop_floor_work_limits AS l (scope, key, max_active_cars, updated_by, updated_by_code, updated_at)
  VALUES (v_scope, v_key, p_max, auth.uid(), nullif(upper(btrim(coalesce(public.my_employee_code(), ''))), ''), now())
  ON CONFLICT (scope, key) DO UPDATE
     SET max_active_cars = EXCLUDED.max_active_cars, updated_by = EXCLUDED.updated_by,
         updated_by_code = EXCLUDED.updated_by_code, updated_at = now();
  RETURN jsonb_build_object('ok', true);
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

REVOKE ALL ON FUNCTION public._bodyshop_floor_active_cars_of(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._bodyshop_floor_active_cars_of(text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_work_limits_get() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_work_limits_get() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_set_work_limit(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_set_work_limit(text, text, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_floor_assign(integer, text, text, text, text, text) TO authenticated, service_role;
