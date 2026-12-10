-- DBL-0186 population + financial safety audit (read-only)

\echo '=== A. Partial-authority population (current) ==='
WITH postable AS (
  SELECT match_key, count(*) AS postable_pa
  FROM insurance_recon_events
  WHERE event_type = 'payment_advisory' AND effective_status = 'active'
    AND NOT coalesce(excluded_from_post, false)
  GROUP BY match_key
),
partial_keys AS (
  SELECT cs.match_key
  FROM insurance_recon_claim_status cs
  LEFT JOIN postable p USING (match_key)
  WHERE coalesce(cs.effective_main, 0) > 0.01
    AND coalesce(p.postable_pa, 0) = 0
)
SELECT
  (SELECT count(*) FROM partial_keys) AS keys_effective_no_postable_pa,
  (SELECT count(*) FROM insurance_recon_claim_status
    WHERE integrity_flags->>'partial_advisory_authority' = 'true') AS partial_authority_stamped,
  (SELECT count(DISTINCT match_key) FROM insurance_recon_events
    WHERE event_type = 'payment_advisory' AND evidence_type = 'Insurer advice'
      AND excluded_from_post AND coalesce(utr, '') <> '' AND payment_component = 'OTHER') AS excluded_insurer_utr_other,
  (SELECT count(*) FROM insurance_recon_claim_status
    WHERE integrity_flags->>'gst_double_count_risk' = 'true'
      AND (integrity_flags->>'advised_total_mismatch_inr')::numeric BETWEEN -50000 AND -1000) AS gst_mismatch_large_negative,
  (SELECT count(*) FROM insurance_recon_claim_status WHERE action_code = 'REF_MISSING') AS ref_missing_now,
  (SELECT count(*) FROM insurance_recon_claim_status WHERE action_code = 'OK') AS action_ok_now;

\echo '=== B. Overlap matrix (deduped populations) ==='
WITH pop_pa AS (
  SELECT match_key FROM insurance_recon_claim_status cs
  WHERE integrity_flags->>'partial_advisory_authority' = 'true'
),
pop_utr AS (
  SELECT DISTINCT match_key FROM insurance_recon_events
  WHERE event_type = 'payment_advisory' AND evidence_type = 'Insurer advice'
    AND excluded_from_post AND coalesce(utr, '') <> '' AND payment_component = 'OTHER'
),
pop_gst AS (
  SELECT match_key FROM insurance_recon_claim_status
  WHERE integrity_flags->>'gst_double_count_risk' = 'true'
),
pop_ref AS (
  SELECT match_key FROM insurance_recon_claim_status WHERE action_code = 'REF_MISSING'
)
SELECT
  (SELECT count(*) FROM pop_pa) AS partial_authority_only_base,
  (SELECT count(*) FROM pop_pa p INNER JOIN pop_utr u USING (match_key)) AS partial_and_utr_other,
  (SELECT count(*) FROM pop_pa p INNER JOIN pop_ref r USING (match_key)) AS partial_and_ref_missing,
  (SELECT count(*) FROM pop_gst g WHERE NOT EXISTS (SELECT 1 FROM pop_pa p WHERE p.match_key = g.match_key)) AS gst_risk_without_partial_authority;

\echo '=== C. Batch/bank must never be partial-validated ==='
SELECT count(*) AS batch_partial_violations
FROM insurance_recon_events e
WHERE e.event_type = 'payment_advisory'
  AND coalesce(e.excluded_from_post, false)
  AND lower(coalesce(e.evidence_type, '')) IN ('batch control', 'bank advice only')
  AND public.insurance_recon_event_partial_validated_financial(e.id);

