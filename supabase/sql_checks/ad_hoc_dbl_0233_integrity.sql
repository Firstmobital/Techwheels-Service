SELECT jsonb_build_object(
  'duplicate_canonical_keys', (
    SELECT count(*)::int FROM (
      SELECT 1 FROM public.psf_revenue_dms
      GROUP BY location, portal, job_card_number, invoice_date
      HAVING count(*) > 1
    ) d
  ),
  'queue_pending', (SELECT count(*)::int FROM public.psf_revenue_dms_downstream_queue WHERE completed_at IS NULL),
  'queue_completed', (SELECT count(*)::int FROM public.psf_revenue_dms_downstream_queue WHERE completed_at IS NOT NULL),
  'migrations_251xxx', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('version', version, 'name', name) ORDER BY version), '[]'::jsonb)
    FROM supabase_migrations.schema_migrations
    WHERE version >= '20261225100000' AND version <= '20261225150000'
  )
) AS integrity;