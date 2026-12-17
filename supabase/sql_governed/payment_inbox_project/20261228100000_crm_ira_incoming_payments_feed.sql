-- DBL-0241 (other project) — Payment Inbox project tnakgaoqyumgfxklkujl ("tata cars").
-- Applied there, not on the CRM project. Read-only feed of incoming_payments for the CRM's
-- Insurance Renewal Accounts sync (edge function ira-payment-inbox-sync on jmdndcphkmaljhwgzqxq).
-- Callable with the publishable key, but only with a valid token: the CRM keeps the token in Vault,
-- this project stores only its sha256. Returns only credits that are unlinked or tagged insurance
-- renewal, and only the columns the sync needs (no phone, email, card or raw data). Changes nothing
-- in incoming_payments.
-- Register the token after applying (sha256 from the CRM: SELECT public.ira_payment_inbox_token_sha256();):
--   INSERT INTO public.crm_feed_tokens (name, token_sha256) VALUES ('ira_payment_inbox', '<sha256 hex>');
-- Revoke: UPDATE public.crm_feed_tokens SET revoked_at = now() WHERE name = 'ira_payment_inbox';
-- Rollback: DROP FUNCTION public.crm_ira_incoming_payments(text, date, integer, integer); DROP TABLE public.crm_feed_tokens;
BEGIN;

CREATE TABLE IF NOT EXISTS public.crm_feed_tokens (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  token_sha256  text NOT NULL CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  last_used_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS crm_feed_tokens_live_uq ON public.crm_feed_tokens (name) WHERE revoked_at IS NULL;
ALTER TABLE public.crm_feed_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_feed_tokens FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.crm_feed_tokens_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.crm_ira_incoming_payments(
  p_token text, p_since date, p_offset integer DEFAULT 0, p_limit integer DEFAULT 1000)
RETURNS TABLE (
  id uuid, source text, status text, category text, reference_no text, amount numeric,
  received_at timestamptz, method text, payer_name text, payer_vpa text, bank_name text,
  masked_account text, insurance_renewal_record_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_token_id bigint;
BEGIN
  SELECT t.id INTO v_token_id FROM public.crm_feed_tokens t
   WHERE t.name = 'ira_payment_inbox' AND t.revoked_at IS NULL
     AND p_token IS NOT NULL AND length(p_token) >= 32
     AND t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  IF v_token_id IS NULL THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_since IS NULL OR p_since < current_date - 400 THEN
    RAISE EXCEPTION 'p_since must be within the last 400 days' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_feed_tokens SET last_used_at = now() WHERE public.crm_feed_tokens.id = v_token_id;

  RETURN QUERY
  SELECT ip.id, ip.source, ip.status, ip.category, ip.reference_no, ip.amount, ip.received_at, ip.method,
         ip.payer_name, ip.payer_vpa, ip.bank_name, ip.masked_account, ip.insurance_renewal_record_id
    FROM public.incoming_payments ip
   WHERE ip.received_at >= (p_since::timestamp AT TIME ZONE 'Asia/Kolkata')
     AND (ip.category = 'INSURANCE_RENEWAL' OR ip.status = 'UNLINKED')
     AND ip.amount > 0
   ORDER BY ip.received_at, ip.id
  OFFSET greatest(coalesce(p_offset, 0), 0)
   LIMIT least(greatest(coalesce(p_limit, 1000), 1), 1000);
END
$$;
REVOKE ALL ON FUNCTION public.crm_ira_incoming_payments(text, date, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_ira_incoming_payments(text, date, integer, integer) TO anon, authenticated, service_role;

COMMIT;
