-- Rollback for DBL-0376 (20261232056000_insurer_claim_form_pdf_DBL_0376.sql)
-- Note: Empty the 'insurance-claim-forms' bucket via Storage API before deleting the bucket row if needed.

DROP POLICY IF EXISTS insurance_claim_forms_delete ON storage.objects;
DROP POLICY IF EXISTS insurance_claim_forms_update ON storage.objects;
DROP POLICY IF EXISTS insurance_claim_forms_insert ON storage.objects;
DROP POLICY IF EXISTS insurance_claim_forms_select ON storage.objects;

ALTER TABLE public.settings_insurance_companies
  DROP CONSTRAINT IF EXISTS settings_insurance_companies_claim_form_pdf_path_nonempty,
  DROP COLUMN IF EXISTS claim_form_pdf_updated_at,
  DROP COLUMN IF EXISTS claim_form_pdf_name,
  DROP COLUMN IF EXISTS claim_form_pdf_path;
