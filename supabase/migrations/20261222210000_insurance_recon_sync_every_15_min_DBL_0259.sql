-- DBL-0259: insurance-recon-deferred-card-sync-ist runs every 15 minutes instead of every 3.
-- Each run takes about a minute and kept the database busy for 20-25 minutes of every hour.
-- Note: insurance_recon_reschedule_deferred_card_sync_cron() still sets 3 minutes if someone calls it.
-- Rollback: supabase/sql_checks/rollback/20261222210000_insurance_recon_sync_every_15_min_rollback_DBL_0259.sql
SELECT cron.alter_job(job_id := jobid, schedule := '*/15 * * * *')
  FROM cron.job WHERE jobname = 'insurance-recon-deferred-card-sync-ist';
