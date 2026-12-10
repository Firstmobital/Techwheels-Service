-- Excess cohort + below-DO duplicate signals (claim_status KPI columns).

WITH keys AS (
  SELECT cs.match_key, cs.repair_card_id, cs.mail_do_inr,
         split_part(cs.match_key, '|', 1) AS insurer,
         coalesce(cs.effective_main, 0) AS eff_main,
         coalesce(cs.effective_gst, 0) AS eff_gst,
         coalesce(cs.effective_tds, 0) AS eff_tds,
         coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) + coalesce(cs.effective_tds, 0) AS eff_sum
  FROM public.insurance_recon_claim_status cs
  WHERE public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
    AND coalesce(cs.mail_do_inr, 0) > 0.01
),
excess AS (
  SELECT *, round(eff_sum - mail_do_inr, 2) AS excess
  FROM keys WHERE eff_sum > mail_do_inr + 0.01
),
classified AS (
  SELECT e.*,
    CASE
      WHEN abs(eff_main - 2 * mail_do_inr) <= mail_do_inr * 0.02 THEN 'duplicate_double_main'
      WHEN excess > 0.01 AND eff_tds > 0.01 AND abs(excess - eff_tds) <= 1.0 THEN 'tds_not_net_from_main'
      WHEN eff_gst > 0.01 AND eff_main > mail_do_inr * 0.5 THEN 'main_plus_gst_over_do'
      WHEN eff_sum > mail_do_inr AND eff_sum <= mail_do_inr * 1.5 THEN 'partial_cumulative_genuine'
      WHEN eff_sum > mail_do_inr * 1.5 THEN 'multi_tranche_or_duplicate'
      ELSE 'other'
    END AS pattern
  FROM excess e
),
hidden_dup AS (
  SELECT count(DISTINCT ex.match_key)::int AS keys_with_superseded_excluded
  FROM public.insurance_recon_events ex
  WHERE ex.event_type = 'payment_advisory' AND ex.excluded_from_post
    AND ex.effective_status = 'active'
    AND public.insurance_recon_excluded_payment_superseded_by_postable(ex.match_key, ex.id)
)
SELECT jsonb_build_object(
  'excess_count', (SELECT count(*) FROM excess),
  'by_pattern', (SELECT coalesce(jsonb_object_agg(pattern, cnt), '{}'::jsonb) FROM (
    SELECT pattern, count(*)::int AS cnt FROM classified GROUP BY 1 ORDER BY 1
  ) p),
  'by_insurer_top', (SELECT coalesce(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb) FROM (
    SELECT insurer, count(*)::int AS n FROM classified GROUP BY 1 ORDER BY n DESC LIMIT 12
  ) t),
  'sample_multi_tranche', (SELECT coalesce(jsonb_agg(row_to_json(s)::jsonb), '[]'::jsonb) FROM (
    SELECT match_key, repair_card_id, mail_do_inr, eff_main, eff_gst, eff_tds, excess, pattern
    FROM classified WHERE pattern IN ('multi_tranche_or_duplicate', 'main_plus_gst_over_do')
    ORDER BY excess DESC LIMIT 15
  ) s),
  'superseded_excluded_events', (SELECT keys_with_superseded_excluded FROM hidden_dup),
  'below_do_superseded_pairs', (SELECT count(DISTINCT cs.match_key)::int
    FROM public.insurance_recon_claim_status cs
    WHERE EXISTS (
      SELECT 1 FROM public.insurance_recon_events ex
      WHERE ex.match_key = cs.match_key AND ex.excluded_from_post
        AND public.insurance_recon_excluded_payment_superseded_by_postable(cs.match_key, ex.id)
    )
    AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_gst, 0) + coalesce(cs.effective_tds, 0)
      <= coalesce(cs.mail_do_inr, 0) + 0.05
  )
) AS excess_audit;