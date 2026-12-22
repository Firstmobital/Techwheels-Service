-- DBL-0255 scenario test. LOCAL DATABASE ONLY (writes synthetic rows, then rolls everything back).
-- Execution: This file can be run in one go: psql -v ON_ERROR_STOP=1 -f <this file>
BEGIN;
CREATE SCHEMA t;
GRANT ALL ON SCHEMA t TO authenticated;
CREATE FUNCTION t.ok(p_name text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_name; END IF; RAISE NOTICE 'ok   %', p_name; END $$;
CREATE FUNCTION t.fails(p_name text, p_sql text, p_like text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE p_like THEN RAISE NOTICE 'ok   % (%)', p_name, SQLERRM; RETURN; END IF;
    RAISE EXCEPTION 'FAIL % got: %', p_name, SQLERRM;
  END;
  RAISE EXCEPTION 'FAIL % was allowed', p_name;
END $$;
CREATE FUNCTION t.be(p_n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_n,
                    'role', 'authenticated', 'email', 'u' || p_n || '@test')::text, true) $$;

-- 1 admin, 2 driver A, 3 driver B, 4 coordinator, 5 cashier, 6 other staff
INSERT INTO auth.users (id, email) SELECT ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test' FROM generate_series(1, 6) n;
INSERT INTO public.users (id, email, role, is_active)
SELECT ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test', CASE WHEN n = 1 THEN 'admin' ELSE 'staff' END, true
  FROM generate_series(1, 6) n ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = true;
INSERT INTO public.employee_master (employee_code, employee_name, role, location, is_active) VALUES
  ('T_DA', 'DRIVER A', 'DRIVER', 'Sitapura', true), ('T_DB', 'DRIVER B', 'DRIVER', 'Sitapura', true),
  ('T_CO', 'COORD', 'CRM', 'Sitapura', true), ('T_CA', 'CASHIER', 'ACCOUNTS', 'Sitapura', true), ('T_ST', 'STAFF', 'SA', 'Sitapura', true);
INSERT INTO public.user_employee_links (user_id, employee_code, dealer_code, is_primary, is_active)
SELECT ('00000000-0000-0000-0000-00000000000' || n)::uuid, c, '3000840', true, true
  FROM (VALUES (2, 'T_DA'), (3, 'T_DB'), (4, 'T_CO'), (5, 'T_CA'), (6, 'T_ST')) v(n, c);
INSERT INTO public.modules (id, name, label, is_active) VALUES (99001, 'driver_management', 'Driver Management', true), (99002, 'cash_book', 'Cash Book', true)
ON CONFLICT DO NOTHING;
INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify)
SELECT v.u::uuid, m.id, true, true
  FROM (VALUES ('00000000-0000-0000-0000-000000000004', 'driver_management'), ('00000000-0000-0000-0000-000000000005', 'cash_book')) v(u, m)
  JOIN public.modules m ON m.name = v.m;
INSERT INTO public.cash_book_branches (branch, opening_balance, opening_date, auto_post_from)
VALUES ('Sitapura', 5000, current_date - 30, current_date - 30) ON CONFLICT DO NOTHING;
INSERT INTO public.cash_book_voucher_series (branch, voucher_type, prefix) VALUES ('Sitapura', 'PYMT', 'T/PYMT/') ON CONFLICT DO NOTHING;
INSERT INTO public.cash_book_heads (name, kind) VALUES ('Conveyance Expenses', 'expense') ON CONFLICT DO NOTHING;

INSERT INTO public.service_bookings (id, reg_number, customer_name, customer_phone, booking_date, appointment_date, booking_time,
                                     pickup_required, pickup_address, branch, status)
SELECT 990000 + n, 'RJ14AB000' || n, 'CUST ' || n, '900000000' || n, current_date, current_date, '10:00', true,
       'Test address [GPS: 26.85, 75.80]', 'Sitapura', 'Confirmed' FROM generate_series(1, 4) n;
-- One driver takes many trips here on purpose; the limit has its own test (DBL-0256).
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_driver_trips_limit') THEN
  ALTER TABLE public.driver_trips DISABLE TRIGGER trg_driver_trips_limit; END IF; END $$;
