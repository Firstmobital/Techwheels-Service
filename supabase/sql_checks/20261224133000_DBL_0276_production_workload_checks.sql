-- DBL-0276 post-apply checks (read-only)
SELECT public.supabase_production_workload_revision() AS revision;

SELECT EXISTS (
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'payment_inbox_do_list_cache'
) AS do_cache_table;

SELECT refreshed_at, jsonb_array_length(rows) AS row_count
FROM public.payment_inbox_do_list_cache WHERE id = 1;

SELECT EXISTS (
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'nav_badges_cache'
) AS nav_cache_table;

SELECT j.jobname, j.schedule, j.command
FROM cron.job j
WHERE j.jobname IN ('ai-os-runner-tick', 'payment-inbox-sync', 'payment-inbox-recon')
ORDER BY 1;

SELECT indexname FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN ('idx_bodyshop_repair_cards_active_step_floor', 'idx_bodyshop_step_moves_floor_day');