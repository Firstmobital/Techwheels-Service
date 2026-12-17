-- DBL-0244 — Remove the Insurance Renewal Accounts module (IRA-001) completely. Owner's decision, 2026-12-17.
-- Drops every object created by DBL-0239, DBL-0241, DBL-0242 and DBL-0243: all ira_* tables (with their data),
-- views, sequence, functions, triggers, RLS policies, the ira-documents storage policies, the four IRA module
-- rows with their user permissions, and the three Vault secrets of the Payment Inbox link.
-- A full export of every ira_* table was taken before this ran (Excel + JSON, given to the owner).
-- Not done by SQL: the files in storage bucket 'ira-documents' and the bucket itself (Supabase blocks direct
-- deletes from storage tables; delete them in Dashboard → Storage), and the deployed edge functions
-- ira-doc-extract / ira-payment-inbox-sync (delete in Dashboard → Edge Functions).
-- Payment Inbox project side: supabase/sql_governed/payment_inbox_project/20261230100000_drop_crm_ira_incoming_payments_feed.sql
-- Not reversible except by re-applying DBL-0239/0241/0242/0243 and re-importing the export.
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
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ira\_%' LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', f.sig);
  END LOOP;
END $$;

DELETE FROM public.user_module_permissions WHERE module_id IN (SELECT id FROM public.modules
  WHERE name IN ('insurance_renewal_accounts', 'ira_accounts', 'ira_accounts_manager', 'ira_insurance_manager'));
DELETE FROM public.modules WHERE name IN ('insurance_renewal_accounts', 'ira_accounts', 'ira_accounts_manager', 'ira_insurance_manager');

DELETE FROM vault.secrets WHERE name IN ('ira_payment_inbox_url', 'ira_payment_inbox_apikey', 'ira_payment_inbox_token');

COMMIT;
