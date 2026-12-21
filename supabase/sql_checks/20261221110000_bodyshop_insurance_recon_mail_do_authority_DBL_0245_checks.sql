-- DBL-0245 checks: authoritative mail DO reconciliation

SELECT coalesce(public.insurance_recon_auto_apply_revision() = '20261221-dbl-0245', false) AS check_revision;

SELECT EXISTS (
  SELECT 1 FROM pg_proc WHERE proname = 'insurance_recon_auto_apply_do_reconcile_batch'
) AS check_reconcile_batch;

SELECT NOT EXISTS (
  SELECT 1
  FROM pg_proc p
  JOIN pg_get_functiondef(p.oid) d ON true
  WHERE p.proname = 'sync_bodyshop_insurance_recon_for_card'
    AND d LIKE '%DO_AMOUNT_MISMATCH% = ANY (coalesce(v_exceptions%'
) AS check_sync_no_do_mismatch_gate;

-- Identity vs financial: mismatch exception must not imply action_code when card linked
SELECT count(*) = 0 AS check_no_card_linked_action_only_mismatch
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NOT NULL
  AND cs.action_code = 'DO_AMOUNT_MISMATCH'
  AND array_length(coalesce(cs.exception_codes, '{}'::text[]), 1) = 1
  AND cs.exception_codes[1] = 'DO_AMOUNT_MISMATCH';

-- Regression JC Liberty 2627-004636 (repair_card_id 736): settlement DO = mail DO after batch
SELECT coalesce((
  SELECT abs(s.do_amount - public._insurance_recon_effective_mail_do(cs.match_key)) <= 0.5
  FROM bodyshop_repair_cards rc
  JOIN insurance_recon_claim_status cs ON cs.repair_card_id = rc.id
  JOIN bodyshop_settlements s ON s.repair_card_id = rc.id
  WHERE rc.id = 736
), false) AS check_regression_liberty_004636;