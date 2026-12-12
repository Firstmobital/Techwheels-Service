-- DBL-0201 rollback — DRIVER-001 Phase 6 driver reports.
-- Reverses: supabase/migrations/20261212100000_driver_trip_report_DBL_0201.sql
-- Execution: This file can be run in one go.
-- Effect: Reports > Drivers and the mobile "This month" card show an error (read-only functions; no data is touched).

BEGIN;
DROP FUNCTION IF EXISTS public.driver_my_trip_summary(date, date);
DROP FUNCTION IF EXISTS public.driver_trip_report(date, date, text, integer);
DROP FUNCTION IF EXISTS public.driver_trip_report_core(date, date, text, integer, text, boolean);
COMMIT;
