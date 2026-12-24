-- Rollback of DBL-0278 (Gmail mail copy). To only stop it: UPDATE public.gmail_sync_state SET enabled = false;
-- Deletes the copied mails (they stay in Gmail). First empty and delete the bucket gmail-attachments in
-- Supabase → Storage: files cannot be deleted from SQL. Then delete the edge function gmail-mail-sync.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'gmail-mail-sync';
  END IF;
END $$;
DROP POLICY IF EXISTS gmail_attachments_files_select ON storage.objects;
DROP FUNCTION IF EXISTS public.gmail_mail_sync_tick();
DROP FUNCTION IF EXISTS public.gmail_sync_claim(text);
DROP TABLE IF EXISTS public.gmail_attachments;
DROP TABLE IF EXISTS public.gmail_messages;
DROP TABLE IF EXISTS public.gmail_sync_state;
NOTIFY pgrst, 'reload schema';
COMMIT;
