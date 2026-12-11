-- DBL-0199 — DRIVER-001 Phase 5: customer WhatsApp updates for pickup & drop trips.
-- Plan: docs/Implementation_plans/webversion/categories/operations/active/DRIVER-001_DRIVER_MODULE_PLAN.md
--
-- Adds:
--   * notify columns on driver_trip_events (the events table is the send queue)
--   * wa_agent_config.driver_trip_notify_enabled (default OFF)
--   * 5 Hinglish UTILITY templates in wa_templates (status 'draft' until submitted to Meta)
--   * driver_trip_notify_kind(): which event sends which template
--   * triggers: tag new events (BEFORE INSERT) and poke the edge function (AFTER INSERT)
--   * driver_trip_notify_claim / driver_trip_notify_finish (service_role only)
--   * invoke_driver_trip_notify() + 5-minute safety-net cron job
--
-- Sending is done by edge function `driver-trip-notify` (verify_jwt = false). It takes no
-- input: it only processes events already queued here, like send-chat-push.
-- Nothing is sent while driver_trip_notify_enabled is false; queued events are then
-- marked skipped so switching on later never sends stale updates.
-- Rollback: supabase/sql_checks/rollback/20261211230000_driver_trip_whatsapp_rollback_DBL_0199.sql

BEGIN;

-- 1. Queue columns -------------------------------------------------------------
ALTER TABLE public.driver_trip_events
  ADD COLUMN IF NOT EXISTS notify_kind       text,
  ADD COLUMN IF NOT EXISTS notify_status     text,
  ADD COLUMN IF NOT EXISTS notify_error      text,
  ADD COLUMN IF NOT EXISTS notify_attempts   smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS notify_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS notify_message_id text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_trip_events_notify_status_chk') THEN
    ALTER TABLE public.driver_trip_events
      ADD CONSTRAINT driver_trip_events_notify_status_chk
      CHECK (notify_status IS NULL OR notify_status IN ('pending', 'sending', 'sent', 'skipped', 'failed'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS driver_trip_events_notify_queue_idx
  ON public.driver_trip_events (created_at)
  WHERE notify_status IN ('pending', 'sending', 'failed');

COMMENT ON COLUMN public.driver_trip_events.notify_kind IS
  'DRIVER-001 Phase 5: wa_templates.name to send to the customer for this event (NULL = no message).';
COMMENT ON COLUMN public.driver_trip_events.notify_status IS
  'pending -> sending -> sent | skipped | failed (retried up to 3 attempts).';

-- 2. Feature flag (OFF until templates are approved and someone switches it on) --
ALTER TABLE public.wa_agent_config
  ADD COLUMN IF NOT EXISTS driver_trip_notify_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.wa_agent_config.driver_trip_notify_enabled IS
  'DRIVER-001: when true, pickup/drop trip updates are sent to customers on WhatsApp.';

-- 3. Templates (Hinglish, UTILITY) ----------------------------------------------
INSERT INTO public.wa_templates (name, display_name, category, language, status, header_type,
                                 body_text, footer_text, buttons, variable_examples, campaign_type)
VALUES
(
  'driver_pickup_assigned_v1', 'Driver: pickup assigned', 'UTILITY', 'en', 'draft', NULL,
  $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} ki pickup ke liye driver assign ho gaya hai.

Driver: {{3}}
Mobile: {{4}}
Pickup time: {{5}}

Driver aane se pehle aapko call karenge.$b$,
  'Team Techwheels', NULL,
  jsonb_build_array(
    jsonb_build_object('name', '1', 'example_value', 'Rahul Sharma'),
    jsonb_build_object('name', '2', 'example_value', 'RJ14AB1234'),
    jsonb_build_object('name', '3', 'example_value', 'Ramesh Kumar'),
    jsonb_build_object('name', '4', 'example_value', '9876543210'),
    jsonb_build_object('name', '5', 'example_value', '12 Dec, 10:30 am')),
  'driver_trip'
),
(
  'driver_pickup_on_the_way_v1', 'Driver: on the way for pickup', 'UTILITY', 'en', 'draft', NULL,
  $b$Namaskar {{1}} ji,

Humare driver {{3}} aapki gaadi {{2}} ki pickup ke liye nikal chuke hain.

Driver ka mobile: {{4}}

Kripya gaadi ki chaabi aur RC tayyar rakhein.$b$,
  'Team Techwheels', NULL,
  jsonb_build_array(
    jsonb_build_object('name', '1', 'example_value', 'Rahul Sharma'),
    jsonb_build_object('name', '2', 'example_value', 'RJ14AB1234'),
    jsonb_build_object('name', '3', 'example_value', 'Ramesh Kumar'),
    jsonb_build_object('name', '4', 'example_value', '9876543210')),
  'driver_trip'
),
(
  'driver_pickup_at_workshop_v1', 'Driver: vehicle reached workshop', 'UTILITY', 'en', 'draft', NULL,
  $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} surakshit humare workshop pahunch gayi hai.

Service shuru hote hi humare service advisor aapse sampark karenge.$b$,
  'Team Techwheels', NULL,
  jsonb_build_array(
    jsonb_build_object('name', '1', 'example_value', 'Rahul Sharma'),
    jsonb_build_object('name', '2', 'example_value', 'RJ14AB1234')),
  'driver_trip'
),
(
  'driver_drop_out_for_delivery_v1', 'Driver: out for delivery', 'UTILITY', 'en', 'draft', NULL,
  $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} tayyar hai aur delivery ke liye nikal chuki hai.

