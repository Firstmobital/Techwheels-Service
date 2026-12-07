-- DBL-0171 practical evidence: stale P8 + recon-owned review before/after batch refresh.
-- Run BEFORE deploy (baseline), apply migration, run AFTER on resolved subset.

WITH recon_review AS (
  SELECT count(*)::integer AS n
  FROM public.bodyshop_settlements s
  WHERE s.needs_accounts_review = true
    AND s.accounts_review_flagged_by = 'insurance_recon_auto'
),
stale_p8 AS (
  SELECT count(*)::integer AS n
  FROM public.insurance_recon_managed_exceptions me
  JOIN public.insurance_recon_claim_status cs ON cs.match_key = me.match_key
  WHERE me.status = 'open'
    AND cs.action_code = 'OK'
    AND coalesce(cardinality(cs.exception_codes), 0) = 0
)
SELECT
  (SELECT n FROM recon_review) AS recon_owned_accounts_review,
  (SELECT n FROM stale_p8) AS stale_managed_exceptions_vs_ok_matcher,
  now() AT TIME ZONE 'Asia/Kolkata' AS captured_at_ist;

-- Sample cards eligible for post-fix clear (matcher OK, recon-owned review flag)
SELECT s.repair_card_id,
       cs.match_key,
       cs.action_code,
       cs.exception_codes,
       s.accounts_review_flagged_by
  FROM public.bodyshop_settlements s
  JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = s.repair_card_id
 WHERE s.needs_accounts_review = true
   AND s.accounts_review_flagged_by = 'insurance_recon_auto'
   AND cs.action_code = 'OK'
   AND coalesce(cardinality(cs.exception_codes), 0) = 0
 ORDER BY s.updated_at DESC
 LIMIT 15;