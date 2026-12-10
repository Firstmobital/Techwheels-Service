-- Read-only mixed-advisory + integrity audit (post DBL-0186)
\set ON_ERROR_STOP on

\echo '=== POPULATION BASE CTEs ==='
DROP TABLE IF EXISTS tmp_recon_audit_keys;
CREATE TEMP TABLE tmp_recon_audit_keys AS
SELECT
  cs.match_key,
  split_part(cs.match_key, '|', 1) AS insurer,
  cs.repair_card_id,
  cs.action_code,
  cs.exception_codes,
  cs.effective_main,
  cs.effective_gst,
  cs.effective_tds,
  cs.effective_liability_inr,
  cs.mail_do_inr,
  cs.internal_do_inr,
  cs.suggested_reference,
  coalesce((cs.integrity_flags->>'gst_double_count_risk')::boolean, false) AS gst_risk,
  coalesce((cs.integrity_flags->>'partial_advisory_authority')::boolean, false) AS partial_auth,
  coalesce((cs.integrity_flags->>'p2_tranche_split')::boolean, false) AS p2_tranche_split,
  coalesce((cs.integrity_flags->>'gst_payment_unknown')::boolean, false) AS gst_payment_unknown,
  coalesce((cs.integrity_flags->>'gst_component_unresolved')::boolean, false) AS gst_component_unresolved,
  (cs.integrity_flags->>'advised_total_mismatch_inr')::numeric AS stored_mismatch_inr,
  cs.integrity_flags
FROM insurance_recon_claim_status cs;

CREATE INDEX ON tmp_recon_audit_keys (match_key);

DROP TABLE IF EXISTS tmp_recon_pa_stats;
CREATE TEMP TABLE tmp_recon_pa_stats AS
SELECT
  e.match_key,
  count(*) FILTER (WHERE NOT coalesce(e.excluded_from_post, false)) AS postable_pa_n,
  count(*) FILTER (WHERE coalesce(e.excluded_from_post, false)) AS excluded_pa_n,
  coalesce(sum(e.net_inr) FILTER (WHERE NOT coalesce(e.excluded_from_post, false)), 0) AS postable_net_sum,
  coalesce(sum(e.gst_inr) FILTER (WHERE NOT coalesce(e.excluded_from_post, false)), 0) AS postable_gst_sum,
  coalesce(sum(e.tds_inr) FILTER (WHERE NOT coalesce(e.excluded_from_post, false)), 0) AS postable_tds_sum,
  count(*) FILTER (WHERE coalesce(e.excluded_from_post, false)
    AND public.insurance_recon_event_partial_validated_financial(e.id)) AS excluded_partial_valid_n
FROM insurance_recon_events e
WHERE e.event_type = 'payment_advisory' AND e.effective_status = 'active'
GROUP BY e.match_key;

DROP TABLE IF EXISTS tmp_recon_integrity_recalc;
CREATE TEMP TABLE tmp_recon_integrity_recalc AS
SELECT
  k.match_key,
  public.insurance_recon_advised_net_inr_for_integrity(k.match_key) AS compare_net,
  coalesce(k.effective_main, 0) + coalesce(k.effective_gst, 0) AS eff_total,
  coalesce(public.sum_insurance_recon_partial_advisory_component(k.match_key, 'MAIN'), 0) AS partial_main,
  coalesce(public.sum_insurance_recon_partial_advisory_component(k.match_key, 'GST'), 0) AS partial_gst,
  public.insurance_recon_resolve_advice_utr(k.match_key) AS resolved_utr
FROM tmp_recon_audit_keys k;

DROP TABLE IF EXISTS tmp_recon_posted;
CREATE TEMP TABLE tmp_recon_posted AS
SELECT
  k.match_key,
  coalesce(sum(l.amount) FILTER (WHERE l.component = 'MAIN' AND NOT l.is_reversed), 0) AS posted_main,
  coalesce(sum(l.amount) FILTER (WHERE l.component = 'GST' AND NOT l.is_reversed), 0) AS posted_gst,
  coalesce(sum(l.amount) FILTER (WHERE l.component = 'TDS' AND NOT l.is_reversed), 0) AS posted_tds,
  bool_or(nullif(btrim(l.reference), '') IS NOT NULL) AS any_ledger_ref
