-- DBL-0256 checks: every row must be true.
SELECT 'triggers on technician_assignments' AS check_name, count(*) = 2 AS ok FROM pg_trigger
 WHERE tgrelid = 'public.technician_assignments'::regclass AND tgname LIKE 'trg_technician_assignments_ready_for_drop_%' AND tgenabled = 'O'
UNION ALL
SELECT 'app users cannot call the function', NOT has_function_privilege('authenticated', 'public.driver_floor_set_drop(text,boolean,timestamptz)', 'EXECUTE')
UNION ALL
SELECT 'pickup already taken in is not open', prosrc LIKE '%t.reception_entry_id IS NULL%' FROM pg_proc WHERE proname = 'driver_trip_is_open'
UNION ALL
SELECT 'no recent completed car left waiting', count(*) = 0
  FROM public.driver_trips t
  JOIN public.service_reception_entries e ON e.id = t.reception_entry_id
  JOIN public.technician_assignments a ON a.job_card_number = e.jc_number
 WHERE t.trip_type = 'drop' AND t.status = 'pending' AND t.ready_for_drop_at IS NULL
   AND a.work_status = 'completed' AND a.out_ts >= now() - interval '2 days'
   AND NOT coalesce(e.gate_pass_issued, false);
