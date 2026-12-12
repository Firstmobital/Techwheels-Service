-- DBL-0199 rollback — DRIVER-001 Phase 5 customer WhatsApp updates.
-- Reverses: supabase/migrations/20261211230000_driver_trip_whatsapp_DBL_0199.sql
-- Execution: This file can be run in one go.
-- Soft alternative (keeps everything, stops sending):
--   UPDATE public.wa_agent_config SET driver_trip_notify_enabled = false WHERE id = 1;
-- The 5 wa_templates rows are kept if Meta already has them (status <> 'draft'),
-- so Meta approval is not lost; draft rows are deleted.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'driver-trip-notify-sweep') THEN
    PERFORM cron.unschedule('driver-trip-notify-sweep');
  END IF;
END
$$;

DROP TRIGGER IF EXISTS trg_driver_trip_events_poke_notify ON public.driver_trip_events;
DROP TRIGGER IF EXISTS trg_driver_trip_events_tag_notify ON public.driver_trip_events;
DROP FUNCTION IF EXISTS public.driver_trip_events_poke_notify();
DROP FUNCTION IF EXISTS public.driver_trip_events_tag_notify();
DROP FUNCTION IF EXISTS public.driver_trip_notify_sweep();
DROP FUNCTION IF EXISTS public.driver_trip_notify_skip_all(text);
DROP FUNCTION IF EXISTS public.driver_trip_notify_finish(bigint, text, text, text);
DROP FUNCTION IF EXISTS public.driver_trip_notify_claim(integer);
DROP FUNCTION IF EXISTS public.invoke_driver_trip_notify();
DROP FUNCTION IF EXISTS public.driver_trip_notify_kind(text, text, text);

DROP INDEX IF EXISTS public.driver_trip_events_notify_queue_idx;
ALTER TABLE public.driver_trip_events DROP CONSTRAINT IF EXISTS driver_trip_events_notify_status_chk;
ALTER TABLE public.driver_trip_events
  DROP COLUMN IF EXISTS notify_message_id,
  DROP COLUMN IF EXISTS notify_claimed_at,
  DROP COLUMN IF EXISTS notify_attempts,
  DROP COLUMN IF EXISTS notify_error,
  DROP COLUMN IF EXISTS notify_status,
  DROP COLUMN IF EXISTS notify_kind;

ALTER TABLE public.wa_agent_config DROP COLUMN IF EXISTS driver_trip_notify_enabled;

DELETE FROM public.wa_templates
 WHERE status = 'draft'
   AND name IN ('driver_pickup_assigned_v1', 'driver_pickup_on_the_way_v1', 'driver_pickup_at_workshop_v1',
                'driver_drop_out_for_delivery_v1', 'driver_drop_delivered_v1');

COMMIT;
