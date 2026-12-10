SELECT jsonb_build_object(
  'insurance_do_component_today', (
    SELECT jsonb_build_object(
      'line_count', count(*)::int,
      'main_inr', round(sum(CASE WHEN l.component = 'MAIN' THEN l.amount ELSE 0 END), 2),
      'gst_inr', round(sum(CASE WHEN l.component = 'GST' THEN l.amount ELSE 0 END), 2),
      'tds_inr', round(sum(CASE WHEN l.component = 'TDS' THEN l.amount ELSE 0 END), 2)
    )
    FROM public.bodyshop_settlement_lines l
  JOIN public.bodyshop_settlements s ON s.id = l.settlement_id
    WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
      AND l.created_at >= '2026-12-10T00:00:00+05:30'
      AND coalesce(s.updated_by, '') ILIKE '%insurance-recon%'
  ),
  'live_apply_no_refresh', public.sync_bodyshop_insurance_recon_validated_gap_apply(false, true, 100, false)
) AS closure_batch;