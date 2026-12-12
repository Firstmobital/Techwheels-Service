-- DBL-0197 rollback — DRIVER-001 Phase 1.
-- Reverses: supabase/migrations/20261211210000_driver_module_DBL_0197.sql
-- Execution: This file can be run in one go.
-- WARNING: drops all driver trip, event, photo and duty data. Storage objects under
-- {dealer}/driver-trips/ in bucket 'autodoc' are NOT deleted by this script.
-- service_bookings rows are left as they are (statuses already mirrored stay).
--
-- Soft alternative (keeps data): only run section 1 and set
--   UPDATE public.modules SET is_active = false WHERE name = 'driver_tasks';

BEGIN;

-- 1. Stop automatic trip creation
DROP TRIGGER IF EXISTS trg_sync_driver_trips_from_booking ON public.service_bookings;
DROP TRIGGER IF EXISTS trg_sync_driver_trips_from_reception ON public.service_reception_entries;

-- 2. Client RPCs
DROP FUNCTION IF EXISTS public.list_my_driver_trips(date, date, boolean);
DROP FUNCTION IF EXISTS public.driver_duty_toggle(boolean, integer, numeric, numeric);
DROP FUNCTION IF EXISTS public.driver_trip_add_photo(bigint, text, text, text, text, bigint, numeric, numeric, text, text);
DROP FUNCTION IF EXISTS public.driver_mark_ready_for_drop(bigint, bigint);
DROP FUNCTION IF EXISTS public.driver_trip_cancel(bigint, text);
DROP FUNCTION IF EXISTS public.driver_trip_transition(bigint, text, numeric, numeric, numeric, jsonb);
DROP FUNCTION IF EXISTS public.driver_trip_assign(bigint, text, timestamptz);

-- 3. Internal functions
DROP FUNCTION IF EXISTS public.sync_driver_trips_from_reception();
DROP FUNCTION IF EXISTS public.sync_driver_trips_from_booking();
DROP FUNCTION IF EXISTS public.driver_trip_push_booking_status(public.driver_trips);
DROP FUNCTION IF EXISTS public.driver_trip_log_event(public.driver_trips, text, text, text, numeric, numeric, numeric, jsonb);

-- 4. Tables (policies and trg_driver_trips_updated_at go with them)
DROP TABLE IF EXISTS public.driver_trip_photos;
DROP TABLE IF EXISTS public.driver_trip_events;
DROP TABLE IF EXISTS public.driver_duty_log;
DROP TABLE IF EXISTS public.driver_trips;

-- 5. Helpers
DROP FUNCTION IF EXISTS public.driver_trip_visible(text, text);
DROP FUNCTION IF EXISTS public.driver_trips_touch_updated_at();
DROP FUNCTION IF EXISTS public.is_driver_coordinator();
DROP FUNCTION IF EXISTS public.driver_trip_slot_to_ts(date, text);
DROP FUNCTION IF EXISTS public.driver_resolve_employee_code(text);
DROP FUNCTION IF EXISTS public.driver_employee_dealer_code(text);
DROP FUNCTION IF EXISTS public.driver_user_dealer_code(uuid);
DROP FUNCTION IF EXISTS public.driver_trip_next_statuses(text, text);
DROP FUNCTION IF EXISTS public.driver_trip_booking_status(text, text);

-- 6. Module row (permissions rows referencing it, if any, should be removed by Admin first)
DELETE FROM public.modules WHERE name = 'driver_tasks';

COMMIT;
