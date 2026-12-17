SELECT jsonb_build_object(
  'rows_dec14', (SELECT count(*) FROM public.psf_revenue_dms WHERE invoice_date = '2026-12-14'),
  'rows_dec13', (SELECT count(*) FROM public.psf_revenue_dms WHERE invoice_date = '2026-12-13'),
  'queue_pending', (SELECT count(*) FROM public.psf_revenue_dms_downstream_queue WHERE completed_at IS NULL),
  'cron_scheduled', EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'psf-revenue-dms-downstream-drain-ist')
) AS prod_state;