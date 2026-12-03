-- DBL-0113 checks
SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'refresh_insurance_recon_for_repair_card'
) AS has_refresh_for_card;

SELECT EXISTS (
  SELECT 1 FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'insurance_recon_claim_status'
    AND column_name = 'exception_codes'
) AS has_exception_codes_col;

SELECT EXISTS (
  SELECT 1 FROM pg_trigger
  WHERE tgname = 'trg_insurance_recon_refresh_lines'
) AS has_lines_trigger;