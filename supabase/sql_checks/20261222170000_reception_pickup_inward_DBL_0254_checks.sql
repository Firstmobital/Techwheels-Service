-- DBL-0254 checks: every row must be ok = true. Read-only.
SELECT 'handover columns exist' AS check_name,
       (SELECT count(*) = 2 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'driver_trips'
           AND column_name IN ('handed_over_to_code', 'handed_over_to_name')) AS ok
UNION ALL
SELECT 'app functions: signed-in users only',
       (SELECT count(*) = 3 AND bool_and(has_function_privilege('authenticated', oid, 'EXECUTE'))
               AND NOT bool_or(has_function_privilege('anon', oid, 'EXECUTE'))
          FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('driver_handover_receivers', 'list_reception_pickup_due', 'reception_inward_from_trip'))
UNION ALL
SELECT 'desk check is internal',
       NOT has_function_privilege('authenticated', 'public.reception_can_inward_trip(public.driver_trips)', 'EXECUTE')
UNION ALL
SELECT 'transition stores the receiver, trigger uses the chosen trip',
       (SELECT count(*) = 2 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
          AND ((proname = 'driver_trip_transition' AND prosrc LIKE '%handed_over_to_name%')
            OR (proname = 'sync_driver_trips_from_reception' AND prosrc LIKE '%app.reception_trip_id%')));
