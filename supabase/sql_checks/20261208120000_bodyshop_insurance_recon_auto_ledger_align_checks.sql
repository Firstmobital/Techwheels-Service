-- Execution: This file can be run in one go.
-- DBL-0172 — auto ledger align helpers exist; sync includes Phase C.

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname = '_bodyshop_insurance_recon_align_ledger_to_mail'
) AS align_fn_exists;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname = 'sync_bodyshop_insurance_recon_for_card'
) AS sync_fn_exists;