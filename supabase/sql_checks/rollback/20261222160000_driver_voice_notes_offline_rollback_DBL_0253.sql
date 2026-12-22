-- Rollback for DBL-0253. Voice note rows are lost (recordings stay in the autodoc bucket).
-- Phones on the new app keep their photos queued until p_captured_at exists again: roll the app back too.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'driver-voice-transcribe-sweep') THEN
      PERFORM cron.unschedule('driver-voice-transcribe-sweep');
    END IF;
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.driver_trip_add_voice_note(bigint, text, numeric, text, bigint, timestamptz);
DROP FUNCTION IF EXISTS public.driver_trip_retry_voice_note(bigint);
DROP FUNCTION IF EXISTS public.driver_voice_note_claim(integer);
DROP FUNCTION IF EXISTS public.driver_voice_note_finish(bigint, text, text, text, text);
DROP FUNCTION IF EXISTS public.driver_voice_transcribe_sweep();
DROP FUNCTION IF EXISTS public.driver_invoke_voice_transcribe();
DROP FUNCTION IF EXISTS public.driver_trip_add_photo(bigint, text, text, text, text, bigint, numeric, numeric, text, text, timestamptz);
DROP FUNCTION IF EXISTS public.driver_trip_device_time(timestamptz);
DROP TABLE IF EXISTS public.driver_trip_voice_notes;

CREATE OR REPLACE FUNCTION public.driver_trip_add_photo(
  p_trip_id bigint,
  p_photo_type text,
  p_storage_path text,
  p_file_name text DEFAULT NULL,
  p_content_type text DEFAULT NULL,
  p_file_size_bytes bigint DEFAULT NULL,
  p_gps_lat numeric DEFAULT NULL,
  p_gps_lng numeric DEFAULT NULL,
  p_drive_url text DEFAULT NULL,
  p_drive_file_id text DEFAULT NULL
)
RETURNS public.driver_trip_photos
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_trip  public.driver_trips;
  v_photo public.driver_trip_photos;
  v_count integer;
BEGIN
  SELECT * INTO v_trip FROM public.driver_trips WHERE id = p_trip_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trip % not found', p_trip_id USING ERRCODE = 'P0002';
  END IF;
  IF NOT ((v_trip.driver_employee_code IS NOT NULL
           AND public.user_has_employee_code(v_trip.driver_employee_code))
          OR public.is_driver_coordinator()) THEN
    RAISE EXCEPTION 'Only the assigned driver can add photos' USING ERRCODE = '42501';
  END IF;
  IF v_trip.status IN ('pending', 'completed', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot add photos to a % trip', v_trip.status USING ERRCODE = '22023';
  END IF;
  IF position('/driver-trips/' || v_trip.id::text || '/' IN p_storage_path) = 0 THEN
    RAISE EXCEPTION 'Photo path must be under {dealer}/driver-trips/%/', v_trip.id USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO v_count FROM public.driver_trip_photos
   WHERE trip_id = v_trip.id AND stage = v_trip.trip_type;
  IF v_count >= 20 THEN
    RAISE EXCEPTION 'Photo limit (20) reached for this trip' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.driver_trip_photos (
    trip_id, dealer_code, stage, photo_type, storage_path, file_name, content_type,
    file_size_bytes, gps_lat, gps_lng, drive_url, drive_file_id)
  VALUES (
    v_trip.id, v_trip.dealer_code, v_trip.trip_type, p_photo_type, p_storage_path, p_file_name,
    p_content_type, p_file_size_bytes, p_gps_lat, p_gps_lng, p_drive_url, p_drive_file_id)
  RETURNING * INTO v_photo;

  PERFORM public.driver_trip_log_event(v_trip, 'photo_added', v_trip.status, v_trip.status,
    p_gps_lat, p_gps_lng, NULL,
    jsonb_build_object('photo_id', v_photo.id, 'photo_type', p_photo_type));
  RETURN v_photo;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.driver_trip_add_photo(bigint, text, text, text, text, bigint, numeric, numeric, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_add_photo(bigint, text, text, text, text, bigint, numeric, numeric, text, text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