FROM tmp_recon_audit_keys k
JOIN bodyshop_settlement_lines l ON l.repair_card_id = k.repair_card_id AND l.party = 'insurance'
WHERE k.repair_card_id IS NOT NULL
GROUP BY k.match_key;

\echo '=== 1. DEDUPLICATED POPULATION TOTALS ==='
SELECT
  (SELECT count(*) FROM tmp_recon_audit_keys WHERE partial_auth) AS partial_authority_119_scope,
  (SELECT count(*) FROM tmp_recon_pa_stats WHERE postable_pa_n > 0 AND excluded_pa_n > 0) AS mixed_postable_excluded_pa,
  (SELECT count(*) FROM tmp_recon_audit_keys k
    JOIN tmp_recon_pa_stats p ON p.match_key = k.match_key
    WHERE p.postable_pa_n > 0 AND p.excluded_pa_n > 0 AND k.gst_risk) AS mixed_with_gst_risk,
  (SELECT count(*) FROM tmp_recon_audit_keys WHERE gst_risk AND NOT partial_auth) AS gst_risk_without_partial,
  (SELECT count(*) FROM tmp_recon_audit_keys WHERE gst_risk
    AND coalesce(stored_mismatch_inr, 0) BETWEEN -50000 AND -1000) AS gst_risk_mismatch_neg_1k_to_50k,
  (SELECT count(*) FROM tmp_recon_audit_keys WHERE action_code = 'REF_MISSING') AS ref_missing,
  (SELECT count(*) FROM tmp_recon_audit_keys k
    WHERE coalesce(k.mail_do_inr, 0) > 0.01
      AND NOT EXISTS (
        SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
          AND e.effective_status = 'active' AND NOT coalesce(e.excluded_from_post, false)
          AND coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr, 0) > 0.01
      )
      AND EXISTS (
        SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
          AND e.effective_status = 'active' AND coalesce(e.excluded_from_post, false)
          AND coalesce(e.net_inr, 0) > 0.01
      )) AS excluded_only_do_mail_do;

\echo '=== 2. UNION DISTINCT affected keys (any audit flag population) ==='
WITH pops AS (
  SELECT match_key, 'partial_auth' AS pop FROM tmp_recon_audit_keys WHERE partial_auth
  UNION SELECT match_key, 'mixed_pa' FROM tmp_recon_pa_stats WHERE postable_pa_n > 0 AND excluded_pa_n > 0
  UNION SELECT match_key, 'gst_risk_no_partial' FROM tmp_recon_audit_keys WHERE gst_risk AND NOT partial_auth
  UNION SELECT match_key, 'ref_missing' FROM tmp_recon_audit_keys WHERE action_code = 'REF_MISSING'
  UNION SELECT match_key, 'excluded_only_do' FROM tmp_recon_audit_keys k
    WHERE coalesce(k.mail_do_inr, 0) > 0.01
      AND NOT EXISTS (
        SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
          AND NOT coalesce(e.excluded_from_post, false)
          AND coalesce(e.net_inr, 0) > 0.01
      )
      AND EXISTS (
        SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
          AND coalesce(e.excluded_from_post, false) AND coalesce(e.net_inr, 0) > 0.01
      )
)
SELECT count(DISTINCT match_key) AS union_distinct_keys,
       count(*) AS union_rows_with_duplicates
FROM pops;

