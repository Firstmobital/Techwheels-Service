-- DBL-0201 — DRIVER-001 Phase 6 verification (read-only).
-- Pairs with: supabase/migrations/20261212100000_driver_trip_report_DBL_0201.sql
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every row should show ok = true.

-- 1. Three functions exist with the expected signatures
SELECT 'report_fns_exist' AS check_name,
       count(*) = 3 AS ok,
       string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', '; ' ORDER BY p.proname) AS detail
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
    ('driver_trip_report_core', 'p_from date, p_to date, p_branch text, p_grace_minutes integer, p_driver_code text, p_apply_scope boolean'),
    ('driver_trip_report', 'p_from date, p_to date, p_branch text, p_grace_minutes integer'),
    ('driver_my_trip_summary', 'p_from date, p_to date'))

UNION ALL
-- 2. Wrappers are SECURITY DEFINER + STABLE with pinned search_path; core is not SECURITY DEFINER
SELECT 'fn_security_shape',
       bool_and(CASE WHEN p.proname = 'driver_trip_report_core' THEN NOT p.prosecdef ELSE p.prosecdef END)
         AND bool_and(p.provolatile = 's')
         AND bool_and(array_to_string(p.proconfig, ',') LIKE '%search_path=public%'),
       string_agg(p.proname || ' secdef=' || p.prosecdef, '; ' ORDER BY p.proname)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN ('driver_trip_report_core', 'driver_trip_report', 'driver_my_trip_summary')

UNION ALL
-- 3. Grants: core not callable by clients; wrappers callable by authenticated, not anon
SELECT 'fn_grants',
       NOT has_function_privilege('authenticated', 'public.driver_trip_report_core(date, date, text, integer, text, boolean)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.driver_trip_report_core(date, date, text, integer, text, boolean)', 'EXECUTE')
       AND has_function_privilege('authenticated', 'public.driver_trip_report(date, date, text, integer)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.driver_trip_report(date, date, text, integer)', 'EXECUTE')
       AND has_function_privilege('authenticated', 'public.driver_my_trip_summary(date, date)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.driver_my_trip_summary(date, date)', 'EXECUTE'),
       'core: none; wrappers: authenticated only'

UNION ALL
-- 4. Core returns every section (run as the migration owner, unscoped)
SELECT 'core_sections',
       r ?& ARRAY['from', 'to', 'branch', 'grace_minutes', 'summary', 'by_driver', 'by_day', 'duty', 'cancellations', 'missing_proof']
       AND (r -> 'summary') ?& ARRAY['trips', 'completed', 'cancelled', 'on_time_eligible', 'on_time', 'avg_pickup_tat_min', 'avg_drop_tat_min', 'duty_km', 'missing_proof']
       AND (r ->> 'grace_minutes')::int = 30,
       'sections + summary keys present; default grace 30'
FROM (SELECT public.driver_trip_report_core(current_date - 30, current_date, NULL, NULL, NULL, false) AS r) x

UNION ALL
-- 5. Core totals agree with a direct count of trips in the window (unscoped)
SELECT 'core_trip_count_matches',
       (r -> 'summary' ->> 'trips')::bigint = (
         SELECT count(*) FROM public.driver_trips d
          WHERE (coalesce(d.scheduled_at, d.created_at) AT TIME ZONE 'Asia/Kolkata')::date BETWEEN current_date - 365 AND current_date + 365),
       'report trips = ' || (r -> 'summary' ->> 'trips')
FROM (SELECT public.driver_trip_report_core(current_date - 365, current_date + 365, NULL, 30, NULL, false) AS r) x

UNION ALL
-- 6. No table or policy changes: driver tables still have their 4 DBL-0197 SELECT policies
--    (production also has the pre-existing blanket admin policy admin_unrestricted_all_ops_v1 on each)
SELECT 'no_policy_changes',
       count(*) FILTER (WHERE policyname <> 'admin_unrestricted_all_ops_v1') = 4,
       string_agg(tablename || ':' || policyname, ', ' ORDER BY tablename)
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('driver_trips', 'driver_trip_events', 'driver_trip_photos', 'driver_duty_log');
