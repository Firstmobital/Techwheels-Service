SELECT jsonb_build_object(
  'events', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'event_type', e.event_type, 'excluded', e.excluded_from_post,
      'net', e.net_inr, 'gst', e.gst_inr, 'tds', e.tds_inr,
      'payment_component', e.payment_component, 'effective_status', e.effective_status
    ) ORDER BY e.id), '[]'::jsonb)
    FROM public.insurance_recon_events e
    WHERE e.match_key = 'ICICI Lombard|MOT18422616'
  ),
  'partial_main', public.sum_insurance_recon_partial_advisory_component('ICICI Lombard|MOT18422616', 'MAIN'),
  'finalize_revision', public.insurance_recon_cumulative_tranche_revision()
) AS ev;