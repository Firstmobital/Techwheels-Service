-- DBL-0376: Claim form PDF template per insurance company
-- Adds nullable PDF reference columns on public.settings_insurance_companies
-- and a private storage bucket (insurance-claim-forms) with RLS policies so
-- Settings / Admin users can upload, replace, and remove blank motor claim
-- form PDFs per insurer, and all authenticated staff can view/download them.

ALTER TABLE public.settings_insurance_companies
  ADD COLUMN IF NOT EXISTS claim_form_pdf_path text,
  ADD COLUMN IF NOT EXISTS claim_form_pdf_name text,
  ADD COLUMN IF NOT EXISTS claim_form_pdf_updated_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'settings_insurance_companies_claim_form_pdf_path_nonempty'
      AND conrelid = 'public.settings_insurance_companies'::regclass
  ) THEN
    ALTER TABLE public.settings_insurance_companies
      ADD CONSTRAINT settings_insurance_companies_claim_form_pdf_path_nonempty
      CHECK (claim_form_pdf_path IS NULL OR btrim(claim_form_pdf_path) <> '');
  END IF;
END
$$;

COMMENT ON COLUMN public.settings_insurance_companies.claim_form_pdf_path IS
  'Object path inside storage bucket insurance-claim-forms for the insurer blank motor claim form PDF (DBL-0376).';
COMMENT ON COLUMN public.settings_insurance_companies.claim_form_pdf_name IS
  'Display / original filename for the insurer blank motor claim form PDF (DBL-0376).';
COMMENT ON COLUMN public.settings_insurance_companies.claim_form_pdf_updated_at IS
  'Timestamp when the insurer blank motor claim form PDF was last uploaded or replaced (DBL-0376).';

-- Private bucket for insurer claim form PDFs (15 MB limit, PDF only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'insurance-claim-forms',
  'insurance-claim-forms',
  false,
  15728640,
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Storage RLS: all signed-in staff can read/download via signed URL;
-- only admins or Settings module users can upload, replace (upsert), or remove.
DROP POLICY IF EXISTS insurance_claim_forms_select ON storage.objects;
CREATE POLICY insurance_claim_forms_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (bucket_id = 'insurance-claim-forms');

DROP POLICY IF EXISTS insurance_claim_forms_insert ON storage.objects;
CREATE POLICY insurance_claim_forms_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'insurance-claim-forms'
    AND (
      (SELECT public.is_admin())
      OR (SELECT public.has_module_view('settings'))
    )
  );

DROP POLICY IF EXISTS insurance_claim_forms_update ON storage.objects;
CREATE POLICY insurance_claim_forms_update
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'insurance-claim-forms'
    AND (
      (SELECT public.is_admin())
      OR (SELECT public.has_module_view('settings'))
    )
  )
  WITH CHECK (
    bucket_id = 'insurance-claim-forms'
    AND (
      (SELECT public.is_admin())
      OR (SELECT public.has_module_view('settings'))
    )
  );

DROP POLICY IF EXISTS insurance_claim_forms_delete ON storage.objects;
CREATE POLICY insurance_claim_forms_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'insurance-claim-forms'
    AND (
      (SELECT public.is_admin())
      OR (SELECT public.has_module_view('settings'))
    )
  );
