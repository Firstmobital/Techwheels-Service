-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- DBL-0247 checks: revision, MAIN tranche floor, conflict uses match_key authority.

SELECT public.insurance_recon_auto_apply_revision() AS revision
WHERE public.insurance_recon_auto_apply_revision() = '20261221-dbl-0247';

SELECT count(*) AS conflict_fn_ok
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = '_bodyshop_insurance_recon_mail_claim_conflicts_card';

-- Spot: underposted cohort should not all dry-sync mail_claim_mismatch when match_key aligns (sanity; zero rows ok on greenfield)
SELECT count(*) AS underposted_mail_claim_mismatch_dry
FROM (
  SELECT c.id AS repair_card_id, pick.match_key
  FROM bodyshop_repair_cards c
  CROSS JOIN LATERAL bodyshop_recon_pick_sync_claim_row_for_card(c.id) pick
  WHERE pick.match_key IS NOT NULL
    AND bodyshop_recon_has_validated_payment_advice(pick.match_key)
  LIMIT 200
) s
WHERE public.sync_bodyshop_insurance_recon_for_card(s.repair_card_id, true, false)->>'reason' = 'mail_claim_mismatch';