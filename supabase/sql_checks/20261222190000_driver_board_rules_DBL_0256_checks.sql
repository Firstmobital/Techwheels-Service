-- Checks for DBL-0256 (driver board rules). Every row must return ok = true.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
SELECT 'c1 triggers' AS check_name, count(*) = 2 AS ok FROM pg_trigger
 WHERE tgname IN ('trg_driver_trips_limit', 'trg_technician_assignments_ready_for_drop') AND tgenabled = 'O'
UNION ALL
SELECT 'c2 limit is 2', public.driver_max_open_trips() = 2
UNION ALL
SELECT 'c3 driver fixed once the car is with him',
  public.driver_trip_can_reassign('pickup', 'inspected') AND public.driver_trip_can_reassign('pickup', 'en_route')
  AND NOT public.driver_trip_can_reassign('pickup', 'in_transit') AND NOT public.driver_trip_can_reassign('pickup', 'completed')
  AND public.driver_trip_can_reassign('drop', 'inspected') AND NOT public.driver_trip_can_reassign('drop', 'in_transit')
  AND NOT public.driver_trip_can_reassign('drop', 'reached') AND NOT public.driver_trip_can_reassign('drop', 'cancelled')
UNION ALL
SELECT 'c4 floor step closed to logins',
  NOT has_function_privilege('authenticated', 'public.driver_floor_ready_for_drop(text, boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.driver_floor_ready_for_drop(text, boolean)', 'EXECUTE')
UNION ALL
SELECT 'c5 assign still open to logins',
  has_function_privilege('authenticated', 'public.driver_trip_assign(bigint, text, timestamptz)', 'EXECUTE')
UNION ALL
SELECT 'c6 no driver over the limit', NOT EXISTS (
  SELECT 1 FROM public.driver_trips
   WHERE driver_employee_code IS NOT NULL AND status NOT IN ('pending', 'completed', 'cancelled')
     AND NOT (trip_type = 'pickup' AND reception_entry_id IS NOT NULL)
   GROUP BY driver_employee_code HAVING count(*) > public.driver_max_open_trips())
UNION ALL
SELECT 'c7 add trip: logins yes, public no',
  has_function_privilege('authenticated', 'public.driver_trip_create(text,text,text,text,text,text,text,timestamptz,text,boolean,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.driver_trip_create(text,text,text,text,text,text,text,timestamptz,text,boolean,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.driver_trip_vehicle_lookup(text)', 'EXECUTE');
