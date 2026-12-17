-- DBL-0241 — Insurance Renewal Accounts: link to the Payment Inbox without its service key.
-- The Payment Inbox (project tnakgaoqyumgfxklkujl, "tata cars") exposes a read-only function
-- crm_ira_incoming_payments(p_token, p_since, p_offset, p_limit) that returns only the credits the
-- IRA sync needs. It checks the sha256 of a token. The token is generated here, inside the database,
-- and kept encrypted in Vault; it never appears in code, the app or a chat. Only the token's sha256
-- is stored on the Payment Inbox side (see
-- supabase/sql_governed/payment_inbox_project/20261228100000_crm_ira_incoming_payments_feed.sql).
-- The edge function ira-payment-inbox-sync reads the link with ira_payment_inbox_link() (service_role only).
-- Additive and reversible: see supabase/sql_checks/rollback/ira_payment_inbox_link_rollback_DBL_0241.sql
BEGIN;

DO $$
BEGIN
  -- Public values (project URL and its publishable key are public by design).
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'ira_payment_inbox_url') THEN
    PERFORM vault.create_secret('https://tnakgaoqyumgfxklkujl.supabase.co', 'ira_payment_inbox_url',
      'IRA: Payment Inbox project URL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'ira_payment_inbox_apikey') THEN
    PERFORM vault.create_secret('sb_publishable_ozbvPCMB3BKqjFn_b6-HWg_z5HCtHY2', 'ira_payment_inbox_apikey',
      'IRA: Payment Inbox publishable key');
  END IF;
  -- The secret: random, generated in the database, never printed.
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'ira_payment_inbox_token') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'ira_payment_inbox_token',
      'IRA: token for crm_ira_incoming_payments on the Payment Inbox (only its sha256 is stored there)');
  END IF;
END $$;

-- Link for the edge function: URL, publishable key, token. service_role only.
CREATE OR REPLACE FUNCTION public.ira_payment_inbox_link()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'url',    (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'ira_payment_inbox_url'),
    'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'ira_payment_inbox_apikey'),
    'token',  (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'ira_payment_inbox_token'))
$$;
REVOKE ALL ON FUNCTION public.ira_payment_inbox_link() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ira_payment_inbox_link() TO service_role;

-- Fingerprint to register on the Payment Inbox side (not secret). Admin SQL only.
CREATE OR REPLACE FUNCTION public.ira_payment_inbox_token_sha256()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT encode(sha256(convert_to(decrypted_secret, 'UTF8')), 'hex')
  FROM vault.decrypted_secrets WHERE name = 'ira_payment_inbox_token'
$$;
REVOKE ALL ON FUNCTION public.ira_payment_inbox_token_sha256() FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
