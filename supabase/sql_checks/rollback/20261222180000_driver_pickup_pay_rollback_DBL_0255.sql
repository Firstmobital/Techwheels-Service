-- Rollback for DBL-0255. Loses rates, workshop pins, road KM and driver payment requests.
-- Cash Book vouchers already posted stay in the Cash Book.
-- Execution: This file can be run in one go.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'driver-route-distance-sweep') THEN
      PERFORM cron.unschedule('driver-route-distance-sweep');
    END IF;
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_driver_trip_events_pay ON public.driver_trip_events;
DROP TRIGGER IF EXISTS trg_cash_book_entries_driver_payment ON public.cash_book_entries;
DROP FUNCTION IF EXISTS
  public.driver_open_trips(), public.driver_trip_claim(bigint), public.driver_my_pay(date, date),
  public.driver_tracker(text), public.driver_trip_register(date, date, text, text, boolean),
  public.driver_period_summary(text, text), public.driver_trip_set_workshop(bigint, bigint),
  public.driver_trip_set_km(bigint, numeric, text), public.driver_pay_rate_set(numeric),
  public.driver_maps_key_set(text), public.driver_workshop_save(bigint, text, text, numeric, numeric, boolean),
  public.driver_payment_send(bigint[], numeric), public.driver_payment_decide(bigint, boolean, text),
  public.driver_payment_pay(bigint), public.driver_payments_list(text, boolean),
  public.driver_maps_key(), public.driver_route_claim(integer),
  public.driver_route_finish(bigint, integer, text, numeric, text),
  public.driver_workshop_for(text), public.driver_maps_key_ready(), public.driver_invoke_route_distance(),
  public.driver_route_distance_sweep(), public.driver_trip_queue_km(bigint), public.trg_driver_trip_event_pay(),
  public.driver_my_code(), public.driver_trip_money(date, date, text), public.driver_current_rate(),
  public.driver_require_view(), public.driver_trip_for_edit(bigint), public.trg_driver_payment_reversed(),
  public.driver_trip_is_open(public.driver_trips), public.driver_trip_done_at(public.driver_trips),
  public.driver_gps_metres(numeric, numeric, numeric, numeric);
DROP TABLE IF EXISTS public.driver_payment_trips, public.driver_payments, public.driver_pay_rates;
DROP INDEX IF EXISTS public.driver_trips_road_km_queue_idx, public.driver_trips_picked_idx, public.driver_trips_completed_idx;
ALTER TABLE public.driver_trips
  DROP COLUMN IF EXISTS workshop_id, DROP COLUMN IF EXISTS point_lat, DROP COLUMN IF EXISTS point_lng,
  DROP COLUMN IF EXISTS point_source, DROP COLUMN IF EXISTS road_km, DROP COLUMN IF EXISTS road_km_status,
  DROP COLUMN IF EXISTS road_km_error, DROP COLUMN IF EXISTS road_km_attempts,
  DROP COLUMN IF EXISTS road_km_claimed_at, DROP COLUMN IF EXISTS road_km_by;
DROP TABLE IF EXISTS public.driver_workshops;
NOTIFY pgrst, 'reload schema';
COMMIT;
-- The Google key stays in Vault as driver_google_routes_key; delete it there if it is not needed.
