\set ON_ERROR_STOP on

\echo '=== DBL-0192 function presence ==='
SELECT EXISTS (
  SELECT 1 FROM pg_proc WHERE proname = 'insurance_recon_claim_intimation_is_placeholder'
) AS placeholder_fn;
SELECT EXISTS (
  SELECT 1 FROM pg_proc WHERE proname = 'insurance_recon_insurer_identity_compatible'
) AS insurer_identity_fn;

\echo '=== Placeholder semantics ==='
SELECT
  public.insurance_recon_claim_intimation_is_placeholder('By mail') AS by_mail,
  public.insurance_recon_claim_intimation_is_placeholder('MOT17728847') AS real_claim,
  public.insurance_recon_repair_card_claim_compatible(
    (SELECT id FROM bodyshop_repair_cards WHERE claim_intimation_no = 'By mail' LIMIT 1),
    '1404063126C050073001'
  ) AS placeholder_compatible;

\echo '=== United India insurer identity (no raw equality required) ==='
SELECT public.insurance_recon_insurer_identity_compatible(
  'United India',
  'UNITED INDIA INSURANCE CO.LTD C/O M/S AU SMALL FINANCE BANK LTD',
  'UNITED INDIA INSURANCE CO.LTD C/O M/S AU SMALL FINANCE BANK LTD'
) AS ui_compatible;

\echo '=== Regression: United India payment advice keys ==='
SELECT cs.match_key, cs.repair_card_id, cs.action_code
FROM insurance_recon_claim_status cs
WHERE cs.match_key IN (
  'United India|1404063126C050073001',
  'United India|1414013126C050066001',
  'United India|2230003125C065644001'
);

\echo '=== Same-claim defects (expect linked when unique) ==='
SELECT cs.match_key, cs.repair_card_id, cs.action_code
FROM insurance_recon_claim_status cs
WHERE cs.match_key IN (
  'ICICI Lombard|MOT17728847',
  'Tata AIG|TP20031970',
  'Magma General Insurance|C1274114103600'
);

\echo '=== Negative: sample linked cards unchanged ==='
SELECT count(*) AS still_linked
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NOT NULL
  AND cs.match_key IN (
    SELECT match_key FROM insurance_recon_claim_status
    WHERE repair_card_id IS NOT NULL
    ORDER BY updated_at DESC
    LIMIT 50
  );

\echo '=== NO_CARD before/after snapshot (606 validated) ==='
SELECT count(*) AS validated_nocard
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NULL
  AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key);