-- DBL-0252 — DRIVER-001 Phase 8 verification (read-only).
-- Pairs with: supabase/migrations/20261222130000_driver_pickup_from_booking_DBL_0252.sql
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every row should show ok = true.

SELECT 'detail_columns' AS check_name, count(*) = 8 AS ok, string_agg(column_name, ', ') AS detail
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'driver_trips'
   AND column_name IN ('alt_phone', 'variant', 'fuel_type', 'service_type', 'complaint_description',
                       'special_requests', 'sa_name', 'cre_name')
UNION ALL
SELECT 'triggers', count(*) = 3, string_agg(tgname, ', ')
  FROM pg_trigger
 WHERE NOT tgisinternal AND tgenabled = 'O'
   AND ((tgrelid = 'public.driver_trips'::regclass AND tgname IN ('trg_driver_trips_fill_details', 'trg_driver_trips_push'))
     OR (tgrelid = 'public.service_bookings'::regclass AND tgname = 'trg_sync_driver_trip_details'))
UNION ALL
SELECT 'address_gps_parser',
       public.driver_trip_address_gps('C-12 Malviya Nagar [GPS: 26.912433, 75.787270 | https://maps.google.com/?q=26.9,75.7]')
         = ARRAY[26.912433, 75.787270]
       AND public.driver_trip_address_gps('12, Vaishali Nagar, Jaipur 302021') IS NULL,
       'tag parsed; plain address gives no pin'
UNION ALL
SELECT 'open_trips_match_booking', count(*) = 0, count(*) || ' open trips differ from their booking'
  FROM public.driver_trips t JOIN public.service_bookings b ON b.id = t.booking_id
 WHERE t.status NOT IN ('completed', 'cancelled')
   AND (t.service_type, t.complaint_description, t.alt_phone)
       IS DISTINCT FROM (b.service_type, b.complaint_description, b.alt_phone)
UNION ALL
SELECT 'internal_functions_not_callable', bool_and(NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
         AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')), string_agg(p.proname, ', ')
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace
   AND p.proname IN ('driver_trip_address_gps', 'driver_trips_fill_details', 'sync_driver_trip_details_from_booking',
                     'enqueue_driver_push', 'trg_driver_trip_push');
