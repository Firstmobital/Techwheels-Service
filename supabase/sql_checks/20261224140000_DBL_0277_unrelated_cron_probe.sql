SELECT j.jobname, j.active, j.schedule
FROM cron.job j
WHERE j.jobname IN ('payment-inbox-sync', 'ai-os-runner-tick')
ORDER BY 1;