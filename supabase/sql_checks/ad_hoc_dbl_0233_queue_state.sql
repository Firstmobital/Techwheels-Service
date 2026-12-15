SELECT jsonb_build_object(
  'pending', (SELECT count(*) FROM public.psf_revenue_dms_downstream_queue WHERE completed_at IS NULL),
  'completed', (SELECT count(*) FROM public.psf_revenue_dms_downstream_queue WHERE completed_at IS NOT NULL),
  'errors', (SELECT count(*) FROM public.psf_revenue_dms_downstream_queue WHERE completed_at IS NULL AND attempt_count > 0),
  'sample_errors', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('jc', job_card_number, 'attempts', attempt_count, 'err', left(last_error, 120)) ORDER BY requested_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.psf_revenue_dms_downstream_queue WHERE last_error IS NOT NULL LIMIT 5) s
  )
) AS q;