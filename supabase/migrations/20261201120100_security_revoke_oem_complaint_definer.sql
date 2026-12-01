-- Revoke anon execute on Tata OEM complaint definer RPCs (parity with SECURITY-ANON-001).

DO $$
DECLARE
  r record;
  v_names text[] := ARRAY[
    'apply_tata_oem_complaint_import',
    'get_reception_oem_complaint_context',
    'list_oem_complaints_for_registration',
    'get_oem_complaint_summaries_batch',
    'lookup_oem_complaints_for_registration_key'
  ];
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = ANY (v_names)
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', r.sig);
  END LOOP;
END;
$$;