Driver: {{3}}
Mobile: {{4}}

Driver pahunchne se pehle aapko call karenge.$b$,
  'Team Techwheels', NULL,
  jsonb_build_array(
    jsonb_build_object('name', '1', 'example_value', 'Rahul Sharma'),
    jsonb_build_object('name', '2', 'example_value', 'RJ14AB1234'),
    jsonb_build_object('name', '3', 'example_value', 'Ramesh Kumar'),
    jsonb_build_object('name', '4', 'example_value', '9876543210')),
  'driver_trip'
),
(
  'driver_drop_delivered_v1', 'Driver: vehicle delivered', 'UTILITY', 'en', 'draft', NULL,
  $b$Namaskar {{1}} ji,

Aapki gaadi {{2}} deliver ho gayi hai. Gaadi {{3}} ne receive ki.

Techwheels chunne ke liye dhanyavaad. Koi bhi sawaal ho to isi number par reply karein.$b$,
  'Team Techwheels', NULL,
  jsonb_build_array(
    jsonb_build_object('name', '1', 'example_value', 'Rahul Sharma'),
    jsonb_build_object('name', '2', 'example_value', 'RJ14AB1234'),
    jsonb_build_object('name', '3', 'example_value', 'Rahul Sharma')),
  'driver_trip'
)
ON CONFLICT (name) DO NOTHING;

