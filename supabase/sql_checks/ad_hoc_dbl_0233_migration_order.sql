SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version >= '20261224100000'
ORDER BY version;

SELECT EXISTS (
  SELECT 1 FROM pg_proc WHERE proname = 'psf_revenue_dms_drain_downstream_queue'
) AS drain_live,
  EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'psf_revenue_dms_downstream_queue'
  ) AS queue_live;