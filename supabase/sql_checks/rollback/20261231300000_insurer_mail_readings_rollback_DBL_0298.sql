-- Rollback of DBL-0298. Deploy the earlier gmail-mail-sync first. The copied mails stay.
BEGIN;
DROP TABLE IF EXISTS public.insurer_mail_readings;
ALTER TABLE public.gmail_messages DROP COLUMN IF EXISTS rules_version;
NOTIFY pgrst, 'reload schema';
COMMIT;
