-- Rollback DBL-0259: back to every 3 minutes.
SELECT cron.alter_job(job_id := jobid, schedule := '*/3 * * * *')
  FROM cron.job WHERE jobname = 'insurance-recon-deferred-card-sync-ist';
