-- DBL-0201 — DRIVER-001 Phase 6: driver ops reports + driver's own monthly summary.
-- Plan: docs/Implementation_plans/webversion/categories/operations/active/DRIVER-001_DRIVER_MODULE_PLAN.md
--
-- One calculation (driver_trip_report_core) feeds both:
--   * driver_trip_report()      — web Reports > Drivers (admin or driver_management view, dealer-scoped)
--   * driver_my_trip_summary()  — mobile My Trips, the signed-in driver's own numbers only
-- Read-only: no table, column or policy changes.
--
-- Definitions (also shown on the report):
--   trip date      = IST date of coalesce(scheduled_at, created_at)
--   on time        = completed trip with a scheduled time whose arrival (pickup: reached_at,
--                    drop: completed_at) is no later than scheduled_at + grace minutes (default 30)
--   pickup TAT     = assigned_at -> completed_at (completed pickups)
--   drop TAT       = ready_for_drop_at -> completed_at (completed drops)
--   duty KM        = driver_duty_log end_km - start_km (closed shifts), by duty_date
--   trip KM        = odometer_end - odometer_start
--   missing proof  = completed trip lacking any of the 4 side photos, odometer reading,
--                    signature photo or signer name, or completed with a coordinator override
-- Rollback: supabase/sql_checks/rollback/20261212100000_driver_trip_report_rollback_DBL_0201.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.driver_trip_report_core(
  p_from date,
  p_to date,
  p_branch text DEFAULT NULL,
  p_grace_minutes integer DEFAULT 30,
  p_driver_code text DEFAULT NULL,
  p_apply_scope boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
WITH params AS (
  SELECT
    nullif(btrim(coalesce(p_branch, '')), '') AS branch,
    make_interval(mins => greatest(0, least(coalesce(p_grace_minutes, 30), 240))) AS grace,
    nullif(upper(btrim(coalesce(p_driver_code, ''))), '') AS driver_code
),
t AS (
  SELECT d.*,
         (coalesce(d.scheduled_at, d.created_at) AT TIME ZONE 'Asia/Kolkata')::date AS trip_date,
         CASE WHEN d.trip_type = 'pickup' THEN d.reached_at ELSE d.completed_at END AS arrived_at,
         nullif(upper(btrim(coalesce(d.driver_employee_code, ''))), '') AS dcode
    FROM public.driver_trips d, params p
   WHERE (coalesce(d.scheduled_at, d.created_at) AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
     AND (p.branch IS NULL OR upper(p.branch) = 'ALL' OR coalesce(d.branch, '') ILIKE p.branch || '%')
     AND (p.driver_code IS NULL OR upper(btrim(coalesce(d.driver_employee_code, ''))) = p.driver_code)
     AND (NOT p_apply_scope OR public.is_admin() OR d.dealer_code IS NULL OR public.dealer_code_in_scope(d.dealer_code))
),
m AS (
  SELECT t.*,
         (t.status = 'completed') AS done,
         (t.status = 'cancelled') AS cancelled,
         (t.status = 'completed' AND t.scheduled_at IS NOT NULL AND t.arrived_at IS NOT NULL) AS ot_eligible,
         (t.status = 'completed' AND t.scheduled_at IS NOT NULL AND t.arrived_at IS NOT NULL
          AND t.arrived_at <= t.scheduled_at + (SELECT grace FROM params)) AS on_time,
         CASE WHEN t.trip_type = 'pickup' AND t.status = 'completed' AND t.assigned_at IS NOT NULL
                   AND t.completed_at >= t.assigned_at
              THEN extract(epoch FROM t.completed_at - t.assigned_at) / 60.0 END AS pickup_tat_min,
         CASE WHEN t.trip_type = 'drop' AND t.status = 'completed' AND t.ready_for_drop_at IS NOT NULL
                   AND t.completed_at >= t.ready_for_drop_at
              THEN extract(epoch FROM t.completed_at - t.ready_for_drop_at) / 60.0 END AS drop_tat_min,
         CASE WHEN t.odometer_start IS NOT NULL AND t.odometer_end IS NOT NULL AND t.odometer_end >= t.odometer_start
              THEN t.odometer_end - t.odometer_start END AS trip_km
    FROM t
),
proof AS (
  SELECT m.id,
         array_remove(ARRAY[
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.driver_trip_photos ph WHERE ph.trip_id = m.id AND ph.stage = m.trip_type AND ph.photo_type = 'front') THEN 'front photo' END,
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.driver_trip_photos ph WHERE ph.trip_id = m.id AND ph.stage = m.trip_type AND ph.photo_type = 'rear') THEN 'rear photo' END,
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.driver_trip_photos ph WHERE ph.trip_id = m.id AND ph.stage = m.trip_type AND ph.photo_type = 'left') THEN 'left photo' END,
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.driver_trip_photos ph WHERE ph.trip_id = m.id AND ph.stage = m.trip_type AND ph.photo_type = 'right') THEN 'right photo' END,
           CASE WHEN m.odometer_start IS NULL THEN 'odometer' END,
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.driver_trip_photos ph WHERE ph.trip_id = m.id AND ph.stage = m.trip_type AND ph.photo_type = 'signature') THEN 'signature' END,
           CASE WHEN nullif(btrim(coalesce(m.customer_signed_name, '')), '') IS NULL THEN 'signer name' END
         ]::text[], NULL) AS missing,
         (SELECT string_agg(DISTINCT btrim(e.metadata ->> 'override_reason'), '; ')
            FROM public.driver_trip_events e
           WHERE e.trip_id = m.id
             AND nullif(btrim(coalesce(e.metadata ->> 'override_reason', '')), '') IS NOT NULL) AS override_reason
    FROM m
   WHERE m.done
),
names AS (
  SELECT DISTINCT ON (upper(btrim(em.employee_code))) upper(btrim(em.employee_code)) AS code, em.employee_name
    FROM public.employee_master em
   WHERE upper(btrim(em.employee_code)) IN (SELECT dcode FROM m WHERE dcode IS NOT NULL
                                            UNION SELECT upper(btrim(l.employee_code)) FROM public.driver_duty_log l
                                             WHERE l.duty_date BETWEEN p_from AND p_to)
   ORDER BY upper(btrim(em.employee_code))
),
duty AS (
  SELECT l.duty_date,
         upper(btrim(l.employee_code)) AS code,
         count(*) AS shifts,
         sum(CASE WHEN l.start_km IS NOT NULL AND l.end_km IS NOT NULL AND l.end_km >= l.start_km
                  THEN l.end_km - l.start_km END) AS km,
         round((sum(extract(epoch FROM l.off_duty_at - l.on_duty_at)) FILTER (WHERE l.off_duty_at IS NOT NULL) / 3600.0)::numeric, 2) AS hours
    FROM public.driver_duty_log l, params p
   WHERE l.duty_date BETWEEN p_from AND p_to
     AND (p.driver_code IS NULL OR upper(btrim(l.employee_code)) = p.driver_code)
     AND (NOT p_apply_scope OR public.is_admin() OR l.dealer_code IS NULL OR public.dealer_code_in_scope(l.dealer_code))
     -- With a branch chosen, only drivers who had trips in that branch (duty has no branch).
     AND (p.branch IS NULL OR upper(p.branch) = 'ALL'
          OR upper(btrim(l.employee_code)) IN (SELECT dcode FROM m WHERE dcode IS NOT NULL))
   GROUP BY l.duty_date, upper(btrim(l.employee_code))
),
drivers AS (
  SELECT code FROM (SELECT dcode AS code FROM m WHERE dcode IS NOT NULL UNION SELECT code FROM duty) x
),
by_driver AS (
  SELECT dr.code,
         coalesce(n.employee_name, (SELECT max(m2.driver_name) FROM m m2 WHERE m2.dcode = dr.code), dr.code) AS name,
         count(m.id) AS trips,
         count(m.id) FILTER (WHERE m.done) AS completed,
         count(m.id) FILTER (WHERE m.cancelled) AS cancelled,
         count(m.id) FILTER (WHERE m.done AND m.trip_type = 'pickup') AS pickups_completed,
         count(m.id) FILTER (WHERE m.done AND m.trip_type = 'drop') AS drops_completed,
         count(m.id) FILTER (WHERE m.ot_eligible) AS on_time_eligible,
         count(m.id) FILTER (WHERE m.on_time) AS on_time,
         round(avg(m.pickup_tat_min)::numeric, 1) AS avg_pickup_tat_min,
         round(avg(m.drop_tat_min)::numeric, 1) AS avg_drop_tat_min,
         coalesce(sum(m.trip_km), 0) AS trip_km,
         count(pr.id) FILTER (WHERE cardinality(pr.missing) > 0 OR pr.override_reason IS NOT NULL) AS missing_proof,
         (SELECT count(DISTINCT du.duty_date) FROM duty du WHERE du.code = dr.code) AS duty_days,
         (SELECT coalesce(sum(du.km), 0) FROM duty du WHERE du.code = dr.code) AS duty_km
    FROM drivers dr
    LEFT JOIN names n ON n.code = dr.code
    LEFT JOIN m ON m.dcode = dr.code
    LEFT JOIN proof pr ON pr.id = m.id
   GROUP BY dr.code, n.employee_name
),
by_day AS (
  SELECT m.trip_date AS day,
         count(*) AS trips,
         count(*) FILTER (WHERE m.trip_type = 'pickup') AS pickups,
         count(*) FILTER (WHERE m.trip_type = 'drop') AS drops,
         count(*) FILTER (WHERE m.done) AS completed,
         count(*) FILTER (WHERE m.cancelled) AS cancelled,
         count(*) FILTER (WHERE m.ot_eligible) AS on_time_eligible,
         count(*) FILTER (WHERE m.on_time) AS on_time,
         count(DISTINCT m.dcode) AS drivers
    FROM m
   GROUP BY m.trip_date
)
SELECT jsonb_build_object(
  'from', p_from,
  'to', p_to,
  'branch', (SELECT branch FROM params),
  'grace_minutes', greatest(0, least(coalesce(p_grace_minutes, 30), 240)),
  'summary', (
    SELECT jsonb_build_object(
      'trips', count(*),
      'pickups', count(*) FILTER (WHERE trip_type = 'pickup'),
      'drops', count(*) FILTER (WHERE trip_type = 'drop'),
      'completed', count(*) FILTER (WHERE done),
      'cancelled', count(*) FILTER (WHERE cancelled),
      'open', count(*) FILTER (WHERE NOT done AND NOT cancelled),
      'unassigned', count(*) FILTER (WHERE dcode IS NULL AND NOT done AND NOT cancelled),
      'on_time_eligible', count(*) FILTER (WHERE ot_eligible),
      'on_time', count(*) FILTER (WHERE on_time),
      'avg_pickup_tat_min', round(avg(pickup_tat_min)::numeric, 1),
      'avg_drop_tat_min', round(avg(drop_tat_min)::numeric, 1),
      'trip_km', coalesce(sum(trip_km), 0),
      'duty_km', (SELECT coalesce(sum(km), 0) FROM duty),
      'missing_proof', (SELECT count(*) FROM proof WHERE cardinality(missing) > 0 OR override_reason IS NOT NULL)
    ) FROM m
  ),
  'by_driver', coalesce((
    SELECT jsonb_agg(to_jsonb(b) ORDER BY b.completed DESC, b.name) FROM by_driver b
  ), '[]'::jsonb),
  'by_day', coalesce((
    SELECT jsonb_agg(to_jsonb(d) ORDER BY d.day) FROM by_day d
  ), '[]'::jsonb),
  'duty', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'day', du.duty_date, 'code', du.code,
             'name', coalesce(n.employee_name, du.code),
             'shifts', du.shifts, 'km', du.km, 'hours', du.hours)
           ORDER BY du.duty_date, coalesce(n.employee_name, du.code))
      FROM duty du LEFT JOIN names n ON n.code = du.code
  ), '[]'::jsonb),
  'cancellations', coalesce((
    SELECT jsonb_agg(x ORDER BY x ->> 'day', (x ->> 'id')::bigint) FROM (
      SELECT jsonb_build_object(
               'id', m.id, 'day', m.trip_date, 'trip_type', m.trip_type, 'reg_number', m.reg_number,
               'customer_name', m.customer_name, 'branch', m.branch,
               'driver_name', m.driver_name, 'reason', m.cancel_reason, 'cancelled_at', m.cancelled_at) AS x
        FROM m WHERE m.cancelled
       ORDER BY m.trip_date, m.id
       LIMIT 500
    ) c
  ), '[]'::jsonb),
  'missing_proof', coalesce((
    SELECT jsonb_agg(x ORDER BY x ->> 'day', (x ->> 'id')::bigint) FROM (
      SELECT jsonb_build_object(
               'id', m.id, 'day', m.trip_date, 'trip_type', m.trip_type, 'reg_number', m.reg_number,
               'customer_name', m.customer_name, 'branch', m.branch, 'driver_name', m.driver_name,
               'missing', to_jsonb(pr.missing), 'override_reason', pr.override_reason,
               'completed_at', m.completed_at) AS x
        FROM proof pr JOIN m ON m.id = pr.id
       WHERE cardinality(pr.missing) > 0 OR pr.override_reason IS NOT NULL
       ORDER BY m.trip_date, m.id
       LIMIT 500
    ) mp
  ), '[]'::jsonb)
);
$$;

