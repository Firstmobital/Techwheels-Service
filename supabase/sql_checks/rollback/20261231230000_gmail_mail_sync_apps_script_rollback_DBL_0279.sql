-- Rollback of DBL-0279: puts the columns, functions and job of DBL-0278 back. Also deploy the edge function as it
-- was in that change (commit 2658179) and save GMAIL_APP_PASSWORD_BODYSHOP. Mails already copied are kept.
BEGIN;
ALTER TABLE public.gmail_messages ADD COLUMN IF NOT EXISTS uid bigint;
ALTER TABLE public.gmail_sync_state
  ADD COLUMN IF NOT EXISTS uid_validity bigint,
  ADD COLUMN IF NOT EXISTS last_uid bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS not_before timestamptz,
  ADD COLUMN IF NOT EXISTS last_ok_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS last_error_at timestamptz;
COMMIT;
-- Then run supabase/migrations/20261231220000_gmail_mail_sync_DBL_0278.sql again (safe to run twice).
