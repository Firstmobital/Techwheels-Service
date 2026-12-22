-- Rollback for DBL-0254. The handed_over_to_* columns are kept: they hold what drivers entered.
BEGIN;
DROP FUNCTION IF EXISTS public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text);
DROP FUNCTION IF EXISTS public.list_reception_pickup_due();
DROP FUNCTION IF EXISTS public.reception_can_inward_trip(public.driver_trips);
DROP FUNCTION IF EXISTS public.driver_handover_receivers();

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

COMMIT;