-- 4. Which event sends which template -------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_trip_notify_kind(p_trip_type text, p_event_type text, p_to_status text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_trip_type = 'pickup' AND p_event_type = 'driver_assigned' AND p_to_status = 'assigned'
      THEN 'driver_pickup_assigned_v1'
    WHEN p_trip_type = 'pickup' AND p_event_type = 'status_change' AND p_to_status = 'en_route'
      THEN 'driver_pickup_on_the_way_v1'
    WHEN p_trip_type = 'pickup' AND p_event_type = 'status_change' AND p_to_status = 'completed'
      THEN 'driver_pickup_at_workshop_v1'
    WHEN p_trip_type = 'drop' AND p_event_type = 'status_change' AND p_to_status = 'in_transit'
      THEN 'driver_drop_out_for_delivery_v1'
    WHEN p_trip_type = 'drop' AND p_event_type = 'status_change' AND p_to_status = 'completed'
      THEN 'driver_drop_delivered_v1'
  END;
$$;

-- 5. Poke the sender (async; never raises) --------------------------------------
CREATE OR REPLACE FUNCTION public.invoke_driver_trip_notify()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/driver-trip-notify',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
EXCEPTION WHEN OTHERS THEN
  -- A notification problem must never block a trip step.
  RAISE WARNING 'invoke_driver_trip_notify failed: %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.invoke_driver_trip_notify() FROM PUBLIC, anon, authenticated;

-- 6. Triggers on the events table ------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_trip_events_tag_notify()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_type text;
BEGIN
  IF NEW.notify_kind IS NULL THEN
    SELECT trip_type INTO v_type FROM public.driver_trips WHERE id = NEW.trip_id;
    NEW.notify_kind := public.driver_trip_notify_kind(v_type, NEW.event_type, NEW.to_status);
  END IF;
  IF NEW.notify_kind IS NOT NULL AND NEW.notify_status IS NULL THEN
    NEW.notify_status := 'pending';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.driver_trip_events_poke_notify()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.invoke_driver_trip_notify();
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_driver_trip_events_tag_notify ON public.driver_trip_events;
CREATE TRIGGER trg_driver_trip_events_tag_notify
  BEFORE INSERT ON public.driver_trip_events
  FOR EACH ROW EXECUTE FUNCTION public.driver_trip_events_tag_notify();

DROP TRIGGER IF EXISTS trg_driver_trip_events_poke_notify ON public.driver_trip_events;
CREATE TRIGGER trg_driver_trip_events_poke_notify
  AFTER INSERT ON public.driver_trip_events
  FOR EACH ROW
  WHEN (NEW.notify_status = 'pending')
  EXECUTE FUNCTION public.driver_trip_events_poke_notify();

-- 7. Claim / finish (edge function, service_role only) ---------------------------
-- Claim marks rows 'sending' before anything is sent, so each event is sent at most
-- once unless the send clearly failed. Pending rows older than 2 h are skipped as
-- stale; failed rows keep their error (max 3 attempts, only within those 2 h).
CREATE OR REPLACE FUNCTION public.driver_trip_notify_claim(p_limit integer DEFAULT 20)
RETURNS SETOF public.driver_trip_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.driver_trip_events
     SET notify_status = 'skipped', notify_error = 'stale'
   WHERE notify_status IN ('pending', 'sending')
     AND created_at < now() - interval '2 hours';

  RETURN QUERY
  UPDATE public.driver_trip_events e
     SET notify_status = 'sending',
         notify_attempts = e.notify_attempts + 1,
         notify_claimed_at = now()
   WHERE e.id IN (
     SELECT q.id FROM public.driver_trip_events q
      WHERE q.notify_kind IS NOT NULL
        AND q.created_at > now() - interval '2 hours'
        AND (q.notify_status = 'pending'
             OR (q.notify_status = 'failed' AND q.notify_attempts < 3
                 AND q.notify_claimed_at < now() - interval '5 minutes')
             OR (q.notify_status = 'sending' AND q.notify_claimed_at < now() - interval '10 minutes'
                 AND q.notify_attempts < 3))
      ORDER BY q.id
      LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
      FOR UPDATE SKIP LOCKED)
  RETURNING e.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.driver_trip_notify_finish(
  p_event_id bigint,
  p_status text,
  p_error text DEFAULT NULL,
  p_message_id text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF p_status NOT IN ('sent', 'skipped', 'failed') THEN
    RAISE EXCEPTION 'Invalid notify status %', p_status USING ERRCODE = '22023';
  END IF;
  UPDATE public.driver_trip_events
     SET notify_status = p_status,
         notify_error = left(p_error, 500),
         notify_message_id = p_message_id,
         notified_at = CASE WHEN p_status = 'sent' THEN now() ELSE notified_at END
   WHERE id = p_event_id;
END;
$$;

-- Skip everything queued (used while the feature is switched off).
CREATE OR REPLACE FUNCTION public.driver_trip_notify_skip_all(p_reason text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.driver_trip_events
     SET notify_status = 'skipped', notify_error = left(coalesce(p_reason, 'skipped'), 500)
   WHERE notify_status IN ('pending', 'failed', 'sending');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_trip_notify_claim(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.driver_trip_notify_finish(bigint, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.driver_trip_notify_skip_all(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_trip_notify_claim(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.driver_trip_notify_finish(bigint, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.driver_trip_notify_skip_all(text) TO service_role;

-- 8. Safety-net sweep: retry failures / catch missed pokes -----------------------
CREATE OR REPLACE FUNCTION public.driver_trip_notify_sweep()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.driver_trip_events
     WHERE notify_status IN ('pending', 'failed', 'sending')
       AND notify_attempts < 3
       AND created_at > now() - interval '2 hours'
  ) THEN
    PERFORM public.invoke_driver_trip_notify();
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_trip_notify_sweep() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'driver-trip-notify-sweep') THEN
      PERFORM cron.unschedule('driver-trip-notify-sweep');
    END IF;
    PERFORM cron.schedule('driver-trip-notify-sweep', '*/5 * * * *', 'SELECT public.driver_trip_notify_sweep();');
  END IF;
END
$$;

COMMIT;
