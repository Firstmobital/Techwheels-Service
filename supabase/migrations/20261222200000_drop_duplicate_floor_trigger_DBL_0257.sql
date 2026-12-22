-- DBL-0257: undo floor_done_ready_for_drop (DBL-0256, second file), which ran on production at 15:03 IST on
-- 2026-12-22 after driver_board_rules (DBL-0256) already did the same work. Removes its two extra floor
-- triggers and functions, and puts back driver_trip_is_open of driver_board_rules (pickups added by hand).
BEGIN;
DROP TRIGGER IF EXISTS trg_technician_assignments_ready_for_drop_ins ON public.technician_assignments;
DROP TRIGGER IF EXISTS trg_technician_assignments_ready_for_drop_upd ON public.technician_assignments;
DROP FUNCTION IF EXISTS public.trg_floor_done_ready_for_drop();
DROP FUNCTION IF EXISTS public.driver_floor_set_drop(text, boolean, timestamptz);

CREATE OR REPLACE FUNCTION public.driver_trip_is_open(t public.driver_trips)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT t.status = 'pending'
     AND t.driver_employee_code IS NULL
     AND CASE WHEN t.trip_type = 'pickup' THEN t.booking_id IS NOT NULL OR t.is_manual ELSE t.ready_for_drop_at IS NOT NULL END
     AND greatest(t.scheduled_at, t.ready_for_drop_at, t.created_at) >= now() - interval '3 days'
$$;

COMMIT;