\echo '=== 3. GST RISK CLASSIFICATION (all gst_risk keys) ==='
DROP TABLE IF EXISTS tmp_gst_risk_class;
CREATE TEMP TABLE tmp_gst_risk_class AS
SELECT
  k.match_key,
  k.insurer,
  k.repair_card_id,
  k.partial_auth,
  k.p2_tranche_split,
  k.gst_payment_unknown,
  k.gst_component_unresolved,
  k.stored_mismatch_inr,
  k.effective_main,
  k.effective_gst,
  k.effective_tds,
  p.postable_pa_n,
  p.excluded_pa_n,
  p.postable_net_sum,
  p.excluded_partial_valid_n,
  r.compare_net,
  r.eff_total,
  r.partial_main,
  abs(coalesce(r.compare_net, 0) - coalesce(r.eff_total, 0)) AS abs_compare_gap,
  CASE
    WHEN k.partial_auth THEN 'stale_partial_with_risk'
    WHEN p.postable_pa_n > 0 AND p.excluded_pa_n > 0 AND p.excluded_partial_valid_n > 0
      AND p.postable_net_sum > 0.01 AND r.partial_main > 0.01
      THEN 'mixed_advisory_compare_uses_postable_only'
    WHEN p.postable_pa_n > 0 AND coalesce(k.effective_gst, 0) > 0.01
      AND abs(p.postable_net_sum - coalesce(k.effective_gst, 0)) <= 2.00
      AND abs(coalesce(r.compare_net, 0) - coalesce(k.effective_gst, 0)) <= 2.00
      THEN 'p2_gst_tranche_net_vs_eff_components'
    WHEN k.gst_payment_unknown OR k.gst_component_unresolved
      THEN 'gst_semantics_unresolved'
    WHEN 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (k.exception_codes)
      THEN 'duplicate_financial_evidence'
    WHEN coalesce(k.effective_main, 0) > 0.01 AND p.postable_pa_n = 0 AND r.partial_main <= 0.01
      AND NOT EXISTS (SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = k.match_key AND e.event_type = 'payment_advisory' AND NOT e.excluded_from_post)
      THEN 'effective_without_postable_pa_engine_path'
    WHEN abs(coalesce(r.compare_net, 0) - coalesce(r.eff_total, 0)) <= 0.05
      THEN 'stale_integrity_flag_refresh_needed'
    WHEN coalesce(k.effective_gst, 0) > 0.01
      AND coalesce(k.effective_main, 0) + coalesce(k.effective_gst, 0) > coalesce(k.mail_do_inr, k.internal_do_inr, 0) + 1
      THEN 'genuine_advice_exceeds_do_liability'
    ELSE 'genuine_advised_total_discrepancy'
  END AS risk_class
FROM tmp_recon_audit_keys k
LEFT JOIN tmp_recon_pa_stats p ON p.match_key = k.match_key
LEFT JOIN tmp_recon_integrity_recalc r ON r.match_key = k.match_key
WHERE k.gst_risk;

SELECT risk_class, count(*) AS keys,
  round(sum(abs(coalesce(stored_mismatch_inr, 0)))::numeric, 2) AS sum_abs_stored_mismatch
FROM tmp_gst_risk_class
GROUP BY risk_class
ORDER BY keys DESC;

\echo '=== 4. 236 vs 267 mismatch reconcile (identical filter) ==='
SELECT count(*) AS mismatch_neg_1k_to_50k_current
FROM tmp_recon_audit_keys
WHERE gst_risk AND coalesce(stored_mismatch_inr, 0) BETWEEN -50000 AND -1000;

SELECT count(*) AS mismatch_exact_minus_eff_main_pattern
FROM tmp_recon_audit_keys
WHERE gst_risk AND coalesce(stored_mismatch_inr, 0) < -0.05
  AND abs(coalesce(stored_mismatch_inr, 0) + coalesce(effective_main, 0)) <= 0.10;

\echo '=== 5. Mixed PA: recomputed gap vs flag ==='
SELECT
  count(*) FILTER (WHERE abs_compare_gap <= 0.05) AS mixed_should_clear_if_refreshed,
  count(*) FILTER (WHERE abs_compare_gap > 0.05) AS mixed_true_integrity_gap,
  round(sum(abs(coalesce(stored_mismatch_inr, 0))) FILTER (WHERE abs_compare_gap > 0.05)::numeric, 2) AS exposure_inr
