-- DBL-0259 check: must be true.
SELECT 'job runs every 15 minutes' AS check_name, count(*) = 1 AS ok FROM cron.job
 WHERE jobname = 'insurance-recon-deferred-card-sync-ist' AND schedule = '*/15 * * * *' AND active;
