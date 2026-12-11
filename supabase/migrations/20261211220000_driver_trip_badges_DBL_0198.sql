-- DBL-0198 — DRIVER-001 Phase 4: trip status chips for booking / SA / reception screens.
-- Plan: docs/Implementation_plans/webversion/categories/operations/active/DRIVER-001_DRIVER_MODULE_PLAN.md
--
-- driver_trips RLS (DBL-0197) shows trips only to coordinators (driver_management)
-- and to the assigned driver. Service Booking, Service Advisor and Reception staff
-- need to see where the vehicle is (pickup on the way, delivered...) and to know
-- when "Ready for drop" applies, without getting the full trip record (GPS, photos,
-- audit trail). This read-only function returns just the status fields for the
-- bookings / reception entries a screen is already showing.
-- Rollback: supabase/sql_checks/rollback/20261211220000_driver_trip_badges_rollback_DBL_0198.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.driver_trip_badges(
  p_booking_ids bigint[] DEFAULT NULL,
  p_reception_entry_ids bigint[] DEFAULT NULL
)
RETURNS TABLE (
  id bigint,
  trip_type text,
  status text,
  booking_id bigint,
  reception_entry_id bigint,
  driver_employee_code text,
  driver_name text,
  scheduled_at timestamptz,
  ready_for_drop_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT (public.is_admin()
          OR public.has_module_view('driver_management')
          OR public.has_module_view('service_booking')
          OR public.has_module_view('service_advisor')
          OR public.has_module_view('reception')) THEN
    RAISE EXCEPTION 'Not allowed to view driver trip status' USING ERRCODE = '42501';
  END IF;
  IF coalesce(cardinality(p_booking_ids), 0) + coalesce(cardinality(p_reception_entry_ids), 0) > 2000 THEN
    RAISE EXCEPTION 'Too many ids (max 2000)' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT t.id, t.trip_type, t.status, t.booking_id, t.reception_entry_id,
         t.driver_employee_code, t.driver_name, t.scheduled_at,
         t.ready_for_drop_at, t.completed_at, t.updated_at
    FROM public.driver_trips t
   WHERE ((p_booking_ids IS NOT NULL AND t.booking_id = ANY (p_booking_ids))
       OR (p_reception_entry_ids IS NOT NULL AND t.reception_entry_id = ANY (p_reception_entry_ids)))
     AND (t.dealer_code IS NULL OR public.is_admin() OR public.dealer_code_in_scope(t.dealer_code))
   ORDER BY t.id;
END;
$$;

COMMENT ON FUNCTION public.driver_trip_badges(bigint[], bigint[]) IS
  'DRIVER-001 (DBL-0198): status-only view of pickup/drop legs for given bookings / reception entries. Service booking, SA, reception and coordinator screens.';

REVOKE ALL ON FUNCTION public.driver_trip_badges(bigint[], bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_badges(bigint[], bigint[]) TO authenticated;

COMMIT;
