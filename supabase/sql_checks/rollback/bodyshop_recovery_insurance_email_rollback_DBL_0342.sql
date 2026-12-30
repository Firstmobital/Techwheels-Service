-- Rollback DBL-0342 (destructive: drops recovery state; leaves insurance_recovery log rows unless manually deleted).

DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_finish(integer, uuid, text, text[], text[], text, text, text, jsonb, text, text, text);
DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_start(integer, timestamptz, text);
DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_get(integer);
DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_summaries(integer[]);
DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_suggest_recipients(integer);
DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_unsuitable(text);
DROP FUNCTION IF EXISTS public.bodyshop_recovery_email_may_act(integer);
DROP FUNCTION IF EXISTS public._bodyshop_recovery_email_extract_addr(text);
DROP TABLE IF EXISTS public.bodyshop_insurance_recovery_state;

ALTER TABLE public.bodyshop_surveyor_emails DROP COLUMN IF EXISTS gmail_message_id;
ALTER TABLE public.bodyshop_surveyor_emails DROP COLUMN IF EXISTS gmail_in_reply_to;

ALTER TABLE public.bodyshop_surveyor_emails DROP CONSTRAINT IF EXISTS bodyshop_surveyor_emails_kind_check;
ALTER TABLE public.bodyshop_surveyor_emails ADD CONSTRAINT bodyshop_surveyor_emails_kind_check
  CHECK (kind IN ('reinspection', 'invoice_do', 'claim_intimation'));