CREATE TABLE t.x AS SELECT booking_id - 990000 AS n, id FROM public.driver_trips WHERE booking_id BETWEEN 990001 AND 990004 AND trip_type = 'pickup';
GRANT ALL ON ALL TABLES IN SCHEMA t TO authenticated;
CREATE FUNCTION t.id(p_n int) RETURNS bigint LANGUAGE sql STABLE AS 'SELECT id FROM t.x WHERE n = p_n';
SELECT t.ok('booking made the pickup trips', count(*) = 4) FROM t.x;

SET LOCAL ROLE authenticated;
-- Driver takes a trip ----------------------------------------------------------------------------
SELECT t.be(2);
SELECT t.ok('driver sees the free trips', count(*) = 4) FROM public.driver_open_trips();
SELECT public.driver_trip_claim(t.id(1));
SELECT t.ok('taken trip is accepted', status = 'accepted' AND driver_name = 'DRIVER A') FROM public.driver_trips WHERE id = t.id(1);
SELECT t.ok('second tap is harmless', (public.driver_trip_claim(t.id(1))).status = 'accepted');
SELECT t.be(3);
SELECT t.ok('taken trip leaves the list', count(*) = 3) FROM public.driver_open_trips();
SELECT t.fails('other driver cannot take it', format('SELECT public.driver_trip_claim(%s)', t.id(1)), 'Another driver%');
SELECT t.be(6);
SELECT t.ok('non-driver sees no free trips', count(*) = 0) FROM public.driver_open_trips();
SELECT t.fails('non-driver cannot take a trip', format('SELECT public.driver_trip_claim(%s)', t.id(2)), '%not linked%');
SELECT t.fails('non-coordinator cannot open the tracker', 'SELECT public.driver_tracker()', '%access%');

