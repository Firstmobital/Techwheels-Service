-- DBL-0278 — Gmail mails copied into the database without AI.
--
-- The edge function gmail-mail-sync logs in to Gmail with an app password every 5 minutes and copies new mails:
--   * gmail_sync_state:  one row per mailbox: on/off, how far the copying got, last error.
--   * gmail_messages:    one row per mail (who, when, subject, full text and HTML).
--   * gmail_attachments: one row per attached file; the file itself is in the private bucket gmail-attachments.
-- People with Accounts access can read; only the edge function writes. Does not touch insurance_recon_* or the
-- Payment Inbox: those keep getting their mails from the ChatGPT Dot.
--
-- Pause:           UPDATE public.gmail_sync_state SET enabled = false;
-- Get older mails: UPDATE public.gmail_sync_state SET fetch_from = '2026-10-01', last_uid = 0;  (no duplicates)
-- Rollback: supabase/sql_checks/rollback/20261231220000_gmail_mail_sync_rollback_DBL_0278.sql

BEGIN;

CREATE TABLE IF NOT EXISTS public.gmail_sync_state (
  mailbox       text PRIMARY KEY CHECK (mailbox = lower(mailbox)),
  enabled       boolean NOT NULL DEFAULT true,
  fetch_from    date NOT NULL,
  uid_validity  bigint,
  last_uid      bigint NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  not_before    timestamptz,
  last_run_at   timestamptz,
  last_ok_at    timestamptz,
  last_error    text,
  last_error_at timestamptz
);
COMMENT ON TABLE public.gmail_sync_state IS
  'DBL-0278: progress of gmail-mail-sync per mailbox. enabled = false pauses it.';

CREATE TABLE IF NOT EXISTS public.gmail_messages (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mailbox          text NOT NULL REFERENCES public.gmail_sync_state(mailbox),
  gmail_message_id text NOT NULL CHECK (gmail_message_id ~ '^[0-9a-f]{16}$'),
  gmail_thread_id  text NOT NULL,
  uid              bigint NOT NULL,
  rfc_message_id   text,
  from_name        text,
  from_address     text,
  to_addresses     jsonb NOT NULL DEFAULT '[]'::jsonb,
  cc_addresses     jsonb NOT NULL DEFAULT '[]'::jsonb,
  subject          text,
  sent_at          timestamptz,
  received_at      timestamptz,
  labels           text[] NOT NULL DEFAULT '{}',
  is_sent          boolean NOT NULL DEFAULT false,
  body_text        text,
  body_html        text,
  size_bytes       bigint,
  attachment_count integer NOT NULL DEFAULT 0,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'stored', 'failed', 'skipped')),
  attempts         integer NOT NULL DEFAULT 0,
  error            text,
  stored_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mailbox, gmail_message_id)
);
COMMENT ON TABLE public.gmail_messages IS
  'DBL-0278: mails copied from Gmail as they are (no AI). status skipped = too large or gone from Gmail; error says which.';

CREATE INDEX IF NOT EXISTS gmail_messages_received_idx ON public.gmail_messages (received_at DESC);
CREATE INDEX IF NOT EXISTS gmail_messages_from_idx ON public.gmail_messages (from_address, received_at DESC);
CREATE INDEX IF NOT EXISTS gmail_messages_failed_idx ON public.gmail_messages (mailbox, id) WHERE status = 'failed';

CREATE TABLE IF NOT EXISTS public.gmail_attachments (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id     bigint NOT NULL REFERENCES public.gmail_messages(id) ON DELETE CASCADE,
  position       integer NOT NULL,
  file_name      text NOT NULL,
  content_type   text,
  content_id     text,
  size_bytes     bigint NOT NULL,
  storage_bucket text NOT NULL,
  storage_path   text NOT NULL,
  UNIQUE (message_id, position)
);
COMMENT ON TABLE public.gmail_attachments IS
  'DBL-0278: files of gmail_messages. storage_path is the SHA-256 of the content, so the same file is stored once and can belong to several mails.';

INSERT INTO storage.buckets (id, name, public) VALUES ('gmail-attachments', 'gmail-attachments', false)
ON CONFLICT (id) DO NOTHING;

-- Who may read ------------------------------------------------------------------
ALTER TABLE public.gmail_sync_state  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gmail_messages    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gmail_attachments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS gmail_sync_state_select ON public.gmail_sync_state;
CREATE POLICY gmail_sync_state_select ON public.gmail_sync_state
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
DROP POLICY IF EXISTS gmail_messages_select ON public.gmail_messages;
CREATE POLICY gmail_messages_select ON public.gmail_messages
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
DROP POLICY IF EXISTS gmail_attachments_select ON public.gmail_attachments;
CREATE POLICY gmail_attachments_select ON public.gmail_attachments
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
DROP POLICY IF EXISTS gmail_attachments_files_select ON storage.objects;
CREATE POLICY gmail_attachments_files_select ON storage.objects
  FOR SELECT TO authenticated USING (bucket_id = 'gmail-attachments' AND (SELECT public.accounts_can_access()));

REVOKE ALL ON public.gmail_sync_state, public.gmail_messages, public.gmail_attachments FROM public, anon, authenticated;
GRANT SELECT ON public.gmail_sync_state, public.gmail_messages, public.gmail_attachments TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.gmail_sync_state, public.gmail_messages, public.gmail_attachments TO service_role;

-- One run at a time ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gmail_sync_claim(p_mailbox text)
RETURNS TABLE (last_uid bigint, uid_validity bigint, fetch_from date)
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  UPDATE public.gmail_sync_state s
     SET locked_until = now() + interval '4 minutes', last_run_at = now()
   WHERE s.mailbox = p_mailbox
     AND s.enabled
     AND coalesce(s.locked_until, '-infinity') < now()
     AND coalesce(s.not_before, '-infinity') < now()
     -- The function's address is public: calling it in a loop must not mean logging in to Gmail in a loop.
     AND coalesce(s.last_run_at, '-infinity') < now() - interval '1 minute'
  RETURNING s.last_uid, s.uid_validity, s.fetch_from;
$$;

CREATE OR REPLACE FUNCTION public.gmail_mail_sync_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.gmail_sync_state
                  WHERE enabled AND coalesce(not_before, '-infinity') < now()) THEN RETURN; END IF;
  PERFORM net.http_post(
    url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/gmail-mail-sync',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000);
END $$;

REVOKE EXECUTE ON FUNCTION public.gmail_sync_claim(text), public.gmail_mail_sync_tick() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gmail_sync_claim(text) TO service_role;

INSERT INTO public.gmail_sync_state (mailbox, fetch_from) VALUES ('bodyshop.techwheels@gmail.com', '2026-12-01')
ON CONFLICT (mailbox) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('gmail-mail-sync', '*/5 * * * *', 'SELECT public.gmail_mail_sync_tick();');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
