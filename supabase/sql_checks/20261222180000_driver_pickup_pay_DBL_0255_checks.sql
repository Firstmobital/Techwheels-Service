-- DBL-0255 checks (read-only). Every row must show ok = true.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
WITH t(name) AS (VALUES ('driver_workshops'), ('driver_pay_rates'), ('driver_payments'), ('driver_payment_trips'))
SELECT '1 tables: RLS on, read-only for app users' AS check_name,
       bool_and(c.relrowsecurity
         AND has_table_privilege('authenticated', c.oid, 'SELECT')
         AND NOT has_table_privilege('authenticated', c.oid, 'INSERT')
         AND NOT has_table_privilege('authenticated', c.oid, 'UPDATE')
         AND NOT has_table_privilege('authenticated', c.oid, 'DELETE')
         AND NOT has_table_privilege('anon', c.oid, 'SELECT')) AND count(*) = 4 AS ok
  FROM t JOIN pg_class c ON c.relname = t.name AND c.relnamespace = 'public'::regnamespace
UNION ALL
SELECT '2 Google key and queue functions closed to app users',
       NOT has_function_privilege('authenticated', 'public.driver_maps_key()', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.driver_maps_key()', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.driver_route_claim(integer)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.driver_route_finish(bigint,integer,text,numeric,text)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.driver_trip_money(date,date,text)', 'EXECUTE')
   AND has_function_privilege('service_role', 'public.driver_maps_key()', 'EXECUTE')
UNION ALL
SELECT '3 app functions open to signed-in users only',
       bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
       AND count(*) = 15
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace
   AND p.proname IN ('driver_open_trips', 'driver_trip_claim', 'driver_my_pay', 'driver_tracker', 'driver_trip_register',
     'driver_period_summary', 'driver_trip_set_workshop', 'driver_trip_set_km', 'driver_pay_rate_set', 'driver_maps_key_set',
     'driver_workshop_save', 'driver_payment_send', 'driver_payment_decide', 'driver_payment_pay', 'driver_payments_list')
UNION ALL
SELECT '4 triggers present', count(*) = 2 FROM pg_trigger
 WHERE tgname IN ('trg_driver_trip_events_pay', 'trg_cash_book_entries_driver_payment') AND tgenabled = 'O'
UNION ALL
SELECT '5 two workshop pins', count(*) >= 2 FROM public.driver_workshops WHERE is_active
UNION ALL
SELECT '6 no trip in two live payments',
       NOT EXISTS (SELECT 1 FROM public.driver_payment_trips WHERE is_live GROUP BY trip_id HAVING count(*) > 1)
UNION ALL
SELECT '7 paid requests match their voucher',
       NOT EXISTS (SELECT 1 FROM public.driver_payments p JOIN public.cash_book_entries e ON e.id = p.cash_book_entry_id
                    WHERE p.status = 'paid' AND (e.status <> 'posted' OR e.cash_out <> p.amount))
ORDER BY 1;
