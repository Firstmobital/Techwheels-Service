-- DBL-0184 financial closure: 102 vs 8 excess (no heavy gap_apply).

WITH keyed AS (
  SELECT cs.match_key, cs.mail_do_inr,
    coalesce(cs.effective_main, 0) AS kpi_main,
    coalesce(cs.effective_gst, 0) AS kpi_gst,
    coalesce(cs.effective_tds, 0) AS kpi_tds,
    split_part(cs.match_key, '|', 1) AS insurer
  FROM public.insurance_recon_claim_status cs
  WHERE coalesce(cs.mail_do_inr, 0) > 0.01
    AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
),
legacy_excess AS (
  SELECT *,
    round(kpi_main + kpi_gst + kpi_tds - mail_do_inr, 2) AS legacy_cash_excess,
    round(kpi_main + kpi_gst - mail_do_inr, 2) AS kpi_main_gst_excess
  FROM keyed
  WHERE kpi_main + kpi_gst + kpi_tds > mail_do_inr + 0.05
),
advice_bridged AS (
  SELECT l.*,
    public.insurance_recon_partial_do_bridge_excess_inr(l.match_key) AS advice_bridge_excess
  FROM legacy_excess l
),
buckets AS (
  SELECT
    count(*)::int AS legacy_cash_gt_do,
    count(*) FILTER (WHERE coalesce(advice_bridge_excess, 0) > 0.05)::int AS advice_main_gst_gt_do,
    count(*) FILTER (WHERE coalesce(advice_bridge_excess, 0) <= 0.05)::int AS legacy_excess_advice_bridge_ok,
    count(*) FILTER (WHERE insurer = 'ICICI Lombard' AND coalesce(advice_bridge_excess, 0) <= 0.05)::int AS icici_legacy_only,
    round(avg(abs(kpi_tds - legacy_cash_excess)) FILTER (
      WHERE insurer = 'ICICI Lombard' AND coalesce(advice_bridge_excess, 0) <= 0.05 AND kpi_tds > 0.01
    ), 2) AS icici_avg_abs_tds_minus_legacy_excess
  FROM advice_bridged
)
SELECT jsonb_build_object(
  'buckets', (SELECT row_to_json(b) FROM buckets b),
  'advice_excess_keys', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'match_key', match_key, 'advice_bridge_excess', advice_bridge_excess, 'legacy_cash_excess', legacy_cash_excess
    ) ORDER BY advice_bridge_excess DESC), '[]'::jsonb)
    FROM advice_bridged WHERE coalesce(advice_bridge_excess, 0) > 0.05
  ),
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
  'outstanding_insurance_book', (
    SELECT jsonb_build_object(
      'total_insurance_due', round(sum(coalesce(s.insurance_due_amount, 0)), 2),
      'cards_with_due', count(*) FILTER (WHERE coalesce(s.insurance_due_amount, 0) > 0.05),
      'total_do_released', round(sum(coalesce(s.do_released_amount, 0)), 2),
      'total_do_amount', round(sum(coalesce(s.do_amount, 0)), 2),
      'book_check_released_plus_due_vs_do', round(
        sum(coalesce(s.do_released_amount, 0) + coalesce(s.insurance_due_amount, 0))
        - sum(coalesce(s.do_amount, 0)), 2)
    )
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
    WHERE coalesce(c.overall_status, 'active') <> 'cancelled' AND coalesce(s.do_amount, 0) > 0.01
  ),
  'golden_1627', (
    SELECT jsonb_build_object(
      'released', s.do_released_amount,
      'do', s.do_amount,
      'insurance_due', s.insurance_due_amount,
      'released_plus_due_minus_do', round(coalesce(s.do_released_amount,0)+coalesce(s.insurance_due_amount,0)-coalesce(s.do_amount,0),2),
      'sync_gaps', (public.sync_bodyshop_insurance_recon_for_card(1627, true, false))->'gaps'
    )
    FROM public.bodyshop_settlements s WHERE s.repair_card_id = 1627 LIMIT 1
  )
) AS financial_proof;