-- DBL-0279 — Gmail mails are sent by an Apps Script inside the Gmail account instead of fetched with an app password.
--
-- The account cannot make an app password, so the edge function no longer logs in to Gmail. Takes away what only
-- that needed (DBL-0278, same day, no mail copied yet): the 5-minute job, its two functions and the IMAP columns.
--
-- Pause:           UPDATE public.gmail_sync_state SET enabled = false;
-- Get older mails: UPDATE public.gmail_sync_state SET fetch_from = '2026-10-01';  (no duplicates)
-- Rollback: supabase/sql_checks/rollback/20261231230000_gmail_mail_sync_apps_script_rollback_DBL_0279.sql

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'gmail-mail-sync';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.gmail_mail_sync_tick();
DROP FUNCTION IF EXISTS public.gmail_sync_claim(text);

ALTER TABLE public.gmail_messages DROP COLUMN IF EXISTS uid;
ALTER TABLE public.gmail_sync_state
  DROP COLUMN IF EXISTS uid_validity,
  DROP COLUMN IF EXISTS last_uid,
  DROP COLUMN IF EXISTS locked_until,
  DROP COLUMN IF EXISTS not_before,
  DROP COLUMN IF EXISTS last_ok_at,
  DROP COLUMN IF EXISTS last_error,
  DROP COLUMN IF EXISTS last_error_at;

COMMENT ON TABLE public.gmail_sync_state IS
  'DBL-0279: mailboxes whose Apps Script may send mails. enabled = false pauses it; last_run_at = last time the script called (every 5 minutes).';

NOTIFY pgrst, 'reload schema';
COMMIT;
