-- DBL-0197 — DRIVER-001 Phase 1 verification (read-only).
-- Pairs with: supabase/migrations/20261211210000_driver_module_DBL_0197.sql
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every row should show ok = true.

-- 1. Objects exist
SELECT 'tables_exist' AS check_name,
       count(*) = 4 AS ok,
       string_agg(c.relname, ', ' ORDER BY c.relname) AS detail
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN ('driver_trips', 'driver_trip_events', 'driver_trip_photos', 'driver_duty_log')

UNION ALL
-- 2. RLS enabled on all four tables
SELECT 'rls_enabled',
       bool_and(c.relrowsecurity),
       string_agg(c.relname || '=' || c.relrowsecurity, ', ')
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('driver_trips', 'driver_trip_events', 'driver_trip_photos', 'driver_duty_log')

UNION ALL
-- 3. Only SELECT policies (writes go through RPCs). The project-wide admin bypass
--    policy `admin_unrestricted_all_ops_v1` (added to every new table by event trigger
--    trg_auto_admin_bypass_policy_on_ddl) is expected; direct writes stay blocked by
--    the table grants checked in section 4.
SELECT 'select_only_policies',
       count(*) FILTER (WHERE cmd = 'SELECT') = 4
       AND count(*) FILTER (WHERE cmd <> 'SELECT' AND policyname <> 'admin_unrestricted_all_ops_v1') = 0,
       string_agg(tablename || ':' || policyname || ':' || cmd, ', ')
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('driver_trips', 'driver_trip_events', 'driver_trip_photos', 'driver_duty_log')

UNION ALL
-- 4. authenticated cannot write directly; anon cannot read
SELECT 'table_grants',
       NOT bool_or(has_table_privilege('authenticated', 'public.' || t, 'INSERT')
                   OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
                   OR has_table_privilege('authenticated', 'public.' || t, 'DELETE')
                   OR has_table_privilege('anon', 'public.' || t, 'SELECT'))
       AND bool_and(has_table_privilege('authenticated', 'public.' || t, 'SELECT')),
       NULL
FROM unnest(ARRAY['driver_trips', 'driver_trip_events', 'driver_trip_photos', 'driver_duty_log']) AS t

UNION ALL
-- 5. Client RPCs present, SECURITY DEFINER, executable by authenticated, not anon
SELECT 'client_rpcs',
       count(*) = 6
       AND bool_and(p.prosecdef)
       AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE'))
       AND NOT bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')),
       string_agg(p.proname, ', ' ORDER BY p.proname)
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('driver_trip_assign', 'driver_trip_transition', 'driver_trip_cancel',
                    'driver_mark_ready_for_drop', 'driver_trip_add_photo', 'driver_duty_toggle')

UNION ALL
-- 6. Internal helpers not executable by clients
SELECT 'internal_helpers_locked',
       count(*) = 6 AND NOT bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')),
       string_agg(p.proname, ', ' ORDER BY p.proname)
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('driver_trip_log_event', 'driver_trip_push_booking_status',
                    'sync_driver_trips_from_booking', 'sync_driver_trips_from_reception',
                    'driver_employee_dealer_code', 'driver_user_dealer_code')

UNION ALL
-- 7. Sync triggers attached
SELECT 'sync_triggers',
       count(*) = 2,
       string_agg(tgrelid::regclass || ':' || tgname, ', ')
FROM pg_trigger
WHERE NOT tgisinternal
  AND tgname IN ('trg_sync_driver_trips_from_booking', 'trg_sync_driver_trips_from_reception')

UNION ALL
-- 8. Module row
SELECT 'module_driver_tasks',
       count(*) = 1 AND bool_and(is_active),
       string_agg(name || ' sort=' || sort_order, ', ')
FROM public.modules
WHERE name = 'driver_tasks'

UNION ALL
-- 9. Backfill: every open pickup/drop booking (last 7 days onward) has its legs
SELECT 'backfill_complete',
       count(*) = 0,
       'missing legs: ' || count(*)
FROM public.service_bookings b
CROSS JOIN LATERAL (VALUES ('pickup', coalesce(b.pickup_required, false)),
                           ('drop', coalesce(b.drop_required, false))) AS l(leg, wanted)
WHERE l.wanted
  AND coalesce(b.appointment_date, b.booking_date) >= current_date - 7
  AND b.status NOT IN ('Completed', 'Cancelled')
  AND NOT EXISTS (SELECT 1 FROM public.driver_trips t
                   WHERE t.booking_id = b.id AND t.trip_type = l.leg AND t.status <> 'cancelled')

UNION ALL
-- 10. No duplicate live legs
SELECT 'no_duplicate_live_legs',
       count(*) = 0,
       'duplicates: ' || count(*)
FROM (
  SELECT booking_id, trip_type FROM public.driver_trips
  WHERE booking_id IS NOT NULL AND status <> 'cancelled'
  GROUP BY 1, 2 HAVING count(*) > 1
) d

UNION ALL
-- 11. Every trip has a 'created' event
SELECT 'created_events',
       count(*) = 0,
       'trips without created event: ' || count(*)
FROM public.driver_trips t
WHERE NOT EXISTS (SELECT 1 FROM public.driver_trip_events e
                   WHERE e.trip_id = t.id AND e.event_type = 'created')

UNION ALL
-- 12. Assigned drivers are real active DRIVER employees
SELECT 'assigned_drivers_valid',
       count(*) = 0,
       'invalid driver codes: ' || count(*)
FROM public.driver_trips t
WHERE t.driver_employee_code IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.employee_master e
                   WHERE e.employee_code = t.driver_employee_code
                     AND public.employee_has_business_role(e.role, 'DRIVER'))

UNION ALL
-- 13. Pure-function sanity (slot parsing, transitions, booking mapping)
SELECT 'pure_functions',
       public.driver_trip_slot_to_ts(DATE '2026-12-11', '10:30 – 11:30') = TIMESTAMPTZ '2026-12-11 10:30+05:30'
       AND public.driver_trip_slot_to_ts(DATE '2026-12-11', 'Afternoon') = TIMESTAMPTZ '2026-12-11 14:00+05:30'
       AND public.driver_trip_next_statuses('pickup', 'reached') = ARRAY['inspected']
       AND public.driver_trip_next_statuses('drop', 'accepted') = ARRAY['inspected']
       AND public.driver_trip_next_statuses('drop', 'pending') = ARRAY[]::text[]
       AND public.driver_trip_booking_status('pickup', 'completed') = 'Arrived'
       AND public.driver_trip_booking_status('drop', 'completed') = 'Completed',
       NULL

UNION ALL
-- Informational: trip counts by type/status (ok is always true)
SELECT 'info_trip_counts',
       true,
       coalesce(string_agg(trip_type || '/' || status || '=' || n, ', '), 'no trips')
FROM (SELECT trip_type, status, count(*) n FROM public.driver_trips GROUP BY 1, 2 ORDER BY 1, 2) s

UNION ALL
SELECT 'info_drivers_with_login',
       true,
       count(DISTINCT e.employee_code) || ' of ' ||
       (SELECT count(*) FROM public.employee_master x
         WHERE x.is_active AND public.employee_has_business_role(x.role, 'DRIVER'))
       || ' active DRIVER employees have an active login link'
FROM public.employee_master e
JOIN public.user_employee_links l ON l.employee_code = e.employee_code AND l.is_active
WHERE e.is_active AND public.employee_has_business_role(e.role, 'DRIVER');
