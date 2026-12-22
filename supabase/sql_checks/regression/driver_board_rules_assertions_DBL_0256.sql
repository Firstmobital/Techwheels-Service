-- DBL-0256 scenario test. LOCAL DATABASE ONLY (writes synthetic rows, then rolls everything back).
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

-- Limit of 2 -----------------------------------------------------------------------------------
SELECT public.driver_trip_assign(t.id(1), 'T_DA'), public.driver_trip_assign(t.id(2), 'T_DA');
SELECT t.fails('third trip for one driver', format('SELECT public.driver_trip_assign(%s, ''T_DA'')', t.id(3)), 'DRIVER A already has 2 open trips%');
SELECT t.ok('refused trip stays unassigned', (t.trip(t.id(3))).status = 'pending');
SELECT t.fails('booking form cannot pass the limit', 'UPDATE public.service_bookings SET driver_name = ''DRIVER A'' WHERE id = 990003', '%already has 2%');
SELECT t.be(2);
SELECT t.fails('driver app cannot pass the limit', format('SELECT public.driver_trip_claim(%s)', t.id(3)), '%already has 2%');
SELECT t.be(1);
SELECT t.ok('another driver can take it', (public.driver_trip_assign(t.id(3), 'T_DB')).driver_name = 'DRIVER B');
SELECT t.ok('same driver again (new time) is fine', (public.driver_trip_assign(t.id(1), 'T_DA', now() + interval '1 hour')).status = 'assigned');
SELECT public.driver_trip_assign(t.id(2), NULL);
SELECT t.ok('removed trip is unassigned', (t.trip(t.id(2))).status = 'pending' AND (t.trip(t.id(2))).driver_name IS NULL);
SELECT t.ok('and frees a place', (public.driver_trip_assign(t.id(3), 'T_DA')).status = 'assigned');

-- Remove until pickup done ----------------------------------------------------------------------
SELECT t.step(t.id(1), 'accepted'), t.step(t.id(1), 'en_route'), t.step(t.id(1), 'reached'), t.step(t.id(1), 'inspected');
SELECT t.ok('booking is out for pickup', status = 'Out for Pickup') FROM public.service_bookings WHERE id = 990001;
SELECT t.fails('no reset for the same driver', format('SELECT public.driver_trip_assign(%s, ''T_DA'')', t.id(1)), '%already started%');
SELECT public.driver_trip_assign(t.id(1), NULL);
SELECT t.ok('started trip can be removed', x.status = 'pending' AND x.started_at IS NULL AND x.inspected_at IS NULL) FROM t.trip(t.id(1)) x;
SELECT t.ok('booking is back to confirmed', status = 'Confirmed' AND driver_name IS NULL) FROM public.service_bookings WHERE id = 990001;
SELECT public.driver_trip_assign(t.id(1), 'T_DA');
SELECT t.step(t.id(1), 'accepted'), t.step(t.id(1), 'en_route'), t.step(t.id(1), 'reached'), t.step(t.id(1), 'inspected'), t.step(t.id(1), 'in_transit');
SELECT t.fails('no removal after pickup', format('SELECT public.driver_trip_assign(%s, NULL)', t.id(1)), 'Pickup is done%');
SELECT t.fails('no change after pickup', format('SELECT public.driver_trip_assign(%s, ''T_DB'')', t.id(1)), 'Pickup is done%');
SELECT t.step(t.id(1), 'completed');
SELECT t.fails('no removal after handover', format('SELECT public.driver_trip_assign(%s, NULL)', t.id(1)), 'Trip already completed%');
SELECT t.ok('handover frees a place', (public.driver_trip_assign(t.id(2), 'T_DA')).status = 'assigned');

-- Floor completed ---------------------------------------------------------------------------------
INSERT INTO public.service_reception_entries (id, dealer_code, reg_number, jc_number, source, branch, sa_name, owner_name, owner_phone, created_by) OVERRIDING SYSTEM VALUE VALUES
  (990001, '3000840', 'RJ14AB0001', 'JC-MBTPLT-JP1-9999-000001', 'Driver Pickup', 'Sitapura', 'SA', 'OWNER', '9000000099', 'x'),
  (990004, '3000840', 'RJ14AB0004', 'JC-MBTPLT-JP1-9999-000004', 'Self', 'Sitapura', 'SA', 'OWNER', '9000000099', 'x'),
  (990007, '3000840', 'RJ14AB0007', 'JC-MBTPLT-JP1-9999-000007', 'Self', 'Sitapura', 'SA', 'OWNER', '9000000099', 'x'),
  (990008, '3000840', 'RJ14AB0008', 'JC-MBTPLT-JP1-9999-000008', 'Self', 'Sitapura', 'SA', 'OWNER', '9000000099', 'x'),
  (990006, '3000840', 'RJ14AB0006', NULL, 'Driver Pickup', 'Sitapura', 'SA', 'OWNER', '9000000099', 'x');
