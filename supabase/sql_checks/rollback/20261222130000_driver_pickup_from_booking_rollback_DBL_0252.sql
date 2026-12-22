-- DBL-0252 rollback — DRIVER-001 Phase 8.
-- Reverses: supabase/migrations/20261222130000_driver_pickup_from_booking_DBL_0252.sql
-- Execution: This file can be run in one go.
-- Effect: no driver notifications, no service details on trips; Reception "Driver Pickup"
-- entries create a pickup leg again. GPS already filled on trips is kept.

BEGIN;
DROP TRIGGER IF EXISTS trg_driver_trips_push ON public.driver_trips;
DROP TRIGGER IF EXISTS trg_driver_trips_fill_details ON public.driver_trips;
DROP TRIGGER IF EXISTS trg_sync_driver_trip_details ON public.service_bookings;
DROP FUNCTION IF EXISTS public.trg_driver_trip_push();
DROP FUNCTION IF EXISTS public.enqueue_driver_push(text, public.driver_trips, text, text, text);
DROP FUNCTION IF EXISTS public.driver_trips_fill_details();
DROP FUNCTION IF EXISTS public.sync_driver_trip_details_from_booking();
DROP FUNCTION IF EXISTS public.driver_trip_address_gps(text);
ALTER TABLE public.driver_trips
  DROP COLUMN IF EXISTS alt_phone, DROP COLUMN IF EXISTS variant, DROP COLUMN IF EXISTS fuel_type,
  DROP COLUMN IF EXISTS service_type, DROP COLUMN IF EXISTS complaint_description,
  DROP COLUMN IF EXISTS special_requests, DROP COLUMN IF EXISTS sa_name, DROP COLUMN IF EXISTS cre_name;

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

    -- No booking trip: create pickup + drop legs from the reception entry.
    IF NOT EXISTS (SELECT 1 FROM public.driver_trips
                    WHERE reception_entry_id = NEW.id AND status <> 'cancelled') THEN
      FOREACH v_leg IN ARRAY ARRAY['pickup', 'drop'] LOOP
        INSERT INTO public.driver_trips (
          dealer_code, trip_type, status, reception_entry_id, reg_number, model,
          customer_name, customer_phone, branch, scheduled_at, created_by)
        VALUES (
          NEW.dealer_code, v_leg, 'pending', NEW.id, NEW.reg_number, NEW.model,
          NEW.owner_name, NEW.owner_phone, coalesce(NEW.branch_label, NEW.branch),
          CASE WHEN v_leg = 'pickup' THEN NEW.created_at END,
          coalesce(auth.jwt() ->> 'email', 'reception-sync'))
        RETURNING * INTO v_trip;
        PERFORM public.driver_trip_log_event(v_trip, 'created', NULL, 'pending',
          NULL, NULL, NULL, jsonb_build_object('source', 'reception', 'reception_entry_id', NEW.id));
      END LOOP;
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
