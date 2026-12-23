-- Checks for DBL-0285 (read-only)
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
SELECT 'daily clean-up scheduled and on' AS check_name, count(*) = 1 AS ok
  FROM cron.job WHERE jobname = 'cron-log-cleanup-daily' AND active AND schedule = '17 21 * * *'
UNION ALL
SELECT 'nothing older than 31 days', count(*) = 0
  FROM cron.job_run_details WHERE start_time < now() - interval '31 days';