SELECT t.ok('drop waits for the car', (t.trip(t.id(1, 'drop'))).ready_for_drop_at IS NULL AND (t.trip(t.id(1, 'drop'))).reception_entry_id = 990001);
INSERT INTO public.technician_assignments (job_card_number, technician_code, technician_name, work_status) VALUES
  ('JC-MBTPLT-JP1-9999-000001', 'T1', 'TECH', 'work_inprocess'), ('JC-MBTPLT-JP1-9999-000004', 'T1', 'TECH', 'work_inprocess'), ('JC-MBTPLT-JP1-9999-000007', 'T1', 'TECH', 'work_inprocess'), ('JC-MBTPLT-JP1-9999-000008', 'T1', 'TECH', 'work_inprocess'), ('RECEPTION-990006', 'T1', 'TECH', 'work_inprocess');
SELECT t.ok('work in process releases nothing', (t.trip(t.id(1, 'drop'))).ready_for_drop_at IS NULL);
UPDATE public.technician_assignments SET work_status = 'completed' WHERE job_card_number IN ('JC-MBTPLT-JP1-9999-000001', 'JC-MBTPLT-JP1-9999-000004', 'JC-MBTPLT-JP1-9999-000007', 'RECEPTION-990006');
SELECT t.ok('floor completed releases the drop', x.status = 'pending' AND x.ready_for_drop_by = 'Floor' AND x.ready_for_drop_at IS NOT NULL) FROM t.trip(t.id(1, 'drop')) x;
SELECT t.ok('car without a job card number too', count(*) = 1) FROM public.driver_trips WHERE reception_entry_id = 990006 AND trip_type = 'drop' AND ready_for_drop_at IS NOT NULL;
SELECT t.ok('customer brought it, booking asked for a drop: released', x.ready_for_drop_at IS NOT NULL AND x.reception_entry_id = 990004) FROM t.trip(t.id(4, 'drop')) x;
SELECT t.ok('customer brought it, no drop asked: no drop trip', count(*) = 0) FROM public.driver_trips WHERE reg_number = 'RJ14AB0007';
UPDATE public.technician_assignments SET work_status = 'work_inprocess' WHERE job_card_number = 'JC-MBTPLT-JP1-9999-000001';
SELECT t.ok('reopened work takes it back', (t.trip(t.id(1, 'drop'))).ready_for_drop_at IS NULL);
-- Driver A holds trips 2 and 3 now, and was chosen for this drop earlier.
SELECT public.driver_trip_assign(t.id(1, 'drop'), 'T_DA');
SELECT t.ok('a waiting drop does not count', (t.trip(t.id(1, 'drop'))).status = 'pending' AND (t.trip(t.id(1, 'drop'))).driver_name = 'DRIVER A');
UPDATE public.technician_assignments SET work_status = 'completed' WHERE job_card_number = 'JC-MBTPLT-JP1-9999-000001';
SELECT t.ok('busy driver: the ready car needs another', x.status = 'pending' AND x.driver_name IS NULL AND x.ready_for_drop_at IS NOT NULL) FROM t.trip(t.id(1, 'drop')) x;
SELECT t.ok('ready drop goes to driver B', (public.driver_trip_assign(t.id(1, 'drop'), 'T_DB')).status = 'assigned');
SELECT t.step(t.id(1, 'drop'), 'accepted'), t.step(t.id(1, 'drop'), 'inspected'), t.step(t.id(1, 'drop'), 'in_transit');
SELECT t.fails('drop on the road is fixed', format('SELECT public.driver_trip_assign(%s, NULL)', t.id(1, 'drop')), 'The car has left%');

