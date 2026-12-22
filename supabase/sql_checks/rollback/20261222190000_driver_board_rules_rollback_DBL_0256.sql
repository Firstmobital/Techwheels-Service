-- Rollback for DBL-0256. Trips already released by the floor stay released; the is_manual column and
-- trips added by hand are kept.
BEGIN;
DROP TRIGGER IF EXISTS trg_technician_assignments_ready_for_drop ON public.technician_assignments;
DROP TRIGGER IF EXISTS trg_driver_trips_limit ON public.driver_trips;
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
  IF v_trip.status NOT IN ('pending', 'assigned', 'accepted') THEN
    RAISE EXCEPTION 'Trip already % — cannot reassign', v_trip.status USING ERRCODE = '22023';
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
             WHEN v_name IS NOT NULL AND status IN ('New', 'Confirmed') THEN 'Driver Assigned'
             WHEN v_name IS NULL AND status = 'Driver Assigned' THEN 'Confirmed'
             ELSE status END
     WHERE id = v_trip.booking_id;
    PERFORM set_config('app.driver_trip_sync', 'off', true);
  END IF;

  RETURN v_trip;
END;
$function$;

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
     AND OLD.status IN ('assigned', 'accepted')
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

CREATE OR REPLACE FUNCTION public.driver_trip_is_open(t public.driver_trips)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT t.status = 'pending'
     AND t.driver_employee_code IS NULL
     AND CASE WHEN t.trip_type = 'pickup' THEN t.booking_id IS NOT NULL ELSE t.ready_for_drop_at IS NOT NULL END
     AND greatest(t.scheduled_at, t.ready_for_drop_at, t.created_at) >= now() - interval '3 days'
$function$;
DROP FUNCTION IF EXISTS public.driver_trip_create(text, text, text, text, text, text, text, timestamptz, text, boolean, text);
DROP FUNCTION IF EXISTS public.driver_trip_vehicle_lookup(text);
DROP FUNCTION IF EXISTS public.trg_floor_ready_for_drop();
DROP FUNCTION IF EXISTS public.driver_floor_ready_for_drop(text, boolean);
DROP FUNCTION IF EXISTS public.trg_driver_trip_limit();
DROP FUNCTION IF EXISTS public.driver_max_open_trips();
DROP FUNCTION IF EXISTS public.driver_trip_can_reassign(text, text);
COMMIT;
