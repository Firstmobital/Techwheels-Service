-- DBL-0257 checks: every row must be true.
SELECT 'one floor trigger for drops' AS check_name, count(*) = 1 AS ok FROM pg_trigger
 WHERE tgrelid = 'public.technician_assignments'::regclass AND tgname LIKE 'trg_technician_assignments_ready_for_drop%' AND tgenabled = 'O'
UNION ALL
SELECT 'extra functions gone', count(*) = 0 FROM pg_proc WHERE proname IN ('driver_floor_set_drop', 'trg_floor_done_ready_for_drop')
UNION ALL
SELECT 'pickups added by hand are offered', prosrc LIKE '%is_manual%' FROM pg_proc WHERE proname = 'driver_trip_is_open';
