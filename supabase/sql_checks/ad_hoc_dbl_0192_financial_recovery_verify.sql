\set ON_ERROR_STOP on

\echo '=== NO_CARD counts (inexpensive) ==='
SELECT count(*) AS operational_nocard
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NULL AND cs.action_code = 'NO_CARD';

SELECT count(*) AS validated_nocard
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NULL
  AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key);

\echo '=== Newly linked since DBL-0192 (integrity flag or recent link sample) ==='
SELECT cs.match_key,
  split_part(cs.match_key, '|', 1) AS insurer,
  split_part(cs.match_key, '|', 2) AS claim_norm,
  cs.repair_card_id,
  c.job_card_no,
  c.reg_number,
  cs.action_code,
  cs.match_confidence,
  cs.effective_main,
  cs.effective_gst,
  cs.effective_tds,
  cs.mail_do_inr,
  public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS validated,
  public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN') AS tgt_main,
  public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST') AS tgt_gst,
  public.bodyshop_recon_scoped_advice_target(cs.match_key, 'TDS') AS tgt_tds,
  public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'MAIN') AS posted_main,
  public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'GST') AS posted_gst,
  public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'TDS') AS posted_tds,
  cs.suggested_reference AS utr_hint
FROM insurance_recon_claim_status cs
JOIN bodyshop_repair_cards c ON c.id = cs.repair_card_id
WHERE cs.repair_card_id IS NOT NULL
  AND (
    cs.integrity_flags->>'matcher_resolver_revision' = '20261210-dbl-0180'
    OR cs.integrity_flags ? 'card_link_rule'
    OR cs.updated_at >= (now() - interval '6 hours')
  )
ORDER BY cs.updated_at DESC
LIMIT 80;

\echo '=== 12 vs 10 validated: linked keys without validated advice ==='
SELECT cs.match_key, cs.repair_card_id, public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS validated
FROM insurance_recon_claim_status cs
WHERE cs.match_key IN (
  'ICICI Lombard|MOT17728847','ICICI Lombard|MOT18202426',
  'Liberty General Insurance|200102201126110170701','Liberty General|200102201126110170701',
  'Magma General Insurance|C1274101128395','Magma General Insurance|C1274114103600',
  'Tata AIG|3001341668',
  'United India|1404063126C050073001','United India|1414013126C050066001',
  'United India|1403003126C050275001','United India|1406003126C050201001','United India|1414023126C050141001'
);

\echo '=== Dry validated gap apply ==='
SELECT public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 200, false, NULL) AS gap_p1;