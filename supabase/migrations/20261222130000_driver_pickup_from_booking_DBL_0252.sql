-- DBL-0252 — DRIVER-001 Phase 8: Service Booking is the pickup request.
-- Plan: docs/Implementation_plans/webversion/categories/operations/active/DRIVER-001_DRIVER_MODULE_PLAN.md
--
--   * driver_trips carries the booking's service details (service type, complaint,
--     alternate phone, SA, CRE ...) so the driver sees them; kept in step with the booking.
--   * gps_lat / gps_lng are read from the address ([GPS: lat, lng] tag or maps link).
--   * The driver gets a phone notification when a trip is assigned, changed, cancelled
--     or taken away. Uses customer_push_outbox + send-chat-push (generic per-token
--     queue, already deployed); no edge function change.
--   * Reception "Driver Pickup" entries no longer create a pickup leg: the vehicle is
--     already at the workshop then. They still link to booking trips and still
--     create the drop leg (needed by "Ready for drop").
-- Existing pending trips are not cancelled here.
-- Rollback: supabase/sql_checks/rollback/20261222130000_driver_pickup_from_booking_rollback_DBL_0252.sql

BEGIN;

-- 1. Service details on the trip
ALTER TABLE public.driver_trips
  ADD COLUMN IF NOT EXISTS alt_phone             text,
  ADD COLUMN IF NOT EXISTS variant               text,
  ADD COLUMN IF NOT EXISTS fuel_type             text,
  ADD COLUMN IF NOT EXISTS service_type          text,
  ADD COLUMN IF NOT EXISTS complaint_description text,
  ADD COLUMN IF NOT EXISTS special_requests      text,
  ADD COLUMN IF NOT EXISTS sa_name               text,
  ADD COLUMN IF NOT EXISTS cre_name              text;

COMMENT ON COLUMN public.driver_trips.service_type IS
  'DBL-0252: copied from service_bookings (with the other service detail columns); do not edit here.';

