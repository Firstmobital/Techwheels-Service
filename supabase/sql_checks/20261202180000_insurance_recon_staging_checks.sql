-- Execution: This file can be run in one go.
-- BODYSHOP-INS-RECON-001 DBL-0107 read-only checks after apply.

-- Tables exist (expect 3)
SELECT count(*) AS insurance_recon_tables_should_be_3
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'insurance_recon_batches',
    'insurance_recon_events',
    'insurance_recon_claim_status'
  );

-- Unique on source_event_id
SELECT 1 AS source_event_id_unique_should_exist
WHERE EXISTS (
  SELECT 1
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename = 'insurance_recon_events'
    AND indexdef ILIKE '%UNIQUE%'
    AND indexdef ILIKE '%source_event_id%'
);

-- normalize_insurance_claim_no sample
SELECT public.normalize_insurance_claim_no('OC-27-1401-1801-00004240') = 'OC271401180100004240'
  AS claim_norm_sample_should_be_true;

-- ingest event: service_role path (run only when connected as service_role or superuser)
-- Expect status created then duplicate on repeat:
-- SELECT public.ingest_insurance_recon_event('{"source_event_id":"w1-smoke-001","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1801-00004240","net_inr":1215,"utr":"TESTUTR","evidence_type":"Insurer advice"}'::jsonb);
-- SELECT public.ingest_insurance_recon_event('{"source_event_id":"w1-smoke-001","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1801-00004240","net_inr":1215,"utr":"TESTUTR","evidence_type":"Insurer advice"}'::jsonb)->>'status' = 'duplicate';

-- Batch control auto-exclude flag logic (immutable helper present)
SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = '_insurance_recon_infer_excluded'
) AS infer_excluded_fn_should_exist;

-- RLS enabled
SELECT count(*) AS rls_enabled_tables_should_be_3
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('insurance_recon_batches', 'insurance_recon_events', 'insurance_recon_claim_status')
  AND c.relrowsecurity = true;

-- Dot ingest RPC: authenticated cannot execute single-event ingest
SELECT has_function_privilege('authenticated', 'public.ingest_insurance_recon_event(jsonb)', 'EXECUTE')
  AS authenticated_event_ingest_should_be_false;

-- service_role can execute single-event ingest
SELECT has_function_privilege('service_role', 'public.ingest_insurance_recon_event(jsonb)', 'EXECUTE')
  AS service_role_event_ingest_should_be_true;