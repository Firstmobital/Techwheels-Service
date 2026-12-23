-- Rollback DBL-0285: stop the daily clean-up. Deleted log rows cannot be brought back.
SELECT cron.unschedule('cron-log-cleanup-daily');
