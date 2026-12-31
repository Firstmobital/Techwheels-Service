-- Rollback for DBL-0377: Claim Intimation RC Auto-Fill Module
DROP POLICY IF EXISTS claim_intimation_pdfs_select ON storage.objects;
DROP TABLE IF EXISTS public.rc_lookup_audit;
DROP TABLE IF EXISTS public.claim_intimation_applications;
DROP FUNCTION IF EXISTS public.claim_intimation_applications_touch();
DROP FUNCTION IF EXISTS public.user_can_modify_claim_intimation();
DROP FUNCTION IF EXISTS public.user_can_view_claim_intimation();
ALTER TABLE public.settings_insurance_companies DROP COLUMN IF EXISTS claim_form_field_map;
DELETE FROM public.modules WHERE name = 'claim_intimation';
