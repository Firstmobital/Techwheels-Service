-- Rollback DBL-0257. Trips already given to a driver stay with him.
BEGIN;
DROP TRIGGER IF EXISTS trg_driver_trips_auto_driver ON public.driver_trips;
DROP TRIGGER IF EXISTS trg_driver_trips_next_drop ON public.driver_trips;
DROP FUNCTION IF EXISTS public.trg_driver_trip_auto_driver();
DROP FUNCTION IF EXISTS public.trg_driver_trip_next_drop();
DROP FUNCTION IF EXISTS public.driver_trip_can_take(text);
DROP FUNCTION IF EXISTS public.driver_trip_pickup_of(public.driver_trips);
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
COMMIT;
