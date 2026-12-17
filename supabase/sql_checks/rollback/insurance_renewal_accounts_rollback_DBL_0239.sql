-- Rollback: Insurance Renewal Accounts (DBL-0239)
-- Removes every ira_* object, the four IRA modules (and their user permissions) and the ira-documents bucket policies.
-- Nothing outside the module is changed by DBL-0239, so nothing else is restored.
--
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- BEFORE running: export All Renewals / Reports to Excel and download needed files from the ira-documents bucket;
-- the data is dropped. Storage objects are not deleted by SQL: empty the bucket from the dashboard, then delete it.

-- 1. Review first (read-only)
SELECT (SELECT count(*) FROM public.ira_renewals) AS renewals, (SELECT count(*) FROM public.ira_allocations) AS allocations,
       (SELECT count(*) FROM public.ira_refund_payments) AS refund_payments, (SELECT count(*) FROM storage.objects WHERE bucket_id = 'ira-documents') AS files;

-- 2. Drop
BEGIN;
DROP POLICY IF EXISTS ira_docs_insert ON storage.objects;
DROP POLICY IF EXISTS ira_docs_select ON storage.objects;
DROP VIEW IF EXISTS public.ira_bank_txn_balances;
DROP VIEW IF EXISTS public.ira_renewal_ledger;
DROP TABLE IF EXISTS public.ira_audit_log, public.ira_payer_identifiers, public.ira_refund_payments, public.ira_refunds,
  public.ira_discounts, public.ira_allocations, public.ira_bank_transactions, public.ira_payment_claims, public.ira_documents,
  public.ira_renewals, public.ira_import_batches, public.ira_bank_accounts, public.ira_settings CASCADE;
DROP SEQUENCE IF EXISTS public.ira_renewal_no_seq;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ira\_%' LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', f.sig);
  END LOOP;
END $$;
DELETE FROM public.user_module_permissions WHERE module_id IN (SELECT id FROM public.modules
  WHERE name IN ('insurance_renewal_accounts','ira_accounts','ira_accounts_manager','ira_insurance_manager'));
DELETE FROM public.modules WHERE name IN ('insurance_renewal_accounts','ira_accounts','ira_accounts_manager','ira_insurance_manager');
COMMIT;

-- 3. Verify (expect 0, 0)
SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'ira\_%' AND relnamespace = 'public'::regnamespace) AS ira_relations,
       (SELECT count(*) FROM pg_proc WHERE proname LIKE 'ira\_%' AND pronamespace = 'public'::regnamespace) AS ira_functions;