-- Booking with a pickup only: the driver brought the car, so it goes back with a driver.
UPDATE public.service_bookings SET drop_required = false WHERE id = 990005;
UPDATE public.driver_trips SET booking_id = NULL WHERE booking_id = 990005 AND trip_type = 'drop';
INSERT INTO public.service_reception_entries (id, dealer_code, reg_number, jc_number, source, branch, sa_name, owner_name, owner_phone, created_by) OVERRIDING SYSTEM VALUE
VALUES (990005, '3000840', 'RJ14AB0005', 'JC-MBTPLT-JP1-9999-000005', 'Driver Pickup', 'Sitapura', 'SA', 'OWNER', '9000000099', 'x');
SELECT t.ok('pickup only: no open drop yet', count(*) = 0) FROM public.driver_trips WHERE reception_entry_id = 990005 AND trip_type = 'drop' AND status <> 'cancelled';
INSERT INTO public.technician_assignments (job_card_number, technician_code, technician_name, work_status) VALUES ('JC-MBTPLT-JP1-9999-000005', 'T1', 'TECH', 'completed');
SELECT t.ok('pickup only: drop made when completed', count(*) = 1 AND bool_and(ready_for_drop_at IS NOT NULL AND booking_id = 990005))
  FROM public.driver_trips WHERE reception_entry_id = 990005 AND trip_type = 'drop' AND status <> 'cancelled';
UPDATE public.driver_trips SET status = 'cancelled' WHERE reception_entry_id = 990005 AND trip_type = 'drop';
UPDATE public.technician_assignments SET work_status = 'work_inprocess' WHERE job_card_number = 'JC-MBTPLT-JP1-9999-000005';
UPDATE public.technician_assignments SET work_status = 'completed' WHERE job_card_number = 'JC-MBTPLT-JP1-9999-000005';
SELECT t.ok('a cancelled drop does not come back', count(*) = 0) FROM public.driver_trips WHERE reception_entry_id = 990005 AND trip_type = 'drop' AND status <> 'cancelled';

-- Added by hand -------------------------------------------------------------------------------------
SELECT t.ok('lookup fills the customer', l ->> 'customer_name' = 'OWNER' AND (l ->> 'in_workshop')::boolean) FROM public.driver_trip_vehicle_lookup('rj14 ab 0008') l;
SELECT t.fails('needs an address', $q$SELECT public.driver_trip_create('drop', 'RJ14AB0008', 'C', '9876543210', ' ')$q$, 'Address is required');
SELECT t.fails('needs a phone', $q$SELECT public.driver_trip_create('drop', 'RJ14AB0008', 'C', '98765', 'Addr')$q$, '%10-digit%');
SELECT t.ok('drop only, car not ready: waits', x.status = 'pending' AND x.ready_for_drop_at IS NULL AND x.reception_entry_id = 990008 AND x.is_manual)
  FROM public.driver_trip_create('drop', 'rj14ab0008', 'C', '+91 98765 43210', 'Addr', p_car_ready => false) x;
SELECT t.fails('no second open drop', $q$SELECT public.driver_trip_create('drop', 'RJ14AB0008', 'C', '9876543210', 'Addr')$q$, 'There is already an open drop%');
UPDATE public.technician_assignments SET work_status = 'completed' WHERE job_card_number = 'JC-MBTPLT-JP1-9999-000008';
SELECT t.ok('and the floor releases it', ready_for_drop_at IS NOT NULL) FROM public.driver_trips WHERE reception_entry_id = 990008;
SELECT t.ok('drop only, ready: open for drivers', public.driver_trip_is_open(x)) FROM public.driver_trip_create('drop', 'RJ14AB0009', 'C', '9876543210', 'Addr') x;
SELECT t.ok('pickup by hand: open for drivers', public.driver_trip_is_open(x)) FROM public.driver_trip_create('pickup', 'RJ14AB0010', 'C', '9876543210', 'Addr') x;
SELECT t.fails('driver at the limit', $q$SELECT public.driver_trip_create('pickup', 'RJ14AB0011', 'C', '9876543210', 'Addr', p_employee_code => 'T_DA')$q$, '%already has 2%');
SELECT t.ok('and nothing half saved', count(*) = 0) FROM public.driver_trips WHERE reg_number = 'RJ14AB0011';
SELECT t.ok('pickup with a driver', x.status = 'assigned' AND x.driver_name = 'DRIVER B') FROM public.driver_trip_create('pickup', 'RJ14AB0012', 'C', '9876543210', 'Addr', p_employee_code => 'T_DB') x;
SET LOCAL ROLE authenticated;
SELECT t.be(2);
SELECT t.fails('a driver cannot add trips', $q$SELECT public.driver_trip_create('pickup', 'RJ14AB0013', 'C', '9876543210', 'Addr')$q$, '%do not have access%');
SELECT t.fails('a driver cannot look up customers', $q$SELECT public.driver_trip_vehicle_lookup('RJ14AB0008')$q$, '%do not have access%');
ROLLBACK;
