-- DBL-0254: vehicle handed over at the workshop -> "pickup car, inward due" at Reception.
--   1. The driver says who took the vehicle (handed_over_to_*).
--   2. Reception sees picked-up vehicles that have no reception entry yet.
--   3. Saving that entry links it to the exact driver trip, once.
-- driver_trip_transition and sync_driver_trips_from_reception are the live bodies
-- (DBL-0197, DBL-0252) plus the marked additions.
BEGIN;

ALTER TABLE public.driver_trips
  ADD COLUMN IF NOT EXISTS handed_over_to_code text,
  ADD COLUMN IF NOT EXISTS handed_over_to_name text;
COMMENT ON COLUMN public.driver_trips.handed_over_to_name IS
  'Pickup legs: who took the vehicle at the workshop, as told by the driver.';

CREATE OR REPLACE FUNCTION public.driver_trip_transition(
  p_trip_id bigint,
  p_to_status text,
  p_gps_lat numeric DEFAULT NULL,
  p_gps_lng numeric DEFAULT NULL,
  p_gps_accuracy numeric DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS public.driver_trips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_trip        public.driver_trips;
  v_from        text;
  v_is_driver   boolean;
  v_is_coord    boolean := public.is_driver_coordinator();
  v_meta        jsonb := coalesce(p_metadata, '{}'::jsonb);
  v_override    boolean;
  v_odometer    integer := nullif(v_meta ->> 'odometer', '')::integer;
  v_fuel        smallint := nullif(v_meta ->> 'fuel_level', '')::smallint;
  v_signed_name text := nullif(btrim(coalesce(v_meta ->> 'customer_signed_name', '')), '');
  v_missing     text[];
  v_to_code     text := nullif(upper(btrim(coalesce(v_meta ->> 'handed_over_to_code', ''))), '');
  v_to_name     text := left(nullif(btrim(coalesce(v_meta ->> 'handed_over_to_name', '')), ''), 120);
BEGIN
  SELECT * INTO v_trip FROM public.driver_trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trip % not found', p_trip_id USING ERRCODE = 'P0002';
  END IF;

  v_is_driver := v_trip.driver_employee_code IS NOT NULL
                 AND public.user_has_employee_code(v_trip.driver_employee_code);
  IF NOT v_is_driver AND NOT v_is_coord THEN
    RAISE EXCEPTION 'Only the assigned driver can update this trip' USING ERRCODE = '42501';
  END IF;
  IF v_is_coord AND NOT v_is_driver AND v_trip.dealer_code IS NOT NULL
     AND NOT public.is_admin() AND NOT public.dealer_code_in_scope(v_trip.dealer_code) THEN
    RAISE EXCEPTION 'Trip outside your dealer scope' USING ERRCODE = '42501';
  END IF;

  IF NOT (p_to_status = ANY (public.driver_trip_next_statuses(v_trip.trip_type, v_trip.status))) THEN
    RAISE EXCEPTION 'Cannot move % trip from % to %', v_trip.trip_type, v_trip.status, p_to_status
      USING ERRCODE = '22023';
  END IF;

  v_override := v_is_coord AND nullif(btrim(coalesce(v_meta ->> 'override_reason', '')), '') IS NOT NULL;

  IF p_to_status = 'inspected' AND NOT v_override THEN
    SELECT array_agg(t) INTO v_missing
      FROM unnest(ARRAY['front', 'rear', 'left', 'right']) AS t
     WHERE NOT EXISTS (SELECT 1 FROM public.driver_trip_photos p
                        WHERE p.trip_id = v_trip.id AND p.stage = v_trip.trip_type AND p.photo_type = t);
    IF v_missing IS NOT NULL THEN
      RAISE EXCEPTION 'Missing inspection photos: %', array_to_string(v_missing, ', ') USING ERRCODE = '22023';
    END IF;
    IF v_odometer IS NULL THEN
      RAISE EXCEPTION 'Odometer reading is required' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF ((v_trip.trip_type = 'pickup' AND p_to_status = 'in_transit')
      OR (v_trip.trip_type = 'drop' AND p_to_status = 'completed'))
     AND NOT v_override THEN
    IF NOT EXISTS (SELECT 1 FROM public.driver_trip_photos p
                    WHERE p.trip_id = v_trip.id AND p.stage = v_trip.trip_type AND p.photo_type = 'signature') THEN
      RAISE EXCEPTION 'Customer signature is required' USING ERRCODE = '22023';
    END IF;
    IF v_signed_name IS NULL AND v_trip.customer_signed_name IS NULL THEN
      RAISE EXCEPTION 'Name of the person signing is required' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Who took the vehicle at the workshop: an employee (name from Employee Master) or a typed name.
  IF v_trip.trip_type <> 'pickup' OR p_to_status <> 'completed' THEN
    v_to_code := NULL;
    v_to_name := NULL;
  ELSIF v_to_code IS NOT NULL THEN
    SELECT coalesce(em.employee_name, v_to_name) INTO v_to_name
      FROM public.employee_master em WHERE em.employee_code = v_to_code;
    IF NOT FOUND THEN v_to_code := NULL; END IF;
  END IF;

  v_from := v_trip.status;
  UPDATE public.driver_trips
     SET status = p_to_status,
         driver_employee_code = CASE WHEN p_to_status = 'pending' THEN NULL ELSE driver_employee_code END,
         driver_name          = CASE WHEN p_to_status = 'pending' THEN NULL ELSE driver_name END,
         assigned_at          = CASE WHEN p_to_status = 'pending' THEN NULL ELSE assigned_at END,
         accepted_at  = CASE WHEN p_to_status = 'accepted' THEN now() ELSE accepted_at END,
         started_at   = CASE WHEN (trip_type = 'pickup' AND p_to_status = 'en_route')
                               OR (trip_type = 'drop' AND p_to_status = 'in_transit')
                             THEN now() ELSE started_at END,
         reached_at   = CASE WHEN p_to_status = 'reached' THEN now() ELSE reached_at END,
         inspected_at = CASE WHEN p_to_status = 'inspected' THEN now() ELSE inspected_at END,
         picked_at    = CASE WHEN trip_type = 'pickup' AND p_to_status = 'in_transit' THEN now() ELSE picked_at END,
         completed_at = CASE WHEN p_to_status = 'completed' THEN now() ELSE completed_at END,
         odometer_start = CASE WHEN p_to_status = 'inspected' THEN coalesce(v_odometer, odometer_start) ELSE odometer_start END,
         fuel_level_start = CASE WHEN p_to_status = 'inspected' THEN coalesce(v_fuel, fuel_level_start) ELSE fuel_level_start END,
         odometer_end = CASE WHEN p_to_status = 'completed' THEN coalesce(v_odometer, odometer_end) ELSE odometer_end END,
         fuel_level_end = CASE WHEN p_to_status = 'completed' THEN coalesce(v_fuel, fuel_level_end) ELSE fuel_level_end END,
         customer_signed_name = coalesce(v_signed_name, customer_signed_name),
         handed_over_to_code = coalesce(v_to_code, handed_over_to_code),
         handed_over_to_name = coalesce(v_to_name, handed_over_to_name),
         remarks = coalesce(nullif(btrim(coalesce(v_meta ->> 'remarks', '')), ''), remarks)
   WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  PERFORM public.driver_trip_log_event(v_trip,
    CASE WHEN p_to_status = 'pending' THEN 'driver_unassigned' ELSE 'status_change' END,
    v_from, p_to_status, p_gps_lat, p_gps_lng, p_gps_accuracy,
    v_meta || jsonb_build_object('by', CASE WHEN v_is_driver THEN 'driver' ELSE 'coordinator' END));

  PERFORM public.driver_trip_push_booking_status(v_trip);

  IF p_to_status = 'pending' AND v_trip.trip_type = 'pickup' AND v_trip.booking_id IS NOT NULL THEN
    PERFORM set_config('app.driver_trip_sync', 'on', true);
    UPDATE public.service_bookings
       SET driver_name = NULL,
           status = CASE WHEN status = 'Driver Assigned' THEN 'Confirmed' ELSE status END
     WHERE id = v_trip.booking_id;
    PERFORM set_config('app.driver_trip_sync', 'off', true);
  END IF;

  RETURN v_trip;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_driver_trips_from_reception()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_is_pickup  boolean := lower(btrim(coalesce(NEW.source, ''))) = 'driver pickup';
  v_was_pickup boolean := TG_OP = 'UPDATE' AND lower(btrim(coalesce(OLD.source, ''))) = 'driver pickup';
  v_reg_key    text := public.normalize_registration_key(upper(NEW.reg_number));
  v_trip       public.driver_trips;
  v_leg        text;
  -- Set by reception_inward_from_trip: the exact pickup leg chosen at reception.
  v_chosen     bigint := nullif(current_setting('app.reception_trip_id', true), '')::bigint;
BEGIN
  IF v_is_pickup THEN
    -- Already linked?
    IF EXISTS (SELECT 1 FROM public.driver_trips
                WHERE reception_entry_id = NEW.id AND status <> 'cancelled') THEN
      UPDATE public.driver_trips
         SET reg_number = NEW.reg_number,
             model = coalesce(NEW.model, model),
             customer_name = coalesce(NEW.owner_name, customer_name),
             customer_phone = coalesce(NEW.owner_phone, customer_phone),
             dealer_code = coalesce(dealer_code, NEW.dealer_code)
       WHERE reception_entry_id = NEW.id
         AND status IN ('pending', 'assigned', 'accepted');
      RETURN NEW;
    END IF;

    IF v_chosen IS NOT NULL THEN
      UPDATE public.driver_trips
         SET reception_entry_id = NEW.id, dealer_code = coalesce(dealer_code, NEW.dealer_code)
       WHERE id = v_chosen
      RETURNING * INTO v_trip;
      -- The return leg of the same job gets the entry too (and its corrected number).
      UPDATE public.driver_trips t
         SET reception_entry_id = NEW.id,
             reg_number = NEW.reg_number,
             dealer_code = coalesce(t.dealer_code, NEW.dealer_code)
       WHERE t.id = (
         SELECT c.id FROM public.driver_trips c
          WHERE c.trip_type = 'drop' AND c.reception_entry_id IS NULL
            AND c.status IN ('pending', 'assigned', 'accepted')
            AND CASE WHEN v_trip.booking_id IS NOT NULL THEN c.booking_id = v_trip.booking_id
                     ELSE c.booking_id IS NULL AND c.reg_key = v_trip.reg_key
                          AND abs(extract(epoch FROM c.created_at - v_trip.created_at)) < 7 * 86400 END
          ORDER BY c.id DESC LIMIT 1);
      RETURN NEW;
    END IF;

    -- Link to a booking-created trip for the same vehicle (+/- 7 days).
    FOR v_leg IN SELECT unnest(ARRAY['pickup', 'drop']) LOOP
      UPDATE public.driver_trips t
         SET reception_entry_id = NEW.id,
             dealer_code = coalesce(t.dealer_code, NEW.dealer_code)
       WHERE t.id = (
         SELECT c.id FROM public.driver_trips c
          WHERE c.reg_key = v_reg_key
            AND c.trip_type = v_leg
            AND c.reception_entry_id IS NULL
            AND c.status <> 'cancelled'
            AND coalesce(c.scheduled_at, c.created_at)
                BETWEEN NEW.created_at - interval '7 days' AND NEW.created_at + interval '7 days'
          ORDER BY abs(extract(epoch FROM coalesce(c.scheduled_at, c.created_at) - NEW.created_at))
          LIMIT 1);
    END LOOP;

    -- No booking trip: the vehicle is already here, so only the drop leg is opened.
    IF NOT EXISTS (SELECT 1 FROM public.driver_trips
                    WHERE reception_entry_id = NEW.id AND status <> 'cancelled') THEN
      INSERT INTO public.driver_trips (
        dealer_code, trip_type, status, reception_entry_id, reg_number, model,
        customer_name, customer_phone, branch, created_by)
      VALUES (
        NEW.dealer_code, 'drop', 'pending', NEW.id, NEW.reg_number, NEW.model,
        NEW.owner_name, NEW.owner_phone, coalesce(NEW.branch_label, NEW.branch),
        coalesce(auth.jwt() ->> 'email', 'reception-sync'))
      RETURNING * INTO v_trip;
      PERFORM public.driver_trip_log_event(v_trip, 'created', NULL, 'pending',
        NULL, NULL, NULL, jsonb_build_object('source', 'reception', 'reception_entry_id', NEW.id));
    END IF;

  ELSIF v_was_pickup THEN
    -- Source changed away from Driver Pickup.
    FOR v_trip IN
      UPDATE public.driver_trips
         SET status = 'cancelled', cancelled_at = now(),
             cancel_reason = 'Reception source changed from Driver Pickup'
       WHERE reception_entry_id = NEW.id
         AND booking_id IS NULL
         AND status IN ('pending', 'assigned', 'accepted')
      RETURNING *
    LOOP
      PERFORM public.driver_trip_log_event(v_trip, 'cancelled', NULL, 'cancelled',
        NULL, NULL, NULL, jsonb_build_object('source', 'reception', 'new_source', NEW.source));
    END LOOP;
    UPDATE public.driver_trips
       SET reception_entry_id = NULL
     WHERE reception_entry_id = NEW.id
       AND booking_id IS NOT NULL;
  END IF;

  RETURN NEW;
END;
$$;

-- People a driver can hand a vehicle to.
CREATE OR REPLACE FUNCTION public.driver_handover_receivers()
RETURNS TABLE (employee_code text, employee_name text, role text, location text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT em.employee_code, btrim(em.employee_name), btrim(em.role), btrim(em.location)
    FROM public.employee_master em
   WHERE em.is_active AND nullif(btrim(em.employee_name), '') IS NOT NULL
     AND upper(coalesce(em.role, '')) ~ '(^|,)\s*(RECEPTION|SA|SM|FLOOR[ _]INCHARGE)\s*(,|$)'
     AND (public.is_driver_coordinator() OR EXISTS (
           SELECT 1 FROM public.user_employee_links uel
             JOIN public.employee_master me ON me.employee_code = uel.employee_code
            WHERE uel.user_id = auth.uid() AND uel.is_active
              AND upper(coalesce(me.role, '')) LIKE '%DRIVER%'))
   ORDER BY (upper(em.role) NOT LIKE '%RECEPTION%'), btrim(em.employee_name);
$$;

-- Which reception desk a trip belongs to: where the receiver works, else the booking's workshop.
CREATE OR REPLACE FUNCTION public.reception_can_inward_trip(p_trip public.driver_trips)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  WITH desks AS (
    SELECT DISTINCT lower(btrim(em.location)) AS loc,
           EXISTS (SELECT 1 FROM public.user_employee_links uel
                    WHERE uel.user_id = auth.uid() AND uel.is_active
                      AND uel.employee_code = em.employee_code) AS mine
      FROM public.employee_master em
     WHERE em.is_active AND upper(coalesce(em.role, '')) LIKE '%RECEPTION%'
       AND nullif(btrim(em.location), '') IS NOT NULL
  ), place AS (
    SELECT lower(btrim(coalesce(
      (SELECT nullif(btrim(em.location), '') FROM public.employee_master em
        WHERE em.employee_code = p_trip.handed_over_to_code LIMIT 1), p_trip.branch))) AS loc
  )
  SELECT public.is_admin() OR (public.has_module_view('reception') AND CASE
    WHEN EXISTS (SELECT 1 FROM desks WHERE mine)
         AND EXISTS (SELECT 1 FROM desks d JOIN place p ON p.loc = d.loc)
      THEN EXISTS (SELECT 1 FROM desks d JOIN place p ON p.loc = d.loc WHERE d.mine)
    -- No desk at that workshop, or a user without a desk: normal dealer scope.
    ELSE p_trip.dealer_code IS NULL OR public.dealer_code_in_scope(p_trip.dealer_code) END);
$$;

-- Picked-up vehicles without a reception entry (last 30 days).
CREATE OR REPLACE FUNCTION public.list_reception_pickup_due()
RETURNS TABLE (
  trip_id bigint, status text, reg_number text, model text, fuel_type text,
  customer_name text, customer_phone text, branch text, service_type text,
  complaint_description text, remarks text, odometer integer,
  driver_name text, handed_over_to_name text, picked_at timestamptz, handed_over_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT t.id, t.status, t.reg_number, t.model, t.fuel_type, t.customer_name, t.customer_phone,
         t.branch, t.service_type, t.complaint_description, t.remarks, t.odometer_start,
         t.driver_name, t.handed_over_to_name, t.picked_at, t.completed_at
    FROM public.driver_trips t
   WHERE t.trip_type = 'pickup'
     AND t.status IN ('in_transit', 'completed')
     AND t.reception_entry_id IS NULL
     AND coalesce(t.completed_at, t.picked_at, t.updated_at) > now() - interval '30 days'
     AND public.reception_can_inward_trip(t)
     -- Entered by hand with another source: not due any more.
     AND NOT EXISTS (
       SELECT 1 FROM public.service_reception_entries e
        WHERE e.created_at >= coalesce(t.picked_at, t.completed_at) - interval '6 hours'
          AND public.normalize_registration_key(upper(e.reg_number)) = t.reg_key)
   ORDER BY (t.status = 'completed') DESC, coalesce(t.completed_at, t.picked_at) DESC;
$$;

-- Reception entry for a picked-up vehicle: created and linked together, only once per trip.
CREATE OR REPLACE FUNCTION public.reception_inward_from_trip(
  p_trip_id bigint, p_reg_number text, p_model text, p_service_type text, p_sa_employee_code text,
  p_owner_name text, p_owner_phone text, p_km_reading integer DEFAULT NULL,
  p_jc_number text DEFAULT NULL, p_branch text DEFAULT NULL, p_portal text DEFAULT NULL)
RETURNS SETOF public.service_reception_entries
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_trip  public.driver_trips;
  v_entry public.service_reception_entries;
BEGIN
  SELECT * INTO v_trip FROM public.driver_trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR public.reception_can_inward_trip(v_trip) IS NOT TRUE THEN
    RAISE EXCEPTION 'This pickup is not available at your reception' USING ERRCODE = '42501';
  END IF;
  IF v_trip.reception_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Inward of % is already done', v_trip.reg_number USING ERRCODE = '22023';
  END IF;
  IF v_trip.trip_type <> 'pickup' OR v_trip.status NOT IN ('in_transit', 'completed') THEN
    RAISE EXCEPTION 'The vehicle has not been picked up yet' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_service_type, '')), '') IS NULL THEN
    RAISE EXCEPTION 'service type is required' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.reception_trip_id', p_trip_id::text, true);
  -- Permission and field checks are those of a normal reception entry.
  SELECT * INTO v_entry FROM public.create_reception_entry(
    p_reg_number := p_reg_number, p_model := p_model, p_service_type := p_service_type,
    p_sa_employee_code := p_sa_employee_code, p_owner_name := p_owner_name,
    p_owner_phone := p_owner_phone, p_source := 'Driver Pickup',
    p_km_reading := coalesce(p_km_reading, v_trip.odometer_start),
    p_jc_number := p_jc_number, p_branch := p_branch, p_portal := p_portal);
  PERFORM set_config('app.reception_trip_id', '', true);

  PERFORM public.driver_trip_log_event(v_trip, 'synced', NULL, NULL, NULL, NULL, NULL,
    jsonb_build_object('source', 'reception', 'inward', true, 'reception_entry_id', v_entry.id));
  RETURN NEXT v_entry;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  public.driver_handover_receivers(),
  public.reception_can_inward_trip(public.driver_trips),
  public.list_reception_pickup_due(),
  public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text)
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.driver_handover_receivers(),
  public.list_reception_pickup_due(),
  public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text)
TO authenticated;

COMMIT;
