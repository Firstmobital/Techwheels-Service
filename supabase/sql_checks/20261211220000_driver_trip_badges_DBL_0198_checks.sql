-- DBL-0198 — DRIVER-001 Phase 4 verification (read-only).
-- Pairs with: supabase/migrations/20261211220000_driver_trip_badges_DBL_0198.sql
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every row should show ok = true.

-- 1. Function exists, SECURITY DEFINER, STABLE, pinned search_path
SELECT 'badges_fn_shape' AS check_name,
       count(*) = 1 AND bool_and(p.prosecdef) AND bool_and(p.provolatile = 's')
         AND bool_and(array_to_string(p.proconfig, ',') LIKE '%search_path=public%') AS ok,
       string_agg(pg_get_function_identity_arguments(p.oid), '; ') AS detail
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'driver_trip_badges'

UNION ALL
-- 2. authenticated may execute; anon may not
SELECT 'badges_fn_grants',
       has_function_privilege('authenticated', 'public.driver_trip_badges(bigint[], bigint[])', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.driver_trip_badges(bigint[], bigint[])', 'EXECUTE'),
       'authenticated=yes, anon=no expected'

UNION ALL
-- 3. Function body checks module access before returning rows
SELECT 'badges_fn_access_gate',
       pg_get_functiondef('public.driver_trip_badges(bigint[], bigint[])'::regprocedure) LIKE '%Not allowed to view driver trip status%',
       'raises 42501 for users without booking / SA / reception / coordinator view';