REVOKE ALL ON FUNCTION public.driver_trip_report_core(date, date, text, integer, text, boolean) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.driver_trip_report_core(date, date, text, integer, text, boolean) IS
  'DRIVER-001 Phase 6: shared driver report calculation. Not callable by clients; use driver_trip_report() or driver_my_trip_summary().';

-- Web Reports > Drivers.
CREATE OR REPLACE FUNCTION public.driver_trip_report(
  p_from date,
  p_to date,
  p_branch text DEFAULT NULL,
  p_grace_minutes integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT (public.is_admin() OR public.has_module_view('driver_management')) THEN
    RAISE EXCEPTION 'You do not have access to driver reports' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Choose a valid date range' USING ERRCODE = '22023';
  END IF;
  IF p_to - p_from > 366 THEN
    RAISE EXCEPTION 'Date range can be at most one year' USING ERRCODE = '22023';
  END IF;
  RETURN public.driver_trip_report_core(p_from, p_to, p_branch, p_grace_minutes, NULL, true);
END;
$$;

REVOKE ALL ON FUNCTION public.driver_trip_report(date, date, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_report(date, date, text, integer) TO authenticated;

-- Mobile My Trips: the signed-in driver's own numbers.
CREATE OR REPLACE FUNCTION public.driver_my_trip_summary(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_code text := nullif(btrim(coalesce(public.my_employee_code(), '')), '');
BEGIN
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'Your login is not linked to an employee code' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 THEN
    RAISE EXCEPTION 'Choose a valid date range' USING ERRCODE = '22023';
  END IF;
  RETURN public.driver_trip_report_core(p_from, p_to, NULL, 30, v_code, false);
END;
$$;

REVOKE ALL ON FUNCTION public.driver_my_trip_summary(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_my_trip_summary(date, date) TO authenticated;

COMMIT;
