SELECT jsonb_build_object(
  'do_bridge_revision', public.insurance_recon_do_bridge_revision(),
  'legacy_excess_102_class', (
    SELECT count(*) FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.mail_do_inr, 0) > 0.01
      AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) + coalesce(cs.effective_tds, 0)
        > cs.mail_do_inr + 0.01
  ),
  'advice_bridge_excess_8_class', (
    SELECT count(*) FROM public.insurance_recon_claim_status cs
    WHERE coalesce(cs.mail_do_inr, 0) > 0.01
      AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) > cs.mail_do_inr + 0.05
  ),
  'dry_gap_first_page', public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 200, false, NULL),
  'posted_today_insurance_recon', (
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
  'structural_excess_cards', (
    SELECT count(DISTINCT s.repair_card_id)::int
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
  JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = s.repair_card_id
    WHERE coalesce(s.needs_accounts_review, false)
      AND public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key) > 0.05
  )
) AS implementation_closure;