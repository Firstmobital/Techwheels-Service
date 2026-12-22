-- DBL-0258 scenario test. LOCAL DATABASE ONLY (writes synthetic rows, then rolls everything back).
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
INSERT INTO auth.users (id, email) SELECT ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test' FROM generate_series(1, 2) n;
INSERT INTO public.users (id, email, role, is_active)
SELECT ('00000000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@test', CASE WHEN n = 1 THEN 'admin' ELSE 'staff' END, true
  FROM generate_series(1, 2) n ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = true;
INSERT INTO public.employee_master (employee_code, employee_name, role, location, is_active) VALUES
  ('T_DA', 'DRIVER A', 'DRIVER', 'Sitapura', true), ('T_DB', 'DRIVER B', 'DRIVER', 'Sitapura', true);
INSERT INTO public.user_employee_links (user_id, employee_code, dealer_code, is_primary, is_active)
VALUES ('00000000-0000-0000-0000-000000000002', 'T_DA', '3000840', true, true);
INSERT INTO public.service_bookings (id, reg_number, customer_name, customer_phone, booking_date, appointment_date, booking_time,
                                     pickup_required, drop_required, pickup_address, branch, status)
SELECT 990000 + n, 'RJ14AB000' || n, 'CUST ' || n, '900000000' || n, current_date, current_date, '10:00', true, true,
       'Test address', 'Sitapura', 'Confirmed' FROM generate_series(1, 5) n;
CREATE FUNCTION t.id(p_n int, p_leg text DEFAULT 'pickup') RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS
  'SELECT id FROM public.driver_trips WHERE booking_id = 990000 + p_n AND trip_type = p_leg AND status <> ''cancelled''';
CREATE FUNCTION t.trip(p_id bigint) RETURNS public.driver_trips LANGUAGE sql STABLE SECURITY DEFINER AS
  'SELECT * FROM public.driver_trips WHERE id = p_id';
CREATE FUNCTION t.step(p_id bigint, p_to text) RETURNS void LANGUAGE sql AS $$
  SELECT public.driver_trip_transition(p_id, p_to, NULL, NULL, NULL, '{"override_reason": "test"}'::jsonb) $$;
SELECT t.be(1);


INSERT INTO public.device_push_tokens (user_id, device_token, audience, token_provider, token_platform, is_active)
VALUES ('00000000-0000-0000-0000-000000000002', 'ExponentPushToken[test0258]', 'staff', 'expo', 'android', true);
CREATE FUNCTION t.pick(p_n int, p_code text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  PERFORM public.driver_trip_assign(t.id(p_n), p_code);
  FOREACH s IN ARRAY ARRAY['accepted','en_route','reached','inspected','in_transit','completed'] LOOP PERFORM t.step(t.id(p_n), s); END LOOP;
  INSERT INTO public.service_reception_entries (id, dealer_code, reg_number, jc_number, source, branch, sa_name, owner_name, owner_phone, created_by)
    OVERRIDING SYSTEM VALUE VALUES (990000 + p_n, '3000840', 'RJ14AB000' || p_n, 'JC-MBTPLT-JP1-9999-00000' || p_n, 'Driver Pickup', 'Sitapura', 'SA', 'OWNER', '9000000099', 'x');
  INSERT INTO public.technician_assignments (job_card_number, technician_code, technician_name, work_status)
  VALUES ('JC-MBTPLT-JP1-9999-00000' || p_n, 'T1', 'TECH', 'work_inprocess');
END $$;
CREATE FUNCTION t.floor(p_n int, p_status text DEFAULT 'completed') RETURNS void LANGUAGE sql AS
  'UPDATE public.technician_assignments SET work_status = p_status WHERE job_card_number = ''JC-MBTPLT-JP1-9999-00000'' || p_n';
CREATE FUNCTION t.d(p_n int) RETURNS public.driver_trips LANGUAGE sql STABLE AS 'SELECT * FROM t.trip(t.id(p_n, ''drop''))';
SELECT t.pick(n, 'T_DA') FROM generate_series(1, 5) n;
SELECT t.ok('nothing given before the work is done', (t.d(1)).driver_name IS NULL AND (t.d(1)).status = 'pending');

UPDATE public.driver_trips SET address = NULL, gps_lat = NULL, gps_lng = NULL WHERE id = t.id(1, 'drop');
SELECT t.floor(1);
SELECT t.ok('floor completed: pickup driver has the drop', x.status = 'assigned' AND x.driver_name = 'DRIVER A' AND x.assigned_at IS NOT NULL AND x.ready_for_drop_at IS NOT NULL) FROM t.d(1) x;
SELECT t.ok('with the pickup address', (t.d(1)).address = 'Test address');
SELECT t.ok('phone is told once', count(*) = 1 AND min(title) = 'Car ready for drop: RJ14AB0001') FROM public.customer_push_outbox WHERE data ->> 'trip_id' = t.id(1, 'drop')::text;
SELECT t.ok('history says why', count(*) = 1) FROM public.driver_trip_events WHERE trip_id = t.id(1, 'drop') AND event_type = 'driver_assigned' AND metadata ->> 'source' = 'pickup_driver';
SET LOCAL ROLE authenticated;
SELECT t.be(2);
SELECT t.ok('driver sees it in his own list', count(*) = 1) FROM public.driver_trips WHERE reg_number = 'RJ14AB0001' AND trip_type = 'drop' AND status = 'assigned';
RESET ROLE;
SELECT t.be(1);

SELECT t.floor(1, 'work_inprocess');
SELECT t.ok('reopened work takes it back', (t.d(1)).status = 'pending' AND (t.d(1)).ready_for_drop_at IS NULL);
SELECT t.floor(1);
SELECT t.ok('and completed again gives it back', (t.d(1)).status = 'assigned' AND (t.d(1)).driver_name = 'DRIVER A');

SELECT public.driver_mark_ready_for_drop(990002, NULL);
SELECT t.ok('"Ready for drop" button does the same', (t.d(2)).status = 'assigned' AND (t.d(2)).driver_name = 'DRIVER A');

SELECT t.floor(3), t.floor(4);
SELECT t.ok('full driver: car waits in Unassigned', (t.d(3)).status = 'pending' AND (t.d(3)).driver_name IS NULL AND (t.d(3)).ready_for_drop_at IS NOT NULL);
SELECT public.driver_trip_assign(t.id(2, 'drop'), NULL);
SELECT t.ok('free place: the longest waiting car comes to him', (t.d(3)).driver_name = 'DRIVER A' AND (t.d(3)).status = 'assigned');
SELECT t.ok('limit still 2', (t.d(4)).status = 'pending' AND (t.d(4)).driver_name IS NULL);
SELECT t.step(t.id(1, 'drop'), 'accepted'), t.step(t.id(1, 'drop'), 'inspected'), t.step(t.id(1, 'drop'), 'in_transit'), t.step(t.id(1, 'drop'), 'reached'), t.step(t.id(1, 'drop'), 'completed');
SELECT t.ok('delivered: next car comes', (t.d(4)).driver_name = 'DRIVER A');
SELECT t.ok('the car taken from him stays unassigned', (t.d(2)).status = 'pending' AND (t.d(2)).driver_name IS NULL);
SELECT public.driver_trip_assign(t.id(3, 'drop'), 'T_DB');
SELECT t.ok('coordinator can still move it', (t.d(3)).driver_name = 'DRIVER B' AND (t.d(2)).driver_name IS NULL);

SELECT public.driver_trip_assign(t.id(5, 'drop'), 'T_DB');
SELECT t.floor(5);
SELECT t.ok('a driver chosen earlier keeps it', (t.d(5)).driver_name = 'DRIVER B' AND (t.d(5)).status = 'assigned');
SELECT t.floor(5, 'work_inprocess');
SELECT public.driver_trip_assign(t.id(5, 'drop'), NULL);
UPDATE public.employee_master SET is_active = false WHERE employee_code = 'T_DA';
SELECT t.floor(5);
SELECT t.ok('driver who left: car waits in Unassigned', (t.d(5)).status = 'pending' AND (t.d(5)).ready_for_drop_at IS NOT NULL AND (t.d(5)).driver_name IS NULL);
SELECT t.ok('drop only: nobody is chosen', x.status = 'pending' AND x.driver_name IS NULL) FROM public.driver_trip_create('drop', 'RJ14AB0009', 'C', '9876543210', 'Addr') x;
ROLLBACK;
