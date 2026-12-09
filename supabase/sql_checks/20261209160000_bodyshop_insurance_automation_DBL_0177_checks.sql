-- DBL-0177 closure checks (read-only). Run after apply + optional sync backfill live.

SELECT 'insurance_recon_resolve_advice_utr' AS fn,
  to_regprocedure('public.insurance_recon_resolve_advice_utr(text)') IS NOT NULL AS ok;

SELECT 'match_key_canonical_ingest' AS setting,
  value
FROM public.insurance_recon_settings
WHERE key = 'match_key_canonical_ingest';

WITH linked AS (
  SELECT cs.*
  FROM public.insurance_recon_claim_status cs
  WHERE cs.repair_card_id IS NOT NULL
    AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
)
SELECT 'action_code_counts_linked_validated' AS report,
  action_code,
  count(*) AS n
FROM linked
GROUP BY action_code
ORDER BY n DESC;

SELECT 'multi_match_key_cards' AS report,
  count(*) AS card_count
FROM (
  SELECT repair_card_id, count(DISTINCT match_key) AS k
  FROM public.insurance_recon_claim_status
  WHERE repair_card_id IS NOT NULL
  GROUP BY repair_card_id
  HAVING count(DISTINCT match_key) > 1
) s;

SELECT 'no_card_open' AS report,
  count(*) AS n
FROM public.insurance_recon_claim_status
WHERE action_code = 'NO_CARD';

SELECT 'ref_missing_open' AS report,
  count(*) AS n
FROM public.insurance_recon_claim_status
WHERE action_code = 'REF_MISSING'
   OR 'REF_MISSING' = ANY (coalesce(exception_codes, '{}'::text[]));