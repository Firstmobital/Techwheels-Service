-- DBL-0377 read-only verification checks for claim_intimation module and tables.
SELECT
  EXISTS (SELECT 1 FROM public.modules WHERE name = 'claim_intimation' AND route = '/claim-intimation' AND is_active = true) AS module_registered,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'settings_insurance_companies' AND column_name = 'claim_form_field_map'
  ) AS field_map_column_exists,
  EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'claim_intimation_applications'
  ) AS applications_table_exists,
  EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'rc_lookup_audit'
  ) AS audit_table_exists,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.claim_intimation_applications'::regclass) AS applications_rls_enabled,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.rc_lookup_audit'::regclass) AS audit_rls_enabled,
  NOT has_table_privilege('anon', 'public.claim_intimation_applications', 'SELECT') AS anon_denied_applications,
  NOT has_table_privilege('anon', 'public.rc_lookup_audit', 'SELECT') AS anon_denied_audit,
  NOT has_table_privilege('authenticated', 'public.rc_lookup_audit', 'SELECT') AS auth_denied_audit,
  EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'claim-intimation-pdfs' AND public = false) AS private_pdf_bucket_exists;