-- Driver works the trip ---------------------------------------------------------------------------------
CREATE FUNCTION t.run(p_n int, p_lat numeric, p_lng numeric, p_ws text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE i bigint := t.id(p_n); f text;
BEGIN
  PERFORM public.driver_trip_transition(i, 'en_route', 26.8, 75.8);
  PERFORM public.driver_trip_transition(i, 'reached', 26.86, 75.81);
  FOREACH f IN ARRAY ARRAY['front', 'rear', 'left', 'right', 'signature'] LOOP
    PERFORM public.driver_trip_add_photo(i, f, '3000840/driver-trips/' || i || '/pickup/' || f || '.jpg');
  END LOOP;
  PERFORM public.driver_trip_transition(i, 'inspected', p_lat, p_lng, NULL, '{"odometer": 1000}');
  PERFORM public.driver_trip_transition(i, 'in_transit', p_lat, p_lng, NULL,
    jsonb_strip_nulls(jsonb_build_object('customer_signed_name', 'X', 'workshop_id', p_ws)));
END $f$;
SELECT t.be(2);
SELECT t.run(1, 26.87, 75.82, NULL);
SELECT t.ok('pickup done GPS, default workshop, KM queued', point_lat = 26.87 AND point_source = 'gps' AND road_km_status = 'queued'
        AND workshop_id = (SELECT id FROM public.driver_workshops WHERE name = 'Sitapura'))
  FROM public.driver_trips WHERE id = t.id(1);
SELECT public.driver_trip_claim(t.id(2));
SELECT t.run(2, NULL, NULL, (SELECT id::text FROM public.driver_workshops WHERE name = 'Ajmer Road'));
SELECT t.ok('no GPS: uses "reached"; chosen workshop kept', point_lat = 26.86 AND point_source = 'reached' AND branch = 'Ajmer Road'
        AND workshop_id = (SELECT id FROM public.driver_workshops WHERE name = 'Ajmer Road'))
  FROM public.driver_trips WHERE id = t.id(2);
SELECT public.driver_trip_claim(t.id(3));
SELECT t.run(3, 26.80, 75.83, 'junk');
SELECT t.ok('bad workshop id never blocks the step', status = 'in_transit') FROM public.driver_trips WHERE id = t.id(3);
SELECT t.fails('driver cannot read the Google key', 'SELECT public.driver_maps_key()', 'permission denied%');
SELECT t.fails('driver cannot write payments', 'INSERT INTO public.driver_pay_rates (rate_per_km) VALUES (99)', 'permission denied%');

-- Google answers --------------------------------------------------------------------------------------------
RESET ROLE;
CREATE TABLE t.c AS SELECT * FROM public.driver_route_claim(10);
SELECT t.ok('three trips claimed, customer -> workshop', count(*) = 3 AND bool_and(to_lat IN (26.777567, 26.901549))) FROM t.c;
SELECT t.ok('claimed trips are not claimed twice', count(*) = 0) FROM public.driver_route_claim(10);
SELECT public.driver_route_finish(trip_id, attempt, 'done', CASE WHEN trip_id = t.id(1) THEN 12340 WHEN trip_id = t.id(2) THEN 8000 ELSE 4500 END) FROM t.c;
SELECT t.ok('metres become KM', road_km = 12.34 AND road_km_status = 'done') FROM public.driver_trips WHERE id = t.id(1);
SELECT public.driver_route_finish(t.id(1), 1, 'done', 99000);
SELECT t.ok('late second answer ignored', road_km = 12.34) FROM public.driver_trips WHERE id = t.id(1);
GRANT ALL ON ALL TABLES IN SCHEMA t TO authenticated;
SET LOCAL ROLE authenticated;

-- Rate and sending ---------------------------------------------------------------------------------------------
SELECT t.be(4);
SELECT t.fails('coordinator cannot set the rate', 'SELECT public.driver_pay_rate_set(10)', 'Only an admin%');
SELECT t.fails('no rate, no payment', format('SELECT public.driver_payment_send(ARRAY[%s], 1)', t.id(1)), 'Set the rate%');
SELECT t.be(1);
SELECT public.driver_pay_rate_set(5);
SELECT public.driver_pay_rate_set(10);
SELECT t.be(4);
SELECT t.fails('running trip cannot be sent', format('SELECT public.driver_payment_send(ARRAY[%s], 123)', t.id(1)), 'Not finished%');
SELECT t.be(2);
SELECT public.driver_trip_transition(t.id(n), 'completed', 26.7776, 75.8392, NULL, '{"odometer": 1040, "handed_over_to_name": "R"}') FROM generate_series(1, 3) n;
SELECT t.ok('own money shown to the driver', (j ->> 'due')::numeric = 123 + 80 + 45 AND (j ->> 'km')::numeric = 24.84)
  FROM public.driver_my_pay(current_date - 1, current_date + 1) j;
SELECT t.be(4);
SELECT t.ok('tracker counts today, week and month', (d ->> 'pickups_today')::int = 3 AND (d ->> 'pickups_week')::int = 3
        AND (d ->> 'pickups_month')::int = 3 AND (d ->> 'due_amount')::numeric = 248 AND (j ->> 'rate_per_km')::numeric = 10)
  FROM public.driver_tracker() j, jsonb_array_elements(j -> 'drivers') d WHERE d ->> 'code' = 'T_DA';
SELECT t.ok('register shows the trips and the flags', jsonb_array_length(j -> 'trips') = 3
        AND (SELECT x -> 'flags' @> '["location_reached", "handover_far"]' FROM jsonb_array_elements(j -> 'trips') x WHERE (x ->> 'trip_id')::bigint = t.id(2))
        AND (SELECT x -> 'flags' @> '["odometer_differs"]' AND NOT x -> 'flags' @> '["handover_far"]' FROM jsonb_array_elements(j -> 'trips') x WHERE (x ->> 'trip_id')::bigint = t.id(1)))
  FROM public.driver_trip_register() j;
SELECT t.ok('week and month summary', (public.driver_period_summary('week') -> 0 ->> 'pickups')::int = 3
        AND (public.driver_period_summary('month') -> 0 ->> 'amount')::numeric = 248);
SELECT t.fails('two workshops in one payment', format('SELECT public.driver_payment_send(ARRAY[%s, %s], 203)', t.id(1), t.id(2)), 'Send one workshop%');
SELECT t.fails('Ajmer Road has no Cash Book', format('SELECT public.driver_payment_send(ARRAY[%s], 80)', t.id(2)), 'No Cash Book%');
SELECT t.fails('stale total refused', format('SELECT public.driver_payment_send(ARRAY[%s, %s], 100)', t.id(1), t.id(3)), 'The amount changed%');
SELECT public.driver_payment_send(ARRAY[t.id(1), t.id(3), t.id(3)], 168);
SELECT t.ok('payment is KM x rate', amount = 168 AND trip_count = 2 AND status = 'sent') FROM public.driver_payments;
SELECT t.fails('a trip is never sent twice', format('SELECT public.driver_payment_send(ARRAY[%s], 123)', t.id(1)), 'Already in a payment%');
SELECT t.fails('KM is locked once sent', format('SELECT public.driver_trip_set_km(%s, 50, ''test'')', t.id(1)), '%already in a payment%');
SELECT t.be(1);
SELECT public.driver_pay_rate_set(20);
SELECT t.ok('a new rate does not touch a sent payment', amount = 168) FROM public.driver_payments;

-- Approve and pay ------------------------------------------------------------------------------------------------
CREATE FUNCTION t.pid() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(id) FROM public.driver_payments';
SELECT t.be(5);
SELECT t.ok('cashier sees the request with its trips', jsonb_array_length(public.driver_payments_list('Sitapura') -> 0 -> 'trips') = 2);
SELECT t.fails('cashier cannot approve', format('SELECT public.driver_payment_decide(%s, true)', t.pid()), 'Only an admin%');
SELECT t.fails('not paid before approval', format('SELECT public.driver_payment_pay(%s)', t.pid()), 'Only an approved%');
SELECT t.be(1);
SELECT public.driver_payment_decide(t.pid(), true);
SELECT t.be(4);
SELECT t.fails('coordinator cannot pay', format('SELECT public.driver_payment_pay(%s)', t.pid()), '%cannot post%');
SELECT t.be(5);
SELECT public.driver_payment_pay(t.pid());
SELECT t.fails('not paid twice', format('SELECT public.driver_payment_pay(%s)', t.pid()), 'Only an approved%');
SELECT t.ok('voucher in the Cash Book', e.cash_out = 168 AND e.account_name = 'Conveyance Expenses' AND e.party_name = 'DRIVER A'
        AND e.voucher_no IS NOT NULL AND e.narration LIKE '%RJ14AB0001%')
  FROM public.driver_payments p JOIN public.cash_book_entries e ON e.id = p.cash_book_entry_id WHERE p.id = t.pid();
SELECT t.be(1);
SELECT public.cash_book_reverse_entry((SELECT cash_book_entry_id FROM public.driver_payments WHERE id = t.pid()), 'wrong driver');
SELECT t.ok('reversed voucher frees the trips', p.status = 'reversed' AND NOT EXISTS (SELECT 1 FROM public.driver_payment_trips WHERE is_live))
  FROM public.driver_payments p WHERE p.id = t.pid();
SELECT t.be(4);
SELECT public.driver_payment_send(ARRAY[t.id(1), t.id(3)], 337);
SELECT t.be(1);
SELECT t.fails('reject needs a reason', format('SELECT public.driver_payment_decide(%s, false)', t.pid()), 'Write the reason%');
SELECT public.driver_payment_decide(t.pid(), false, 'KM too high');
SELECT t.be(4);
SELECT public.driver_trip_set_km(t.id(1), 10, 'checked on the map');
SELECT public.driver_payment_send(ARRAY[t.id(1)], 200);
SELECT t.ok('typed KM is used and marked', amount = 200 AND km_source = 'manual') FROM public.driver_payment_trips WHERE is_live;

-- Settings ---------------------------------------------------------------------------------------------------------
SELECT t.fails('coordinator cannot move a pin', 'SELECT public.driver_workshop_save(1, ''a'', ''b'', 1, 1)', 'Only an admin%');
SELECT t.be(1);
SELECT public.driver_workshop_save(id, name, branch, 26.9, 75.7) FROM public.driver_workshops WHERE name = 'Sitapura';
RESET ROLE;
SELECT t.ok('moved pin asks for unpaid KM again, leaves sent trips', (SELECT road_km_status FROM public.driver_trips WHERE id = t.id(3)) = 'queued'
        AND (SELECT road_km FROM public.driver_trips WHERE id = t.id(1)) = 10);
SET LOCAL ROLE authenticated;
SELECT t.be(3);
SELECT t.ok('driver B sees no payment of driver A', count(*) = 0) FROM public.driver_payments;
SELECT t.be(2);
SELECT t.ok('driver A sees his payments', count(*) = 3) FROM public.driver_payments;
RESET ROLE;
ROLLBACK;
