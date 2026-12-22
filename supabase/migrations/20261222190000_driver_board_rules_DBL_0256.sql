-- DBL-0256: Driver board rules (DRIVER-001 Phase 10).
--   1. A driver holds at most 2 open trips at a time (board, booking form, driver app alike).
--   2. The coordinator can change or remove the driver until the pickup is done.
--   3. A car completed on the workshop floor releases its drop trip by itself. A car has a drop
--      trip only when a driver brought it in, the booking asked for a drop, or it was added by hand.
--   4. The coordinator can add a pickup or a drop by hand.
-- Replaces driver_trip_assign, trg_driver_trip_push and driver_trip_is_open (from their live bodies);
-- the rest is new.
-- Rollback: supabase/sql_checks/rollback/20261222190000_driver_board_rules_rollback_DBL_0256.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.driver_trip_can_reassign(p_trip_type text, p_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT p_status IN ('pending', 'assigned', 'accepted', 'inspected')
      OR (p_trip_type = 'pickup' AND p_status IN ('en_route', 'reached'))
$$;

CREATE OR REPLACE FUNCTION public.driver_max_open_trips()
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$ SELECT 2 $$;

-- 1. Limit per driver ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_driver_trip_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_open integer;
BEGIN
  -- Only when a driver is newly given this trip. Steps of a trip he already holds never stop here.
  IF NEW.driver_employee_code IS NULL OR NEW.status NOT IN ('assigned', 'accepted') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.driver_employee_code IS NOT DISTINCT FROM NEW.driver_employee_code
       AND OLD.status NOT IN ('pending', 'cancelled') THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('driver_trip_limit:' || NEW.driver_employee_code, 0));
  -- A pickup whose car Reception has already received no longer keeps the driver busy.
  SELECT count(*) INTO v_open
    FROM public.driver_trips t
   WHERE t.driver_employee_code = NEW.driver_employee_code
     AND t.id <> NEW.id
     AND t.status NOT IN ('pending', 'completed', 'cancelled')
     AND NOT (t.trip_type = 'pickup' AND t.reception_entry_id IS NOT NULL);
  IF v_open < public.driver_max_open_trips() THEN
    RETURN NEW;
  END IF;

  -- The car became ready while its chosen driver is busy: it waits for another driver.
  IF TG_OP = 'UPDATE' AND NEW.trip_type = 'drop' THEN
    IF OLD.ready_for_drop_at IS NULL AND NEW.ready_for_drop_at IS NOT NULL THEN
      NEW.driver_employee_code := NULL;
      NEW.driver_name := NULL;
      NEW.assigned_at := NULL;
      NEW.status := 'pending';
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION '% already has % open trips. Finish or remove one first.', NEW.driver_name, v_open
    USING ERRCODE = '22023';
END $$;

DROP TRIGGER IF EXISTS trg_driver_trips_limit ON public.driver_trips;
CREATE TRIGGER trg_driver_trips_limit
  BEFORE INSERT OR UPDATE OF driver_employee_code, status ON public.driver_trips
  FOR EACH ROW EXECUTE FUNCTION public.trg_driver_trip_limit();