-- 2. GPS from address text. Same formats as src/lib/locationParser.ts.
CREATE OR REPLACE FUNCTION public.driver_trip_address_gps(p_address text)
RETURNS numeric[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public'
AS $$
DECLARE
  m text[];
  v_lat numeric;
  v_lng numeric;
BEGIN
  m := coalesce(
    regexp_match(p_address, '\[GPS:\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)', 'i'),
    regexp_match(p_address, '(?:[?&]q=|[?&]query=|@|destination=|geo:)(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)'),
    regexp_match(p_address, '(-?\d{1,3}\.\d{4,8})[,\s]+(-?\d{1,3}\.\d{4,8})'));
  IF m IS NULL THEN
    RETURN NULL;
  END IF;
  v_lat := round(m[1]::numeric, 6);
  v_lng := round(m[2]::numeric, 6);
  IF abs(v_lat) > 90 OR abs(v_lng) > 180 THEN
    RETURN NULL;
  END IF;
  RETURN ARRAY[v_lat, v_lng];
END;
$$;

CREATE OR REPLACE FUNCTION public.driver_trips_fill_details()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_gps numeric[];
  b     public.service_bookings;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.booking_id IS NOT NULL THEN
      SELECT * INTO b FROM public.service_bookings WHERE id = NEW.booking_id;
      IF FOUND THEN
        NEW.alt_phone             := b.alt_phone;
        NEW.variant               := b.variant;
        NEW.fuel_type             := b.fuel_type;
        NEW.service_type          := b.service_type;
        NEW.complaint_description := b.complaint_description;
        NEW.special_requests      := b.special_requests;
        NEW.sa_name               := b.assigned_sa_name;
        NEW.cre_name              := b.cre_name;
      END IF;
    END IF;
    IF NEW.gps_lat IS NULL OR NEW.gps_lng IS NULL THEN
      v_gps := public.driver_trip_address_gps(NEW.address);
      NEW.gps_lat := v_gps[1];
      NEW.gps_lng := v_gps[2];
    END IF;
  ELSIF NEW.address IS DISTINCT FROM OLD.address THEN
    -- A new address never keeps the old address's pin.
    v_gps := public.driver_trip_address_gps(NEW.address);
    NEW.gps_lat := v_gps[1];
    NEW.gps_lng := v_gps[2];
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_driver_trips_fill_details ON public.driver_trips;
CREATE TRIGGER trg_driver_trips_fill_details
  BEFORE INSERT OR UPDATE OF address ON public.driver_trips
  FOR EACH ROW EXECUTE FUNCTION public.driver_trips_fill_details();

-- 3. Later edits on the booking reach every trip that is still open.
CREATE OR REPLACE FUNCTION public.sync_driver_trip_details_from_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.driver_trips
     SET alt_phone             = NEW.alt_phone,
         variant               = NEW.variant,
         fuel_type             = NEW.fuel_type,
         service_type          = NEW.service_type,
         complaint_description = NEW.complaint_description,
         special_requests      = NEW.special_requests,
         sa_name               = NEW.assigned_sa_name,
         cre_name              = NEW.cre_name
   WHERE booking_id = NEW.id
     AND status NOT IN ('completed', 'cancelled');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_driver_trip_details ON public.service_bookings;
CREATE TRIGGER trg_sync_driver_trip_details
  AFTER UPDATE OF alt_phone, variant, fuel_type, service_type, complaint_description,
    special_requests, assigned_sa_name, cre_name
  ON public.service_bookings
  FOR EACH ROW
  WHEN ((OLD.alt_phone, OLD.variant, OLD.fuel_type, OLD.service_type, OLD.complaint_description,
         OLD.special_requests, OLD.assigned_sa_name, OLD.cre_name)
        IS DISTINCT FROM
        (NEW.alt_phone, NEW.variant, NEW.fuel_type, NEW.service_type, NEW.complaint_description,
         NEW.special_requests, NEW.assigned_sa_name, NEW.cre_name))
  EXECUTE FUNCTION public.sync_driver_trip_details_from_booking();

-- 4. Backfill open trips (before the push trigger exists, so nobody is notified).
UPDATE public.driver_trips t
   SET alt_phone             = b.alt_phone,
       variant               = b.variant,
       fuel_type             = b.fuel_type,
       service_type          = b.service_type,
       complaint_description = b.complaint_description,
       special_requests      = b.special_requests,
       sa_name               = b.assigned_sa_name,
       cre_name              = b.cre_name,
       gps_lat = coalesce(t.gps_lat, (public.driver_trip_address_gps(t.address))[1]),
       gps_lng = coalesce(t.gps_lng, (public.driver_trip_address_gps(t.address))[2])
  FROM public.service_bookings b
 WHERE b.id = t.booking_id
   AND t.status NOT IN ('completed', 'cancelled');

-- 5. Driver notifications
CREATE OR REPLACE FUNCTION public.enqueue_driver_push(
  p_employee_code text, p_trip public.driver_trips, p_kind text, p_title text, p_body text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  INSERT INTO public.customer_push_outbox (event_key, token_id, title, body, data)
  SELECT format('driver_trip:%s:%s:%s', p_trip.id, p_kind, clock_timestamp()),
         t.id, left(p_title, 120), left(p_body, 240),
         jsonb_build_object('audience', 'staff', 'type', 'driver_trip', 'trip_id', p_trip.id, 'kind', p_kind)
    FROM public.device_push_tokens t
   WHERE t.audience = 'staff'
     AND t.is_active
     AND EXISTS (SELECT 1 FROM public.user_employee_links l
                  WHERE l.user_id = t.user_id AND l.is_active AND l.employee_code = p_employee_code)
  ON CONFLICT (event_key, token_id) DO NOTHING;
  IF FOUND THEN
    PERFORM public.invoke_send_chat_push();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_driver_trip_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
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
$$;

DROP TRIGGER IF EXISTS trg_driver_trips_push ON public.driver_trips;
CREATE TRIGGER trg_driver_trips_push
  AFTER INSERT OR UPDATE OF status, driver_employee_code, scheduled_at, address, customer_phone
  ON public.driver_trips
  FOR EACH ROW EXECUTE FUNCTION public.trg_driver_trip_push();

-- 6. Reception entries: no pickup leg any more (rest unchanged from DBL-0197).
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

REVOKE EXECUTE ON FUNCTION
  public.driver_trip_address_gps(text),
  public.driver_trips_fill_details(),
  public.sync_driver_trip_details_from_booking(),
  public.enqueue_driver_push(text, public.driver_trips, text, text, text),
  public.trg_driver_trip_push(),
  public.sync_driver_trips_from_reception()
FROM public, anon, authenticated;

COMMIT;
