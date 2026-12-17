-- DBL-0244 (other project) — Payment Inbox project tnakgaoqyumgfxklkujl.
-- The CRM's Insurance Renewal Accounts module was removed, so its read-only feed goes too.
-- crm_feed_tokens held only the 'ira_payment_inbox' token. incoming_payments is not touched.
BEGIN;
DROP FUNCTION IF EXISTS public.crm_ira_incoming_payments(text, date, integer, integer);
DROP TABLE IF EXISTS public.crm_feed_tokens;
COMMIT;
