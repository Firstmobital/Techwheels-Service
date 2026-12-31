-- Rollback for DBL-0364: Weekly automatic discovery of new insurance company email IDs from Gmail inbox.

BEGIN;

DO $$
DECLARE
  v_jobid bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'insurer-email-weekly-sync' LOOP
      PERFORM cron.unschedule(v_jobid);
    END LOOP;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.review_insurance_email_discovery(bigint, text);
DROP FUNCTION IF EXISTS public.sync_insurance_company_emails_from_inbox(integer, boolean);
DROP TABLE IF EXISTS public.settings_insurance_email_discoveries;
DELETE FROM public.insurance_recon_settings WHERE key IN ('insurer_email_sync_weekly', 'insurer_email_sync_weekly_last');

COMMIT;
