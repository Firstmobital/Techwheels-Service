-- Read-only checks for 20261207170000_bodyshop_claim_intimation_import_DBL_0160.sql

SELECT EXISTS (
  SELECT 1
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'bodyshop_claim_intimation_import_rows'
    AND c.relrowsecurity
) AS import_table_rls_enabled;

SELECT EXISTS (
  SELECT 1
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'bodyshop_claim_intimation_import_rows'
    AND t.tgname = 'trg_bodyshop_claim_intimation_import_apply'
    AND NOT t.tgisinternal
) AS apply_trigger_present;

SELECT pg_get_functiondef(p.oid) LIKE '%bodyshop.bypass_operational_write_guard%'
  AND pg_get_functiondef(p.oid) LIKE '%normalize_insurance_claim_no%'
  AS process_row_has_guard_and_normalize
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'bodyshop_claim_intimation_import_process_row';

SELECT count(*)::integer AS pending_should_be_zero_after_smoke
FROM public.bodyshop_claim_intimation_import_rows
WHERE import_status = 'pending';