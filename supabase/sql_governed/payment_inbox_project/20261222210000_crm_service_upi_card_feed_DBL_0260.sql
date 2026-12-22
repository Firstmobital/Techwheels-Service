-- DBL-0260 (other project) — Payment Inbox project tnakgaoqyumgfxklkujl ("tata cars").
-- Applied there, not on the CRM project. Read-only feed of UPI and card credits for the CRM's
-- Accounts → Payment Inbox tab. Callable with the publishable key, but only with a valid token: the CRM
-- keeps the token in Vault, this project stores only its sha256. Changes nothing in incoming_payments.
-- Linked / ignored rows are returned too, so the CRM can drop a payment once sales has used it.
-- Register the token after applying (sha256 from the CRM: SELECT public.payment_inbox_token_sha256();):
--   INSERT INTO public.crm_feed_tokens (name, token_sha256) VALUES ('service_payment_inbox', '<sha256 hex>');
-- Revoke:   UPDATE public.crm_feed_tokens SET revoked_at = now() WHERE name = 'service_payment_inbox';
-- Rollback: DROP FUNCTION public.crm_service_upi_card_feed(text, timestamptz, integer); DROP TABLE public.crm_feed_tokens;
BEGIN;

CREATE TABLE IF NOT EXISTS public.crm_feed_tokens (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  token_sha256  text NOT NULL CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS crm_feed_tokens_live_uq ON public.crm_feed_tokens (name) WHERE revoked_at IS NULL;
ALTER TABLE public.crm_feed_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_feed_tokens FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.crm_feed_tokens_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.crm_service_upi_card_feed(
  p_token text, p_updated_since timestamptz DEFAULT NULL, p_limit integer DEFAULT 1000)
RETURNS TABLE (
  id uuid, source text, method text, status text, reference_no text, source_ref text, amount numeric,
  received_at timestamptz, payer_name text, payer_vpa text, payer_phone text, masked_card text,
  card_network text, auth_code text, terminal_id text, updated_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.crm_feed_tokens t
     WHERE t.name = 'service_payment_inbox' AND t.revoked_at IS NULL
       AND p_token IS NOT NULL AND length(p_token) >= 32
       AND t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT ip.id, ip.source, ip.method, ip.status, ip.reference_no, ip.source_ref, ip.amount, ip.received_at,
         ip.payer_name, ip.payer_vpa, ip.payer_phone, ip.masked_card, ip.card_network, ip.auth_code,
         ip.terminal_id, ip.updated_at
    FROM public.incoming_payments ip
   WHERE (ip.source IN ('PHONEPE_QR', 'CARD_POS', 'RAZORPAY') OR ip.method IN ('UPI', 'CARD', 'WALLET'))
     AND ip.updated_at >= coalesce(p_updated_since, '-infinity'::timestamptz)
   ORDER BY ip.updated_at, ip.id
   LIMIT least(greatest(coalesce(p_limit, 1000), 1), 1000);
END
$$;
REVOKE ALL ON FUNCTION public.crm_service_upi_card_feed(text, timestamptz, integer) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_service_upi_card_feed(text, timestamptz, integer) TO anon, service_role;

COMMIT;
