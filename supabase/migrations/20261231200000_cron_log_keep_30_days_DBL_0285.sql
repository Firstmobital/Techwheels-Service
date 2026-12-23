-- DBL-0285: keep 30 days of the background-job log (cron.job_run_details).
-- It had grown to about 8 lakh rows since June because nothing removed old rows.
-- The old rows were first removed by hand in batches on 2026-12-23; this job keeps it that way.
-- Runs daily at 21:17 UTC (02:47 IST). Only run history is removed, no business data.
SELECT cron.schedule(
  'cron-log-cleanup-daily',
  '17 21 * * *',
  $$DELETE FROM cron.job_run_details WHERE start_time < now() - interval '30 days'$$
);
