-- DBL-0271 — Stagger heavy minute-level pg_cron workers to reduce same-minute connection spikes.
-- Preserves throughput: each job still runs ~every 2 minutes on alternating minute phases.

BEGIN;

CREATE OR REPLACE FUNCTION public.supabase_reschedule_heavy_minute_workers_dbl_0271()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — skip minute worker stagger';
    RETURN;
  END IF;

  FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'all-service-history-sync-queue-worker' LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
  PERFORM cron.schedule(
    'all-service-history-sync-queue-worker',
    '1-59/2 * * * *',
    $cron$select public.process_all_service_history_sync_queue(50);$cron$
  );

  FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'psf-import-queue-worker-v1' LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
  PERFORM cron.schedule(
    'psf-import-queue-worker-v1',
    '0-58/2 * * * *',
    $cron$select public.process_next_psf_import_run();$cron$
  );
END;
$$;

SELECT public.supabase_reschedule_heavy_minute_workers_dbl_0271();

COMMIT;