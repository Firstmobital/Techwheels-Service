-- DBL-0273 production checks (read-only)

SELECT public.insurance_recon_ingest_timeout_guard_revision() AS rev
WHERE public.insurance_recon_ingest_timeout_guard_revision() = '20261223-dbl-0273';

SELECT schedule, command
FROM cron.job
WHERE jobname IN (
  'insurance-recon-auto-apply-maintenance-ist',
  'insurance-recon-deferred-card-sync-ist'
)
ORDER BY jobname;

SELECT pronargs
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'insurance_recon_auto_apply_post_missing_batch';