-- Partial-payment overstatement audit (MAIN net-of-TDS vs DO).

WITH keys AS (
  SELECT DISTINCT cs.match_key, cs.repair_card_id, cs.mail_do_inr
  FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key IS NOT NULL
    AND coalesce(cs.mail_do_inr, 0) > 0.01
    AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
),
comp AS (
  SELECT
    k.match_key,
    k.repair_card_id,
    k.mail_do_inr,
    public.sum_insurance_recon_effective_component(k.match_key, 'MAIN') AS eff_main,
    public.sum_insurance_recon_effective_component(k.match_key, 'GST') AS eff_gst,
    public.sum_insurance_recon_effective_component(k.match_key, 'TDS') AS eff_tds
  FROM keys k
),
scored AS (
  SELECT
    c.*,
    round(coalesce(c.eff_main, 0) + coalesce(c.eff_gst, 0) + coalesce(c.eff_tds, 0), 2) AS eff_components_sum,
    round(coalesce(c.mail_do_inr, 0), 2) AS mail_do,
    round(
      coalesce(c.eff_main, 0) + coalesce(c.eff_gst, 0) + coalesce(c.eff_tds, 0)
      - coalesce(c.mail_do_inr, 0),
      2
    ) AS excess_vs_do,
    EXISTS (
      SELECT 1 FROM public.insurance_recon_events e
      WHERE e.match_key = c.match_key AND e.effective_status = 'active'
        AND e.event_type = 'payment_advisory' AND e.excluded_from_post
        AND coalesce(e.tds_inr, 0) > 0.01 AND coalesce(e.net_inr, 0) > 0.01
    ) AS has_excluded_partial_tds
  FROM comp c
)
SELECT jsonb_build_object(
  'overstated_vs_do_gt_01', (
    SELECT count(*) FROM scored WHERE excess_vs_do > 0.01
  ),
  'overstated_exact_tds_match', (
    SELECT count(*) FROM scored
    WHERE excess_vs_do > 0.01
      AND has_excluded_partial_tds
      AND abs(excess_vs_do - coalesce(eff_tds, 0)) <= 0.02
  ),
  'sample_overstated', (
    SELECT coalesce(jsonb_agg(row_to_json(s)::jsonb ORDER BY s.excess_vs_do DESC), '[]'::jsonb)
    FROM (
      SELECT match_key, repair_card_id, mail_do, eff_main, eff_tds, eff_gst, excess_vs_do
      FROM scored
      WHERE excess_vs_do > 0.01
      ORDER BY excess_vs_do DESC
      LIMIT 25
    ) s
  ),
  'posted_since_0181_wrong_pattern', (
    SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb), '[]'::jsonb)
    FROM (
      SELECT s.repair_card_id, cs.match_key, l.component, l.amount, l.created_at
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_settlements s ON s.id = l.settlement_id
      JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = s.repair_card_id
      WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
        AND l.created_at >= '2026-12-10T10:11:00+05:30'
        AND l.created_at >= '2026-12-10T10:11:00+05:30'
      ORDER BY l.created_at DESC
      LIMIT 40
    ) x
  )
) AS dbl_0181_overstatement_audit;