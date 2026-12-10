-- Post-0187 baseline (same filters as pre-audit)
SELECT count(*) AS claim_keys FROM insurance_recon_claim_status;

WITH pa AS (
  SELECT match_key,
    count(*) FILTER (WHERE NOT excluded_from_post) AS postable_n,
    count(*) FILTER (WHERE excluded_from_post) AS excl_n
  FROM insurance_recon_events
  WHERE event_type = 'payment_advisory' AND effective_status = 'active'
  GROUP BY match_key
)
SELECT
  (SELECT count(*) FROM insurance_recon_claim_status WHERE integrity_flags->>'partial_advisory_authority' = 'true') AS partial_auth,
  (SELECT count(*) FROM pa WHERE postable_n > 0 AND excl_n > 0) AS mixed_pa,
  (SELECT count(*) FROM insurance_recon_claim_status cs JOIN pa ON pa.match_key = cs.match_key
    WHERE pa.postable_n > 0 AND pa.excl_n > 0 AND cs.integrity_flags->>'gst_double_count_risk' = 'true') AS mixed_gst_risk,
  (SELECT count(*) FROM insurance_recon_claim_status WHERE integrity_flags->>'gst_double_count_risk' = 'true') AS gst_risk_total,
  (SELECT count(*) FROM insurance_recon_claim_status cs
    WHERE integrity_flags->>'gst_double_count_risk' = 'true'
      AND public.insurance_recon_integrity_live_matches_cached(cs.match_key)) AS stale_integrity,
  (SELECT count(*) FROM insurance_recon_claim_status WHERE action_code = 'REF_MISSING') AS ref_missing,
  (SELECT count(*) FROM insurance_recon_claim_status cs
    JOIN bodyshop_settlement_lines l ON l.repair_card_id = cs.repair_card_id
    WHERE cs.action_code = 'OK' AND l.component = 'MAIN' AND NOT l.is_reversed
      AND coalesce(nullif(btrim(l.reference), ''), '') = ''
      AND public.insurance_recon_resolve_advice_utr(cs.match_key) IS NOT NULL) AS ok_main_empty_ref;