\echo '=== D. Mixed postable + partial on same key ==='
WITH per_key AS (
  SELECT
    e.match_key,
    count(*) FILTER (WHERE NOT coalesce(e.excluded_from_post, false)) AS postable_n,
    count(*) FILTER (WHERE coalesce(e.excluded_from_post, false)) AS excluded_n,
    coalesce(sum(e.net_inr) FILTER (WHERE NOT coalesce(e.excluded_from_post, false)), 0) AS postable_net_sum
  FROM insurance_recon_events e
  WHERE e.event_type = 'payment_advisory' AND e.effective_status = 'active'
  GROUP BY e.match_key
)
SELECT
  count(*) FILTER (WHERE postable_n > 0 AND excluded_n > 0) AS keys_mixed_pa,
  count(*) FILTER (
    WHERE postable_n > 0 AND excluded_n > 0
      AND EXISTS (
        SELECT 1 FROM insurance_recon_claim_status cs
        WHERE cs.match_key = per_key.match_key
          AND cs.integrity_flags->>'gst_double_count_risk' = 'true'
      )
  ) AS mixed_with_gst_risk
FROM per_key;

\echo '=== E. Excluded DO fallback (mail_do) ==='
SELECT count(*) AS keys_mail_do_from_excluded_only
FROM (
  SELECT cs.match_key
  FROM insurance_recon_claim_status cs
  WHERE coalesce(cs.mail_do_inr, 0) > 0.01
    AND NOT EXISTS (
      SELECT 1 FROM insurance_recon_events e
      WHERE e.match_key = cs.match_key AND e.event_type = 'insurance_do'
        AND e.effective_status = 'active' AND NOT coalesce(e.excluded_from_post, false)
        AND coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr, 0) > 0.01
    )
    AND EXISTS (
      SELECT 1 FROM insurance_recon_events e
      WHERE e.match_key = cs.match_key AND e.event_type = 'insurance_do'
        AND e.effective_status = 'active' AND coalesce(e.excluded_from_post, false)
        AND coalesce(e.net_inr, 0) > 0.01
    )
) x;

\echo '=== F. Integrity not self-trivial: partial keys with independent postable net ==='
SELECT count(*) AS partial_keys_with_postable_net_gt_zero
FROM insurance_recon_claim_status cs
WHERE cs.integrity_flags->>'partial_advisory_authority' = 'true'
  AND EXISTS (
    SELECT 1 FROM insurance_recon_events e
    WHERE e.match_key = cs.match_key AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active' AND NOT coalesce(e.excluded_from_post, false)
      AND coalesce(e.net_inr, 0) > 0.01
  );

\echo '=== G. Insurer-wise partial authority ==='
SELECT split_part(cs.match_key, '|', 1) AS insurer, count(*) AS partial_authority_keys
FROM insurance_recon_claim_status cs
WHERE cs.integrity_flags->>'partial_advisory_authority' = 'true'
GROUP BY 1
ORDER BY count(*) DESC;

\echo '=== H. Reference Tata AIG|TP20044608 ==='
SELECT cs.match_key, cs.repair_card_id, cs.mail_do_inr, cs.internal_do_inr,
  cs.effective_main, cs.effective_gst, cs.effective_tds, cs.effective_liability_inr,
  cs.action_code, cs.exception_codes, cs.suggested_reference,
  cs.integrity_flags->>'partial_advisory_authority' AS partial_auth,
  cs.integrity_flags->>'gst_component_unresolved' AS gst_unresolved,
  cs.integrity_flags->>'gst_double_count_risk' AS gst_double_count
FROM insurance_recon_claim_status cs
WHERE cs.match_key = 'Tata AIG|TP20044608';

SELECT e.id, e.excluded_from_post, left(e.payload::text, 80) AS payload_prefix
FROM insurance_recon_events e WHERE e.id = 3232;

SELECT component, amount, reference, is_reversed
FROM bodyshop_settlement_lines
WHERE repair_card_id = 1714 AND party = 'insurance'
ORDER BY id;

\echo '=== I. Idempotency probe (refresh x2 golden key) ==='
SELECT public.refresh_insurance_recon_match('Tata AIG|TP20044608');
SELECT public.refresh_insurance_recon_match('Tata AIG|TP20044608');
SELECT match_key, action_code, effective_main, suggested_reference,
  integrity_flags->>'partial_advisory_authority' AS partial_auth
FROM insurance_recon_claim_status WHERE match_key = 'Tata AIG|TP20044608';