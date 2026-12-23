-- Manual rollback DBL-0270 — restores prior cron cadences; does not restore empty-path auto-apply-on-drain (see 0245).
-- Use only with owner approval.

BEGIN;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'insurance-recon-auto-apply-maintenance-ist';
SELECT public.insurance_recon_reschedule_deferred_card_sync_cron();
-- Reschedule payment-inbox to 30 seconds (legacy):
DO $$
DECLARE v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN RETURN; END IF;
  FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'payment-inbox-sync' LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
  PERFORM cron.schedule('payment-inbox-sync', '30 seconds', $cron$SELECT public.payment_inbox_sync_tick();$cron$);
END $$;
COMMIT;