-- Cumulative insurance recon closure: population, dry-run, review queue, golden samples.

SELECT jsonb_build_object(
  'revision_tags', jsonb_build_object(
    '0181', public.insurance_recon_cumulative_partial_payment_revision(),
    '0182', public.insurance_recon_partial_payment_revision(),
    '0183', public.insurance_recon_cumulative_tranche_revision()
  ),
  'population', (
    SELECT jsonb_build_object(
      'legacy_cash_sum_excess', (
        SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE coalesce(cs.mail_do_inr, 0) > 0.01
          AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
          AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) + coalesce(cs.effective_tds, 0)
            > cs.mail_do_inr + 0.01
      ),
      'liability_bridge_main_gst_excess_gt_005', (
        SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE coalesce(cs.mail_do_inr, 0) > 0.01
          AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
          AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) > cs.mail_do_inr + 0.05
      ),
      'rsgl_double_main_class', (
        SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE coalesce(cs.mail_do_inr, 0) > 0.01
          AND split_part(cs.match_key, '|', 1) = 'Royal Sundaram'
          AND abs(coalesce(cs.effective_main, 0) - 2 * cs.mail_do_inr) <= cs.mail_do_inr * 0.02
      ),
      'below_do_superseded_pair_keys', (
        SELECT count(DISTINCT cs.match_key)::int
        FROM public.insurance_recon_claim_status cs
        WHERE EXISTS (
          SELECT 1 FROM public.insurance_recon_events ex
          WHERE ex.match_key = cs.match_key AND ex.excluded_from_post
            AND public.insurance_recon_excluded_payment_superseded_by_postable(cs.match_key, ex.id)
        )
        AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) + coalesce(cs.effective_tds, 0)
          <= coalesce(cs.mail_do_inr, 0) + 0.05
      )
    )
  ),
  'dry_gap_apply_400', public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 400, false),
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
  'golden_card_1627', (
    SELECT jsonb_build_object(
      'main', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'MAIN'),
      'tds', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'TDS'),
      'gst', public.sum_insurance_recon_effective_component('ICICI Lombard|MOT18422616', 'GST'),
      'insurance_due', (SELECT insurance_due_amount FROM public.bodyshop_settlements s
        JOIN public.bodyshop_repair_cards rc ON rc.id = s.repair_card_id WHERE rc.id = 1627 LIMIT 1)
    )
  ),
  'golden_rsgl_624', (
    SELECT jsonb_build_object(
      'main', public.sum_insurance_recon_effective_component('Royal Sundaram|PV01341057', 'MAIN'),
      'tds', public.sum_insurance_recon_effective_component('Royal Sundaram|PV01341057', 'TDS'),
      'mail_do', (SELECT mail_do_inr FROM public.insurance_recon_claim_status
        WHERE match_key = 'Royal Sundaram|PV01341057')
    )
  ),
  'review_queue_liability_excess', (
    SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.bridge_excess DESC), '[]'::jsonb)
    FROM (
      SELECT cs.match_key, cs.repair_card_id, cs.mail_do_inr,
        coalesce(cs.effective_main, 0) AS eff_main,
        coalesce(cs.effective_gst, 0) AS eff_gst,
        round(coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) - cs.mail_do_inr, 2) AS bridge_excess
      FROM public.insurance_recon_claim_status cs
      WHERE coalesce(cs.mail_do_inr, 0) > 0.01
        AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
        AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) > cs.mail_do_inr + 0.05
      ORDER BY bridge_excess DESC
      LIMIT 25
    ) x
  )
) AS closure_verification;