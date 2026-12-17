-- Rollback: DBL-0241 IRA Payment Inbox link (CRM project). The Payment Inbox side rollback is in
-- supabase/sql_governed/payment_inbox_project/20261228100000_crm_ira_incoming_payments_feed.sql.
BEGIN;
DROP FUNCTION IF EXISTS public.ira_payment_inbox_token_sha256();
DROP FUNCTION IF EXISTS public.ira_payment_inbox_link();
DELETE FROM vault.secrets WHERE name IN ('ira_payment_inbox_url', 'ira_payment_inbox_apikey', 'ira_payment_inbox_token');
COMMIT;
