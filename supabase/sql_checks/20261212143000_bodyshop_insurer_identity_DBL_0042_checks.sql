-- DBL-0042 BODYSHOP-INSURER-001 checks

SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name = 'settings_insurance_companies'
) AS has_catalog;

SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name = 'bodyshop_insurer_identity'
) AS has_identity;

SELECT count(*) >= 20 AS catalog_seeded FROM settings_insurance_companies;

SELECT count(*) > 0 AS identity_backfilled FROM bodyshop_insurer_identity;

SELECT count(*) = count(DISTINCT match_key) AS claim_keys_unique
FROM insurance_recon_claim_status
WHERE match_key IS NOT NULL;

SELECT public.resolve_settings_insurance_company_id('GO DIGIT') IS NOT NULL AS go_digit_resolves;

SELECT public.resolve_settings_insurance_company_id('ZUNO GENERAL INSURANCE LIMITED C/O TEST') IS NOT NULL AS zuno_co_resolves;