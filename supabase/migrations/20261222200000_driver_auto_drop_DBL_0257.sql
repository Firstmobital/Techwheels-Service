-- DBL-0257: a car ready to go back goes to the driver who picked it up (DRIVER-001 Phase 11).
--   1. When a drop becomes ready (floor completed, or the "Ready for drop" button) and nobody was
--      chosen for it, the pickup driver gets it. The 2-trip limit still holds.
--   2. If he is full, the car waits in Unassigned and goes to him as soon as he has a free place,
--      unless someone else got it first or it was taken away from him.
--   3. His phone says "Car ready for drop". The drop takes over the pickup address when it has none.
-- Replaces trg_driver_trip_push (title only); the rest is new.
-- Rollback: supabase/sql_checks/rollback/20261222200000_driver_auto_drop_rollback_DBL_0257.sql
BEGIN;

-- The driver who brought this car in: an active driver on the pickup of the same job.
CREATE OR REPLACE FUNCTION public.driver_trip_pickup_of(p_drop public.driver_trips)
RETURNS public.driver_trips LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT p.* FROM public.driver_trips p
   WHERE p.trip_type = 'pickup' AND p.status <> 'cancelled'
     AND (p.booking_id = p_drop.booking_id OR p.reception_entry_id = p_drop.reception_entry_id)
   ORDER BY (p.driver_employee_code IS NOT NULL) DESC, (p.status = 'completed') DESC, p.id DESC
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.driver_trip_can_take(p_employee_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employee_master e
                  WHERE e.employee_code = p_employee_code AND e.is_active = true
                    AND public.employee_has_business_role(e.role, 'DRIVER')) THEN
    RETURN false;
  END IF;
  -- Same lock and count as trg_driver_trip_limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('driver_trip_limit:' || p_employee_code, 0));
  RETURN (SELECT count(*) FROM public.driver_trips t
           WHERE t.driver_employee_code = p_employee_code
             AND t.status NOT IN ('pending', 'completed', 'cancelled')
             AND NOT (t.trip_type = 'pickup' AND t.reception_entry_id IS NOT NULL)) < public.driver_max_open_trips();
END $$;

-- 1. Drop becomes ready -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_driver_trip_auto_driver()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_pickup public.driver_trips;
BEGIN
  IF NEW.trip_type <> 'drop' OR OLD.ready_for_drop_at IS NOT NULL OR NEW.ready_for_drop_at IS NULL
     OR NEW.status NOT IN ('pending', 'assigned') THEN
    RETURN NEW;
  END IF;
  v_pickup := public.driver_trip_pickup_of(NEW);
  IF v_pickup.id IS NULL THEN RETURN NEW; END IF;

  IF nullif(btrim(coalesce(NEW.address, '')), '') IS NULL AND v_pickup.address IS NOT NULL THEN
    NEW.address := v_pickup.address;
    NEW.gps_lat := coalesce(NEW.gps_lat, v_pickup.gps_lat);
    NEW.gps_lng := coalesce(NEW.gps_lng, v_pickup.gps_lng);
  END IF;

  IF NEW.driver_employee_code IS NULL AND v_pickup.driver_employee_code IS NOT NULL
     AND public.driver_trip_can_take(v_pickup.driver_employee_code) THEN
    NEW.driver_employee_code := v_pickup.driver_employee_code;
    NEW.driver_name := v_pickup.driver_name;
    NEW.assigned_at := now();
    NEW.status := 'assigned';
    PERFORM public.driver_trip_log_event(NEW, 'driver_assigned', 'pending', 'assigned', NULL, NULL, NULL,
      jsonb_build_object('source', 'pickup_driver', 'driver_employee_code', NEW.driver_employee_code, 'driver_name', NEW.driver_name));
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- The car is ready either way; the coordinator can still choose a driver.
  RAISE WARNING 'auto driver failed for trip %: %', NEW.id, SQLERRM;
  RETURN NEW;
END $$;

-- Runs before trg_driver_trips_limit (triggers fire in name order).
DROP TRIGGER IF EXISTS trg_driver_trips_auto_driver ON public.driver_trips;
CREATE TRIGGER trg_driver_trips_auto_driver
  BEFORE UPDATE OF ready_for_drop_at ON public.driver_trips
  FOR EACH ROW EXECUTE FUNCTION public.trg_driver_trip_auto_driver();

-- 2. The pickup driver has a free place again ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_driver_trip_next_drop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  d public.driver_trips;
  p public.driver_trips;
BEGIN
  FOR d IN
    SELECT t.* FROM public.driver_trips t
     WHERE t.trip_type = 'drop' AND t.status = 'pending' AND t.driver_employee_code IS NULL
       AND t.ready_for_drop_at > now() - interval '3 days' AND t.id <> NEW.id
       -- Taken away from him or declined after it was ready: the coordinator decides.
       AND NOT EXISTS (SELECT 1 FROM public.driver_trip_events v
                        WHERE v.trip_id = t.id AND v.event_type = 'driver_unassigned' AND v.created_at >= t.ready_for_drop_at)
       AND NOT EXISTS (SELECT 1 FROM public.service_reception_entries e
                        WHERE e.id = t.reception_entry_id AND e.gate_pass_issued)
     ORDER BY t.ready_for_drop_at, t.id
  LOOP
    p := public.driver_trip_pickup_of(d);
    CONTINUE WHEN p.driver_employee_code IS DISTINCT FROM OLD.driver_employee_code;
    EXIT WHEN NOT public.driver_trip_can_take(p.driver_employee_code);
    UPDATE public.driver_trips
       SET driver_employee_code = p.driver_employee_code, driver_name = p.driver_name,
           assigned_at = now(), status = 'assigned'
     WHERE id = d.id AND status = 'pending' AND driver_employee_code IS NULL
    RETURNING * INTO d;
    IF FOUND THEN
      PERFORM public.driver_trip_log_event(d, 'driver_assigned', 'pending', 'assigned', NULL, NULL, NULL,
        jsonb_build_object('source', 'pickup_driver', 'driver_employee_code', d.driver_employee_code, 'driver_name', d.driver_name));
    END IF;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Never block the driver's own step.
  RAISE WARNING 'next drop failed after trip %: %', NEW.id, SQLERRM;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_driver_trips_next_drop ON public.driver_trips;
CREATE TRIGGER trg_driver_trips_next_drop
  AFTER UPDATE OF status, driver_employee_code, reception_entry_id ON public.driver_trips
  FOR EACH ROW
  WHEN (OLD.driver_employee_code IS NOT NULL AND OLD.status NOT IN ('pending', 'completed', 'cancelled')
        AND (NEW.status IN ('pending', 'completed', 'cancelled')
             OR NEW.driver_employee_code IS DISTINCT FROM OLD.driver_employee_code
             OR (NEW.trip_type = 'pickup' AND OLD.reception_entry_id IS NULL AND NEW.reception_entry_id IS NOT NULL)))
  EXECUTE FUNCTION public.trg_driver_trip_next_drop();

-- 3. What the driver's phone says ---------------------------------------------------------------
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
      CASE WHEN NEW.trip_type = 'drop' THEN format('Car ready for drop: %s', NEW.reg_number)
           ELSE format('New pickup: %s', NEW.reg_number) END, v_body);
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

REVOKE ALL ON FUNCTION public.driver_trip_pickup_of(public.driver_trips) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.driver_trip_can_take(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_driver_trip_auto_driver() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_driver_trip_next_drop() FROM PUBLIC, anon, authenticated;

COMMIT;
