-- Tata OEM complaint history checks
-- Run after: supabase/migrations/20261201120000_tata_oem_complaint_history.sql

SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('tata_oem_complaint_history', 'tata_oem_complaint_uploads')
ORDER BY table_name;

SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'apply_tata_oem_complaint_import',
    'get_reception_oem_complaint_context',
    'list_oem_complaints_for_registration',
    'get_oem_complaint_summaries_batch'
  )
ORDER BY p.proname;

SELECT conname
FROM pg_constraint
WHERE conrelid = 'public.tata_oem_complaint_history'::regclass
  AND contype = 'u';