-- DBL-0198 rollback — DRIVER-001 Phase 4 trip status chips.
-- Reverses: supabase/migrations/20261211220000_driver_trip_badges_DBL_0198.sql
-- Execution: This file can be run in one go.
-- Effect: Service Booking / SA / Reception stop showing trip chips (the web hides them on error).

BEGIN;
DROP FUNCTION IF EXISTS public.driver_trip_badges(bigint[], bigint[]);
COMMIT;
