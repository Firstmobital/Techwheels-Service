-- DBL-0257 checks: every row must be true.
SELECT 'c1 both triggers are on' AS check_name, count(*) = 2 AS ok FROM pg_trigger
 WHERE tgrelid = 'public.driver_trips'::regclass AND tgname IN ('trg_driver_trips_auto_driver', 'trg_driver_trips_next_drop') AND tgenabled = 'O'
UNION ALL
SELECT 'c2 logins cannot call the helpers', NOT has_function_privilege('authenticated', 'public.driver_trip_can_take(text)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.driver_trip_pickup_of(public.driver_trips)', 'EXECUTE')
UNION ALL
SELECT 'c3 phone text for a ready car', prosrc LIKE '%Car ready for drop%' FROM pg_proc WHERE oid = 'public.trg_driver_trip_push()'::regprocedure
UNION ALL
SELECT 'c4 nobody above the limit', NOT EXISTS (
  SELECT 1 FROM public.driver_trips t
   WHERE t.driver_employee_code IS NOT NULL AND t.status NOT IN ('pending', 'completed', 'cancelled')
     AND NOT (t.trip_type = 'pickup' AND t.reception_entry_id IS NOT NULL)
   GROUP BY t.driver_employee_code HAVING count(*) > public.driver_max_open_trips());
