\set ON_ERROR_STOP on
SET statement_timeout = '600s';

\echo '=== Refresh resolvable United India + demonstrated cohort ==='
SELECT set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
SELECT public.refresh_insurance_recon_match(k) FROM (
  SELECT unnest(ARRAY[
    'United India|1414013126C050066001',
    'United India|1403003126C050275001',
    'United India|1406003126C050201001',
    'United India|1414023126C050141001'
  ]) AS k
) s;
SELECT set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

\echo '=== Counts ==='
SELECT count(*) AS nocard FROM insurance_recon_claim_status WHERE repair_card_id IS NULL AND action_code = 'NO_CARD';
SELECT count(*) AS validated_nocard FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NULL AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key);

\echo '=== Newly linked financial (demonstrated cohort) ==='
SELECT cs.match_key, cs.repair_card_id, cs.action_code,
  cs.effective_main, cs.effective_gst, cs.effective_tds, cs.mail_do_inr,
  public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS validated
FROM insurance_recon_claim_status cs
WHERE cs.match_key IN (
  'ICICI Lombard|MOT17728847','ICICI Lombard|MOT18202426',
  'Magma General Insurance|C1274114103600','Tata AIG|3001341668',
  'United India|1404063126C050073001','United India|1414013126C050066001',
  'United India|1403003126C050275001'
)
ORDER BY cs.match_key;

\echo '=== Dry gap apply (no live post) ==='
SELECT (public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 100, false, NULL)->>'scoped_gap_inr_sum') AS dry_gap_p1;