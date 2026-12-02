-- Execution: This file can be run in one go.
-- BODYSHOP-INS-RECON-001 DBL-0108 checks after apply.

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'resolve_bodyshop_card_for_recon'
) AS resolve_fn_should_exist;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'list_bodyshop_insurance_recon_audit'
) AS audit_fn_should_exist;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'list_bodyshop_insurance_recon_recent'
) AS recent_fn_should_exist;

-- Golden claim norm still works
SELECT public.normalize_insurance_claim_no('OC-27-1401-1801-00004240') = 'OC271401180100004240'
  AS claim_4240_norm;

-- Refresh smoke match_key from W1 test (may NO_CARD if no card in DB)
SELECT public.refresh_insurance_recon_match('Bajaj General|OC271401180100004240');

SELECT action_code IS NOT NULL
FROM public.insurance_recon_claim_status
WHERE match_key = 'Bajaj General|OC271401180100004240';