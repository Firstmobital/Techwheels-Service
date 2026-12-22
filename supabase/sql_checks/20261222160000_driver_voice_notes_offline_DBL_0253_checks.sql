-- DBL-0253 checks: every row must be ok = true. Read-only.
SELECT 'voice note table: RLS on, clients cannot write' AS check_name,
       (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.driver_trip_voice_notes'::regclass)
       AND has_table_privilege('authenticated', 'public.driver_trip_voice_notes', 'SELECT')
       AND NOT has_table_privilege('authenticated', 'public.driver_trip_voice_notes', 'INSERT, UPDATE, DELETE')
       AND NOT has_table_privilege('anon', 'public.driver_trip_voice_notes', 'SELECT') AS ok
UNION ALL
SELECT 'one driver_trip_add_photo, with p_captured_at',
       (SELECT count(*) = 1 AND bool_and('p_captured_at' = ANY (proargnames))
          FROM pg_proc WHERE proname = 'driver_trip_add_photo' AND pronamespace = 'public'::regnamespace)
UNION ALL
SELECT 'app functions: signed-in users only',
       (SELECT count(*) = 3 AND bool_and(has_function_privilege('authenticated', oid, 'EXECUTE'))
               AND NOT bool_or(has_function_privilege('anon', oid, 'EXECUTE'))
          FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('driver_trip_add_photo', 'driver_trip_add_voice_note', 'driver_trip_retry_voice_note'))
UNION ALL
SELECT 'transcriber functions: service role only',
       (SELECT count(*) = 2 AND bool_and(has_function_privilege('service_role', oid, 'EXECUTE'))
               AND NOT bool_or(has_function_privilege('authenticated', oid, 'EXECUTE'))
          FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('driver_voice_note_claim', 'driver_voice_note_finish'));
