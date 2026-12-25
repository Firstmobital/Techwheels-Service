-- DBL-0298: what fixed rules (no AI) read from the copied insurer mails (DBL-0278/0279): claim, vehicle, amounts, UTR.
-- Side-by-side test only: nothing else reads this table. insurance_recon_events, the Payment Inbox and the DBL-0277
-- suspension are not touched. Filled by the edge function gmail-mail-sync (insurers.ts, reader.ts).
-- No existing row is changed. Re-runnable.
-- Rollback: supabase/sql_checks/rollback/20261231300000_insurer_mail_readings_rollback_DBL_0298.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.gmail_messages ADD COLUMN IF NOT EXISTS rules_version smallint;
COMMENT ON COLUMN public.gmail_messages.rules_version IS
  'DBL-0298: version of the insurer mail rules that last read this mail; null = not read, or not an insurer mail.';

CREATE TABLE IF NOT EXISTS public.insurer_mail_readings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id bigint NOT NULL REFERENCES public.gmail_messages (id) ON DELETE CASCADE,
  line smallint NOT NULL,
  insurer text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('payment', 'liability')),
  claim text,
  vehicle text,
  chassis text,
  net numeric(14,2),
  base numeric(14,2),
  gst numeric(14,2),
  tds numeric(14,2),
  liability numeric(14,2),
  invoice_no text,
  invoice_amount numeric(14,2),
  utr text,
  paid_on date,
  need text[] NOT NULL DEFAULT '{}',
  ok boolean NOT NULL,
  rules_version smallint NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, line)
);
CREATE INDEX IF NOT EXISTS insurer_mail_readings_claim_idx ON public.insurer_mail_readings (claim);
COMMENT ON TABLE public.insurer_mail_readings IS
  'DBL-0298: one row per payment or liability found in an insurer mail by fixed rules. ok = false: check by hand, need says what is missing. The same payment can be in several mails.';

ALTER TABLE public.insurer_mail_readings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS insurer_mail_readings_select ON public.insurer_mail_readings;
CREATE POLICY insurer_mail_readings_select ON public.insurer_mail_readings
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
REVOKE ALL ON public.insurer_mail_readings FROM public, anon, authenticated;
GRANT SELECT ON public.insurer_mail_readings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.insurer_mail_readings TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