FROM tmp_gst_risk_class
WHERE risk_class = 'mixed_advisory_compare_uses_postable_only';

\echo '=== 6. REF_MISSING classification ==='
SELECT
  CASE
    WHEN public.insurance_recon_resolve_advice_utr(k.match_key) IS NOT NULL
      AND (po.posted_main > 0.01 OR po.posted_gst > 0.01)
      AND coalesce(po.any_ledger_ref, false) = false
      THEN 'source_utr_present_ledger_ref_empty'
    WHEN public.insurance_recon_resolve_advice_utr(k.match_key) IS NULL
      AND EXISTS (
        SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = k.match_key AND e.event_type = 'payment_advisory'
          AND coalesce(e.excluded_from_post, false)
          AND nullif(btrim(coalesce(e.utr, e.payload->>'utr', '')), '') IS NOT NULL
      )
      THEN 'utr_on_excluded_not_resolved_pre0186_pattern'
    WHEN public.insurance_recon_resolve_advice_utr(k.match_key) IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = k.match_key AND e.event_type = 'payment_advisory'
          AND nullif(btrim(coalesce(e.utr, e.payload->>'utr', '')), '') IS NOT NULL
      )
      THEN 'no_utr_in_any_advisory'
    WHEN po.posted_main < 0.01 AND k.effective_main > 0.01 THEN 'post_missing_with_ref_rule'
    ELSE 'other_ref_missing'
  END AS ref_class,
  count(*) AS keys
FROM tmp_recon_audit_keys k
LEFT JOIN tmp_recon_posted po ON po.match_key = k.match_key
WHERE k.action_code = 'REF_MISSING'
GROUP BY 1
ORDER BY keys DESC;

\echo '=== 7. Excluded-only DO keys (detail sample) ==='
SELECT k.match_key, k.insurer, k.repair_card_id, k.mail_do_inr, k.internal_do_inr,
  k.effective_main, k.action_code,
  (SELECT e.id FROM insurance_recon_events e
   WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
   ORDER BY CASE WHEN coalesce(e.excluded_from_post, false) THEN 1 ELSE 0 END, e.id DESC LIMIT 1) AS do_event_id,
  (SELECT e.excluded_from_post FROM insurance_recon_events e
   WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
   ORDER BY e.ingested_at DESC LIMIT 1) AS do_excluded
FROM tmp_recon_audit_keys k
WHERE coalesce(k.mail_do_inr, 0) > 0.01
  AND NOT EXISTS (
    SELECT 1 FROM insurance_recon_events e
    WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
      AND NOT coalesce(e.excluded_from_post, false) AND coalesce(e.net_inr, 0) > 0.01
  )
  AND EXISTS (
    SELECT 1 FROM insurance_recon_events e
    WHERE e.match_key = k.match_key AND e.event_type = 'insurance_do'
      AND coalesce(e.excluded_from_post, false) AND coalesce(e.net_inr, 0) > 0.01
  )
ORDER BY k.insurer, k.match_key
LIMIT 25;

\echo '=== 8. Insurer-wise gst_risk class (top classes) ==='
SELECT insurer, risk_class, count(*) AS keys
FROM tmp_gst_risk_class
GROUP BY insurer, risk_class
HAVING count(*) >= 3
ORDER BY insurer, keys DESC;

\echo '=== 9. Integrity independence: compare_net uses postable OR partial path ==='
SELECT
  count(*) FILTER (WHERE gst_risk AND abs_compare_gap > 0.05
    AND compare_net = eff_total) AS impossible_self_match_with_risk,
  count(*) FILTER (WHERE gst_risk AND partial_auth) AS partial_auth_still_risk
FROM tmp_gst_risk_class g
JOIN tmp_recon_integrity_recalc r USING (match_key);