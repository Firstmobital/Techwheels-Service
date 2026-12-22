-- Rollback of DBL-0260 (Payment Inbox). DOs and receipts already posted on files stay as they are; only the
-- inbox and its history go. On the sales project: revoke the token and drop crm_service_upi_card_feed.
BEGIN;
SELECT cron.unschedule('payment-inbox-sync');
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
             AND (p.proname LIKE 'payment\_inbox\_%' OR p.proname LIKE '\_payment\_inbox\_%') LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', f.sig);
  END LOOP;
END $$;
DROP TABLE IF EXISTS public.payment_inbox_payment_links, public.payment_inbox_do_actions,
  public.payment_inbox_payments, public.payment_inbox_sync_state;
DELETE FROM vault.secrets WHERE name IN ('payment_inbox_url', 'payment_inbox_apikey', 'payment_inbox_token');
COMMIT;
