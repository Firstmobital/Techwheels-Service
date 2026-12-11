-- DBL-0199 — DRIVER-001 Phase 5 verification (read-only).
-- Pairs with: supabase/migrations/20261211230000_driver_trip_whatsapp_DBL_0199.sql
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every row should show ok = true.

-- 1. Queue columns on driver_trip_events
SELECT 'event_notify_columns' AS check_name,
       count(*) = 6 AS ok,
       string_agg(column_name, ', ' ORDER BY column_name) AS detail
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'driver_trip_events'
  AND column_name IN ('notify_kind', 'notify_status', 'notify_error', 'notify_attempts', 'notify_claimed_at', 'notify_message_id')

UNION ALL
-- 2. notify_status CHECK present
SELECT 'notify_status_check',
       count(*) = 1,
       string_agg(pg_get_constraintdef(oid), '; ')
FROM pg_constraint
WHERE conname = 'driver_trip_events_notify_status_chk'

UNION ALL
-- 3. Feature flag exists and defaults to OFF
SELECT 'flag_default_off',
       count(*) = 1 AND bool_and(column_default = 'false'),
       string_agg(column_name || ' default ' || coalesce(column_default, 'NULL'), '; ')
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'wa_agent_config' AND column_name = 'driver_trip_notify_enabled'

UNION ALL
-- 4. Five driver trip templates seeded
SELECT 'templates_seeded',
       count(*) = 5,
       string_agg(name || ':' || status, ', ' ORDER BY name)
FROM public.wa_templates
WHERE name IN ('driver_pickup_assigned_v1', 'driver_pickup_on_the_way_v1', 'driver_pickup_at_workshop_v1',
               'driver_drop_out_for_delivery_v1', 'driver_drop_delivered_v1')

UNION ALL
-- 5. Mapping function: the 5 notifying events, and a non-notifying one
SELECT 'notify_kind_mapping',
       public.driver_trip_notify_kind('pickup', 'driver_assigned', 'assigned') = 'driver_pickup_assigned_v1'
       AND public.driver_trip_notify_kind('pickup', 'status_change', 'en_route') = 'driver_pickup_on_the_way_v1'
       AND public.driver_trip_notify_kind('pickup', 'status_change', 'completed') = 'driver_pickup_at_workshop_v1'
       AND public.driver_trip_notify_kind('drop', 'status_change', 'in_transit') = 'driver_drop_out_for_delivery_v1'
       AND public.driver_trip_notify_kind('drop', 'status_change', 'completed') = 'driver_drop_delivered_v1'
       AND public.driver_trip_notify_kind('pickup', 'photo_added', 'reached') IS NULL
       AND public.driver_trip_notify_kind('drop', 'driver_assigned', 'assigned') IS NULL,
       '5 mapped events + 2 unmapped'

UNION ALL
-- 6. Both triggers on driver_trip_events
SELECT 'notify_triggers',
       count(*) = 2,
       string_agg(tgname, ', ' ORDER BY tgname)
FROM pg_trigger
WHERE tgrelid = 'public.driver_trip_events'::regclass
  AND tgname IN ('trg_driver_trip_events_tag_notify', 'trg_driver_trip_events_poke_notify')
  AND NOT tgisinternal

UNION ALL
-- 7. Queue functions: service_role only (not authenticated / anon)
SELECT 'queue_fn_grants',
       has_function_privilege('service_role', 'public.driver_trip_notify_claim(integer)', 'EXECUTE')
       AND has_function_privilege('service_role', 'public.driver_trip_notify_finish(bigint, text, text, text)', 'EXECUTE')
       AND has_function_privilege('service_role', 'public.driver_trip_notify_skip_all(text)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.driver_trip_notify_claim(integer)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.driver_trip_notify_finish(bigint, text, text, text)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.driver_trip_notify_skip_all(text)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.driver_trip_notify_claim(integer)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.invoke_driver_trip_notify()', 'EXECUTE'),
       'service_role yes; authenticated/anon no'

UNION ALL
-- 8. Sweep cron job scheduled
SELECT 'sweep_cron_job',
       count(*) = 1,
       string_agg(jobname || ' ' || schedule, '; ')
FROM cron.job
WHERE jobname = 'driver-trip-notify-sweep'

UNION ALL
-- 9. Clients still cannot write the events table directly
SELECT 'events_no_client_writes',
       NOT has_table_privilege('authenticated', 'public.driver_trip_events', 'INSERT')
       AND NOT has_table_privilege('authenticated', 'public.driver_trip_events', 'UPDATE'),
       'authenticated: SELECT only';
