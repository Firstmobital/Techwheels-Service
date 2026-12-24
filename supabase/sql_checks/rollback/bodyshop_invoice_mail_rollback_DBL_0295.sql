-- To only stop the automatic mails: UPDATE public.bodyshop_step_config SET surveyor_mail = surveyor_mail || '{"auto": false}' WHERE id = 1;
-- Rollback of DBL-0295. Stops, changing nothing, when invoice mails are already logged (they would be lost).
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.bodyshop_surveyor_emails WHERE kind = 'invoice_do') THEN
    RAISE EXCEPTION 'invoice_do mails are logged; keep the table as it is or archive them first';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'bodyshop-invoice-mail-tick') THEN PERFORM cron.unschedule('bodyshop-invoice-mail-tick'); END IF;
END $$;
DROP FUNCTION IF EXISTS public.bodyshop_invoice_mail_tick();
DROP FUNCTION IF EXISTS public.bodyshop_invoice_mail_finish(integer, text[], text[], text, text, jsonb, text);
DROP FUNCTION IF EXISTS public.bodyshop_invoice_mail_claim(integer);
DROP FUNCTION IF EXISTS public.bodyshop_invoice_mail_job(integer, text[]);
DROP FUNCTION IF EXISTS public.bodyshop_invoice_mail_due();
DROP TABLE IF EXISTS public.bodyshop_invoice_mail_auto;
DROP FUNCTION IF EXISTS public.bodyshop_invoice_mail_defaults(integer);
DROP FUNCTION IF EXISTS public.bodyshop_log_surveyor_email(integer, text, text[], text[], text, text, jsonb, text, text);
ALTER TABLE public.bodyshop_surveyor_emails DROP CONSTRAINT IF EXISTS bodyshop_surveyor_emails_kind_check;
ALTER TABLE public.bodyshop_surveyor_emails ADD CONSTRAINT bodyshop_surveyor_emails_kind_check CHECK (kind IN ('reinspection'));
ALTER TABLE public.bodyshop_step_config DROP COLUMN IF EXISTS surveyor_mail;
ALTER TABLE public.settings_insurance_companies DROP COLUMN IF EXISTS claim_email;
COMMIT;
-- Then run sections 3 and 4 (functions and grants) of
-- supabase/migrations/20261219150000_bodyshop_steps_v1_reinspection_email.sql to put the old functions back, and
-- DROP FUNCTION public.bodyshop_surveyor_email_pick(text, text, text), public.bodyshop_surveyor_name_parts(text).
