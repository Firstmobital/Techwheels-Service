-- DBL-0277 verification (read-only)
SELECT public.insurance_recon_automation_suspension_revision() AS revision;

SELECT key, value
FROM public.insurance_recon_settings
WHERE key LIKE 'production_automation%'
ORDER BY key;

SELECT public.insurance_recon_production_automation_suspended() AS suspended;

SELECT public.insurance_recon_automation_suspend_status() AS status;

SELECT j.jobname, j.active, j.schedule
FROM cron.job j
WHERE j.jobname LIKE 'insurance-recon%'
ORDER BY 1;

SELECT public.insurance_recon_drain_deferred_card_sync(1, 1000) AS deferred_drain_probe;

SELECT public.insurance_recon_auto_apply_maintenance_sweep(1, 5000) AS maintenance_sweep_probe;