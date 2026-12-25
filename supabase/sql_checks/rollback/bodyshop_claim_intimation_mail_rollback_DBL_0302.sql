-- Rollback of DBL-0302. Drops the saved intimation details, workshop settings and insurer intimation addresses.
-- Mail history rows of kind 'claim_intimation' must go too, or the old check cannot be put back: export them first.
DROP FUNCTION IF EXISTS public.bodyshop_claim_intimation_take_test();
DROP FUNCTION IF EXISTS public.bodyshop_claim_intimation_save_reading(integer, jsonb);
DROP FUNCTION IF EXISTS public.bodyshop_claim_intimation_finish(integer, uuid, text, text[], text[], text, text, jsonb, text, text);
DROP FUNCTION IF EXISTS public.bodyshop_claim_intimation_start(integer, integer, timestamptz, boolean);
DROP FUNCTION IF EXISTS public.bodyshop_claim_intimation_save(integer, jsonb, text, text);
DROP FUNCTION IF EXISTS public.bodyshop_claim_intimation_get(integer);
DROP FUNCTION IF EXISTS public.bodyshop_claim_intimation_facts(integer, uuid);
DROP FUNCTION IF EXISTS public.bodyshop_save_workshop_settings(text, jsonb);
DROP FUNCTION IF EXISTS public.bodyshop_mail_list(text);
DROP TABLE IF EXISTS public.bodyshop_claim_intimations;
DROP TABLE IF EXISTS public.bodyshop_workshop_settings;
DELETE FROM public.bodyshop_surveyor_emails WHERE kind = 'claim_intimation';
ALTER TABLE public.bodyshop_surveyor_emails DROP CONSTRAINT IF EXISTS bodyshop_surveyor_emails_kind_check;
ALTER TABLE public.bodyshop_surveyor_emails ADD CONSTRAINT bodyshop_surveyor_emails_kind_check CHECK (kind IN ('reinspection', 'invoice_do'));
ALTER TABLE public.settings_insurance_companies DROP COLUMN IF EXISTS intimation_email;
