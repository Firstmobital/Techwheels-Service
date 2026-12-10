-- Classify DO-excess keys by pattern (production read-only).

WITH keys AS (
  SELECT cs.match_key, cs.repair_card_id, cs.mail_do_inr,
         split_part(cs.match_key, '|', 1) AS insurer,
         public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') AS eff_main,
         public.sum_insurance_recon_effective_component(cs.match_key, 'GST') AS eff_gst,
         public.sum_insurance_recon_effective_component(cs.match_key, 'TDS') AS eff_tds,
         public.sum_insurance_recon_partial_advisory_component(cs.match_key, 'MAIN') AS part_main,
         public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')
           - public.sum_insurance_recon_partial_advisory_component(cs.match_key, 'MAIN') AS core_main
  FROM insurance_recon_claim_status cs
  WHERE coalesce(cs.mail_do_inr, 0) > 0.01
    AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
),
scored AS (
  SELECT k.*,
         round(coalesce(eff_main,0)+coalesce(eff_gst,0)+coalesce(eff_tds,0) - mail_do_inr, 2) AS excess,
         CASE
           WHEN mail_do_inr > 0.01 AND abs(coalesce(eff_main,0) - 2*mail_do_inr) <= mail_do_inr * 0.02 THEN 'main_double_do'
           WHEN coalesce(part_main,0) > 0.01 AND coalesce(core_main,0) > 0.01
             AND abs(coalesce(part_main,0) - coalesce(core_main,0)) <= 0.02 THEN 'partial_equals_core_duplicate'
           WHEN round(coalesce(eff_main,0)+coalesce(eff_gst,0)+coalesce(eff_tds,0) - mail_do_inr, 2) > 0.01
             AND coalesce(eff_tds,0) > 0.01
             AND abs(
               round(coalesce(eff_main,0)+coalesce(eff_gst,0)+coalesce(eff_tds,0) - mail_do_inr, 2)
               - coalesce(eff_tds,0)
             ) <= 0.05 THEN 'tds_bridge_excess'
           ELSE 'other_excess'
         END AS pattern
  FROM keys k
  WHERE coalesce(eff_main,0)+coalesce(eff_gst,0)+coalesce(eff_tds,0) > mail_do_inr + 0.01
)
SELECT jsonb_build_object(
  'total_excess_keys', (SELECT count(*) FROM scored),
  'by_pattern', (SELECT coalesce(jsonb_object_agg(pattern, cnt), '{}'::jsonb) FROM (
    SELECT pattern, count(*)::int AS cnt FROM scored GROUP BY 1 ORDER BY 1
  ) x),
  'by_insurer_main_double', (SELECT coalesce(jsonb_object_agg(insurer, cnt), '{}'::jsonb) FROM (
    SELECT insurer, count(*)::int AS cnt FROM scored WHERE pattern = 'main_double_do' GROUP BY 1 ORDER BY cnt DESC LIMIT 15
  ) y),
  'partial_equals_core_count', (SELECT count(*) FROM scored WHERE pattern = 'partial_equals_core_duplicate'),
  'hidden_dup_below_do', (SELECT count(*) FROM (
    SELECT cs.match_key
    FROM insurance_recon_claim_status cs
    WHERE public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND public.sum_insurance_recon_partial_advisory_component(cs.match_key, 'MAIN') > 0.01
      AND (
        SELECT coalesce(sum(CASE WHEN NOT e.excluded_from_post AND e.event_type = 'payment_advisory'
          THEN coalesce(e.net_advised_inr, e.net_inr) ELSE 0 END), 0)
        FROM insurance_recon_events e
        WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
      ) > 0.01
      AND abs(
        public.sum_insurance_recon_partial_advisory_component(cs.match_key, 'MAIN')
        - (
          SELECT coalesce(sum(CASE WHEN NOT e.excluded_from_post AND e.event_type = 'payment_advisory'
            THEN coalesce(public.insurance_recon_p2_event_main_inr(
              NULL, e.net_inr, e.net_advised_inr, e.gst_inr, false
            ), coalesce(e.net_advised_inr, e.net_inr), 0) ELSE 0 END), 0)
          FROM insurance_recon_events e
          WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
        )
      ) <= 0.02
      AND coalesce(cs.mail_do_inr, 0) >= coalesce(
        public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0
      ) - 0.05
  ) z)
) AS cumulative_population_classify;