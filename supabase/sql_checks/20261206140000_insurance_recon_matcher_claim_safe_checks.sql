-- DBL-0154: claim-safe matcher functions exist
SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'insurance_recon_match_repair_card_id'
) AS match_repair_card_id_fn;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'insurance_recon_repair_card_claim_compatible'
) AS claim_compatible_fn;