-- 2. Change or remove the driver until pickup is done -------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_trip_assign(p_trip_id bigint, p_employee_code text, p_scheduled_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS driver_trips
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_trip public.driver_trips;
  v_name text;
  v_from text;
BEGIN
  IF NOT public.is_driver_coordinator() THEN
    RAISE EXCEPTION 'Not allowed to assign drivers' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_trip FROM public.driver_trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trip % not found', p_trip_id USING ERRCODE = 'P0002';
  END IF;
  IF v_trip.dealer_code IS NOT NULL AND NOT public.is_admin()
     AND NOT public.dealer_code_in_scope(v_trip.dealer_code) THEN
    RAISE EXCEPTION 'Trip outside your dealer scope' USING ERRCODE = '42501';
  END IF;
  -- The driver can be changed until he has the car (pickup done) or leaves with it (drop).
  IF NOT public.driver_trip_can_reassign(v_trip.trip_type, v_trip.status) THEN
    RAISE EXCEPTION '%', CASE
      WHEN v_trip.status IN ('completed', 'cancelled') THEN format('Trip already %s — the driver cannot be changed', v_trip.status)
      WHEN v_trip.trip_type = 'pickup' THEN 'Pickup is done — the driver cannot be changed or removed'
      ELSE 'The car has left for the customer — the driver cannot be changed or removed' END
      USING ERRCODE = '22023';
  END IF;
  IF v_trip.status NOT IN ('pending', 'assigned', 'accepted')
     AND p_employee_code IS NOT DISTINCT FROM v_trip.driver_employee_code THEN
    RAISE EXCEPTION 'This driver has already started the trip' USING ERRCODE = '22023';
  END IF;

  IF p_employee_code IS NOT NULL THEN
    SELECT e.employee_name INTO v_name
      FROM public.employee_master e
     WHERE e.employee_code = p_employee_code
       AND e.is_active = true
       AND public.employee_has_business_role(e.role, 'DRIVER')
     LIMIT 1;
    IF v_name IS NULL THEN
      RAISE EXCEPTION 'Employee % is not an active DRIVER', p_employee_code USING ERRCODE = '22023';
    END IF;
    v_name := btrim(v_name);
  END IF;

  v_from := v_trip.status;
  UPDATE public.driver_trips
     SET driver_employee_code = p_employee_code,
         driver_name = v_name,
         assigned_at = CASE WHEN p_employee_code IS NOT NULL THEN now() END,
         accepted_at = NULL,
         started_at = NULL,
         reached_at = NULL,
         inspected_at = NULL,
         scheduled_at = coalesce(p_scheduled_at, scheduled_at),
         dealer_code = coalesce(dealer_code,
                                CASE WHEN p_employee_code IS NOT NULL
                                     THEN public.driver_employee_dealer_code(p_employee_code) END),
         status = CASE
           WHEN p_employee_code IS NULL THEN 'pending'
           WHEN trip_type = 'drop' AND ready_for_drop_at IS NULL THEN 'pending'
           ELSE 'assigned' END
   WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  PERFORM public.driver_trip_log_event(v_trip,
    CASE WHEN p_employee_code IS NULL THEN 'driver_unassigned' ELSE 'driver_assigned' END,
    v_from, v_trip.status, NULL, NULL, NULL,
    jsonb_build_object('driver_employee_code', p_employee_code, 'driver_name', v_name,
                       'scheduled_at', v_trip.scheduled_at));

  IF v_trip.trip_type = 'pickup' AND v_trip.booking_id IS NOT NULL THEN
    PERFORM set_config('app.driver_trip_sync', 'on', true);
    UPDATE public.service_bookings
       SET driver_name = v_name,
           status = CASE
             WHEN v_name IS NOT NULL AND status IN ('New', 'Confirmed', 'Out for Pickup') THEN 'Driver Assigned'
             WHEN v_name IS NULL AND status IN ('Driver Assigned', 'Out for Pickup') THEN 'Confirmed'
             ELSE status END
     WHERE id = v_trip.booking_id;
    PERFORM set_config('app.driver_trip_sync', 'off', true);
  END IF;

  RETURN v_trip;
END;
$function$;

-- A driver whose started trip is taken away is told too.
CREATE OR REPLACE FUNCTION public.trg_driver_trip_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_leg  text := CASE NEW.trip_type WHEN 'pickup' THEN 'Pickup' ELSE 'Drop' END;
  v_body text;
BEGIN
  v_body := concat_ws(' · ',
    nullif(btrim(coalesce(NEW.customer_name, '')), ''),
    to_char(NEW.scheduled_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM'),
    nullif(btrim(regexp_replace(coalesce(NEW.address, ''), '\[GPS:[^\]]+\]|https?://\S+', '', 'gi')), ''));

  -- Taken away from a driver (not when the driver declined it).
  IF TG_OP = 'UPDATE' AND OLD.driver_employee_code IS NOT NULL
     AND NEW.driver_employee_code IS DISTINCT FROM OLD.driver_employee_code
     AND OLD.status <> 'pending' AND public.driver_trip_can_reassign(OLD.trip_type, OLD.status)
     AND NOT coalesce(public.user_has_employee_code(OLD.driver_employee_code), false) THEN
    PERFORM public.enqueue_driver_push(OLD.driver_employee_code, NEW, 'removed',
      format('%s removed: %s', v_leg, NEW.reg_number), 'This trip is no longer assigned to you.');
  END IF;

  IF NEW.driver_employee_code IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'assigned'
     AND (TG_OP = 'INSERT' OR OLD.status <> 'assigned'
          OR NEW.driver_employee_code IS DISTINCT FROM OLD.driver_employee_code) THEN
    PERFORM public.enqueue_driver_push(NEW.driver_employee_code, NEW, 'assigned',
      format('New %s: %s', lower(v_leg), NEW.reg_number), v_body);
  ELSIF TG_OP = 'UPDATE' AND NEW.status = 'cancelled' AND OLD.status NOT IN ('pending', 'cancelled') THEN
    PERFORM public.enqueue_driver_push(NEW.driver_employee_code, NEW, 'cancelled',
      format('%s cancelled: %s', v_leg, NEW.reg_number), coalesce(NEW.cancel_reason, 'Trip cancelled'));
  ELSIF TG_OP = 'UPDATE' AND NEW.status IN ('assigned', 'accepted')
        AND (NEW.scheduled_at, NEW.address, NEW.customer_phone)
            IS DISTINCT FROM (OLD.scheduled_at, OLD.address, OLD.customer_phone) THEN
    PERFORM public.enqueue_driver_push(NEW.driver_employee_code, NEW, 'changed',
      format('%s details changed: %s', v_leg, NEW.reg_number), v_body);
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- A notification problem must never block a booking or a trip step.
  RAISE WARNING 'driver trip push failed for trip %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$function$;

-- 3. Floor completed -> the drop trip needs a driver --------------------------------------------
-- A car nobody asked to have dropped has no drop trip, so nothing happens for it.
CREATE OR REPLACE FUNCTION public.driver_floor_ready_for_drop(p_job_card text, p_ready boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_jc    text := upper(btrim(coalesce(p_job_card, '')));
  v_entry public.service_reception_entries;
  v_trip  public.driver_trips;
  v_from  text;
BEGIN
  IF v_jc = '' THEN RETURN; END IF;
  SELECT * INTO v_entry FROM public.service_reception_entries
   WHERE upper(btrim(jc_number)) = v_jc AND nullif(btrim(jc_number), '') IS NOT NULL;
  -- The floor uses RECEPTION-<entry id> until the job card number is known.
  IF NOT FOUND AND v_jc ~ '^RECEPTION-[0-9]{1,15}$' THEN
    SELECT * INTO v_entry FROM public.service_reception_entries
     WHERE id = substring(v_jc FROM '[0-9]+$')::bigint;
  END IF;
  IF v_entry.id IS NULL THEN RETURN; END IF;

  -- The customer brought the car but asked for a drop (booking or added by hand): tie the two together.
  IF p_ready AND NOT EXISTS (SELECT 1 FROM public.driver_trips
                              WHERE reception_entry_id = v_entry.id AND trip_type = 'drop' AND status <> 'cancelled') THEN
    UPDATE public.driver_trips SET reception_entry_id = v_entry.id
     WHERE id = (SELECT c.id FROM public.driver_trips c
                  WHERE c.trip_type = 'drop' AND c.reception_entry_id IS NULL
                    AND c.reg_key = public.normalize_registration_key(upper(v_entry.reg_number))
                    AND c.status IN ('pending', 'assigned', 'accepted')
                    AND c.created_at > v_entry.created_at - interval '15 days'
                  ORDER BY c.id DESC LIMIT 1);
  END IF;

  -- A driver brought the car in, so it also goes back with a driver, even when the booking only had
  -- a pickup. Not when a drop was cancelled before.
  IF p_ready THEN
    SELECT * INTO v_trip FROM public.driver_trips
     WHERE reception_entry_id = v_entry.id AND trip_type = 'pickup' AND status <> 'cancelled' LIMIT 1;
    IF FOUND AND NOT EXISTS (SELECT 1 FROM public.driver_trips d
                              WHERE d.trip_type = 'drop'
                                AND (d.reception_entry_id = v_entry.id OR d.booking_id = v_trip.booking_id)) THEN
      INSERT INTO public.driver_trips (
        dealer_code, trip_type, status, booking_id, reception_entry_id, reg_number, model,
        customer_name, customer_phone, address, gps_lat, gps_lng, branch, created_by)
      VALUES (
        v_trip.dealer_code, 'drop', 'pending', v_trip.booking_id, v_entry.id, v_trip.reg_number, v_trip.model,
        v_trip.customer_name, v_trip.customer_phone, v_trip.address, v_trip.gps_lat, v_trip.gps_lng, v_trip.branch, 'floor-sync')
      RETURNING * INTO v_trip;
      PERFORM public.driver_trip_log_event(v_trip, 'created', NULL, 'pending',
        NULL, NULL, NULL, jsonb_build_object('source', 'floor'));
    END IF;
  END IF;

  SELECT * INTO v_trip FROM public.driver_trips
   WHERE reception_entry_id = v_entry.id AND trip_type = 'drop'
     AND status IN ('pending', 'assigned', 'accepted')
   FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_from := v_trip.status;

  IF p_ready AND v_trip.ready_for_drop_at IS NULL THEN
    UPDATE public.driver_trips
       SET ready_for_drop_at = now(), ready_for_drop_by = 'Floor',
           status = CASE WHEN status = 'pending' AND driver_employee_code IS NOT NULL THEN 'assigned' ELSE status END
     WHERE id = v_trip.id
    RETURNING * INTO v_trip;
    PERFORM public.driver_trip_log_event(v_trip, 'ready_for_drop', v_from, v_trip.status,
      NULL, NULL, NULL, jsonb_build_object('source', 'floor'));
  ELSIF NOT p_ready AND v_trip.ready_for_drop_by = 'Floor' THEN
    -- Work reopened on the floor: the car is not ready any more.
    UPDATE public.driver_trips
       SET ready_for_drop_at = NULL, ready_for_drop_by = NULL, status = 'pending', accepted_at = NULL
     WHERE id = v_trip.id
    RETURNING * INTO v_trip;
    PERFORM public.driver_trip_log_event(v_trip, 'note', v_from, v_trip.status,
      NULL, NULL, NULL, jsonb_build_object('source', 'floor', 'note', 'Work reopened on the floor'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.trg_floor_ready_for_drop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_now boolean := lower(btrim(coalesce(NEW.work_status, ''))) = 'completed';
  v_was boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_was := lower(btrim(coalesce(OLD.work_status, ''))) = 'completed';
  END IF;
  IF v_now IS DISTINCT FROM v_was THEN
    PERFORM public.driver_floor_ready_for_drop(NEW.job_card_number, v_now);
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- A drop trip problem must never stop the floor from saving.
  RAISE WARNING 'floor ready-for-drop failed for %: %', NEW.job_card_number, SQLERRM;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_technician_assignments_ready_for_drop ON public.technician_assignments;
CREATE TRIGGER trg_technician_assignments_ready_for_drop
  AFTER INSERT OR UPDATE OF work_status ON public.technician_assignments
  FOR EACH ROW EXECUTE FUNCTION public.trg_floor_ready_for_drop();

-- 4. Pickup or drop added by hand ---------------------------------------------------------------
ALTER TABLE public.driver_trips ADD COLUMN IF NOT EXISTS is_manual boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.driver_trips.is_manual IS 'Added by the coordinator in Driver Management, not from a booking or reception entry.';

-- Pickups without a booking are old reception rows, except those added by hand.
CREATE OR REPLACE FUNCTION public.driver_trip_is_open(t public.driver_trips)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT t.status = 'pending'
     AND t.driver_employee_code IS NULL
     AND CASE WHEN t.trip_type = 'pickup' THEN t.booking_id IS NOT NULL OR t.is_manual ELSE t.ready_for_drop_at IS NOT NULL END
     AND greatest(t.scheduled_at, t.ready_for_drop_at, t.created_at) >= now() - interval '3 days'
$$;

-- Customer details for a registration number, so the coordinator does not type them again.
CREATE OR REPLACE FUNCTION public.driver_trip_vehicle_lookup(p_reg_number text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_key text := public.normalize_registration_key(upper(btrim(coalesce(p_reg_number, ''))));
  e public.service_reception_entries;
  b public.service_bookings;
BEGIN
  IF NOT public.is_driver_coordinator() THEN
    RAISE EXCEPTION 'You do not have access to Driver Management' USING ERRCODE = '42501';
  END IF;
  IF length(coalesce(v_key, '')) < 6 THEN RETURN NULL; END IF;
  SELECT * INTO e FROM public.service_reception_entries x
   WHERE public.normalize_registration_key(upper(x.reg_number)) = v_key
     AND x.created_at > now() - interval '1 year'
     AND (x.dealer_code IS NULL OR public.is_admin() OR public.dealer_code_in_scope(x.dealer_code))
   ORDER BY x.created_at DESC LIMIT 1;
  SELECT * INTO b FROM public.service_bookings x
   WHERE public.normalize_registration_key(upper(x.reg_number)) = v_key
     AND x.created_at > now() - interval '1 year'
   ORDER BY x.created_at DESC LIMIT 1;
  IF e.id IS NULL AND b.id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'customer_name', coalesce(nullif(btrim(e.owner_name), ''), b.customer_name),
    'customer_phone', coalesce(nullif(btrim(e.owner_phone), ''), b.customer_phone),
    'model', coalesce(nullif(btrim(e.model), ''), b.model),
    'address', coalesce(nullif(btrim(b.pickup_address), ''), nullif(btrim(b.customer_address), '')),
    'branch', coalesce(e.branch_label, e.branch, b.branch),
    'in_workshop', e.id IS NOT NULL AND e.created_at > now() - interval '30 days' AND NOT coalesce(e.gate_pass_issued, false),
    'floor_completed', EXISTS (SELECT 1 FROM public.technician_assignments a
                                WHERE upper(btrim(a.job_card_number)) = upper(btrim(e.jc_number))
                                  AND lower(btrim(a.work_status)) = 'completed'));
END $$;

CREATE OR REPLACE FUNCTION public.driver_trip_create(
  p_trip_type text, p_reg_number text, p_customer_name text, p_customer_phone text, p_address text,
  p_model text DEFAULT NULL, p_branch text DEFAULT NULL, p_scheduled_at timestamptz DEFAULT NULL,
  p_employee_code text DEFAULT NULL, p_car_ready boolean DEFAULT true, p_remarks text DEFAULT NULL)
RETURNS public.driver_trips LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_reg   text := upper(btrim(coalesce(p_reg_number, '')));
  v_key   text := public.normalize_registration_key(v_reg);
  v_phone text := right(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), 10);
  v_code  text := nullif(btrim(coalesce(p_employee_code, '')), '');
  v_entry bigint;
  v_trip  public.driver_trips;
BEGIN
  IF NOT public.is_driver_coordinator() THEN
    RAISE EXCEPTION 'You do not have access to add trips' USING ERRCODE = '42501';
  END IF;
  IF p_trip_type IS NULL OR p_trip_type NOT IN ('pickup', 'drop') THEN
    RAISE EXCEPTION 'Choose pickup or drop' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(v_key, '')) < 6 THEN
    RAISE EXCEPTION 'Enter the full registration number' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_customer_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Customer name is required' USING ERRCODE = '22023';
  END IF;
  IF length(v_phone) <> 10 THEN
    RAISE EXCEPTION 'Enter a 10-digit phone number' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_address, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Address is required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('driver_trip_create:' || p_trip_type || v_key, 0));
  -- A pickup whose car is already at Reception is over, whatever its status says.
  IF EXISTS (SELECT 1 FROM public.driver_trips t
              WHERE t.reg_key = v_key AND t.trip_type = p_trip_type AND t.status NOT IN ('completed', 'cancelled')
                AND NOT (t.trip_type = 'pickup' AND t.reception_entry_id IS NOT NULL)
                AND t.created_at > now() - interval '15 days') THEN
    RAISE EXCEPTION 'There is already an open % trip for %', p_trip_type, v_reg USING ERRCODE = '22023';
  END IF;

  IF p_trip_type = 'drop' THEN
    SELECT e.id INTO v_entry FROM public.service_reception_entries e
     WHERE public.normalize_registration_key(upper(e.reg_number)) = v_key
       AND e.created_at > now() - interval '30 days'
       AND (e.dealer_code IS NULL OR public.is_admin() OR public.dealer_code_in_scope(e.dealer_code))
       AND NOT EXISTS (SELECT 1 FROM public.driver_trips t
                        WHERE t.reception_entry_id = e.id AND t.trip_type = 'drop' AND t.status <> 'cancelled')
     ORDER BY e.created_at DESC LIMIT 1;
  END IF;

  INSERT INTO public.driver_trips (
    dealer_code, trip_type, status, reception_entry_id, reg_number, model, customer_name, customer_phone,
    address, branch, scheduled_at, ready_for_drop_at, ready_for_drop_by, remarks, is_manual, created_by)
  VALUES (
    coalesce(public.my_dealer_code(), CASE WHEN v_code IS NOT NULL THEN public.driver_employee_dealer_code(v_code) END),
    p_trip_type, 'pending', v_entry, v_reg, nullif(btrim(coalesce(p_model, '')), ''), btrim(p_customer_name), v_phone,
    btrim(p_address), nullif(btrim(coalesce(p_branch, '')), ''), coalesce(p_scheduled_at, now()),
    CASE WHEN p_trip_type = 'drop' AND coalesce(p_car_ready, true) THEN now() END,
    CASE WHEN p_trip_type = 'drop' AND coalesce(p_car_ready, true) THEN coalesce(auth.jwt() ->> 'email', 'coordinator') END,
    nullif(btrim(coalesce(p_remarks, '')), ''), true, coalesce(auth.jwt() ->> 'email', 'coordinator'))
  RETURNING * INTO v_trip;
  PERFORM public.driver_trip_log_event(v_trip, 'created', NULL, 'pending', NULL, NULL, NULL,
    jsonb_build_object('source', 'manual'));

  IF v_code IS NOT NULL THEN
    v_trip := public.driver_trip_assign(v_trip.id, v_code);
  END IF;
  RETURN v_trip;
END $$;

REVOKE ALL ON FUNCTION public.driver_trip_vehicle_lookup(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.driver_trip_create(text, text, text, text, text, text, text, timestamptz, text, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_vehicle_lookup(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.driver_trip_create(text, text, text, text, text, text, text, timestamptz, text, boolean, text) TO authenticated;

-- Trigger bodies and the floor step are never called by a login.
REVOKE ALL ON FUNCTION public.trg_driver_trip_limit() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_floor_ready_for_drop() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.driver_floor_ready_for_drop(text, boolean) FROM PUBLIC, anon, authenticated;

-- Cars the floor completed in the last 3 days that are still here (no gate pass).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT a.job_card_number
      FROM public.technician_assignments a
      JOIN public.service_reception_entries e ON upper(btrim(e.jc_number)) = upper(btrim(a.job_card_number))
      JOIN public.driver_trips t ON t.reception_entry_id = e.id AND t.trip_type = 'drop'
     WHERE lower(btrim(a.work_status)) = 'completed' AND a.out_ts > now() - interval '3 days'
       AND NOT coalesce(e.gate_pass_issued, false)
       AND t.status = 'pending' AND t.ready_for_drop_at IS NULL
     ORDER BY a.out_ts
  LOOP
    PERFORM public.driver_floor_ready_for_drop(r.job_card_number, true);
  END LOOP;
END $$;

COMMIT;
