-- DBL-0377: Claim Intimation RC Auto-Fill Module + Insurer Claim Form PDF Generation
-- Supports both Customer App (via customer session token in claim-intimation-form Edge Function)
-- and Staff / Service Advisor / Sales Team (Web /claim-intimation & Mobile Staff App).
-- New objects only (+ one nullable jsonb column on settings_insurance_companies for optional PDF field coordinate maps).
-- Rollback: supabase/sql_checks/rollback/claim_intimation_rc_module_rollback_DBL_0377.sql

-- 1) Register RBAC module
SELECT setval(pg_get_serial_sequence('public.modules', 'id'), (SELECT COALESCE(MAX(id), 1) FROM public.modules));

INSERT INTO public.modules (name, label, description, icon, route, sort_order, is_active)
VALUES (
  'claim_intimation',
  'Claim Intimation',
  'RC auto-filled motor claim intimation form for customers, sales team, and service advisors with automated insurer PDF generation',
  'shield',
  '/claim-intimation',
  38,
  true
)
ON CONFLICT (name) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  icon = EXCLUDED.icon,
  route = EXCLUDED.route,
  is_active = true;

-- 2) Optional coordinate field map per insurer for flat (non-AcroForm) PDF templates
ALTER TABLE public.settings_insurance_companies
  ADD COLUMN IF NOT EXISTS claim_form_field_map jsonb;

COMMENT ON COLUMN public.settings_insurance_companies.claim_form_field_map IS
  'Optional JSON coordinate overlay map for flat insurer claim form PDFs (DBL-0377).';

-- 3) RBAC helper functions (staff side)
CREATE OR REPLACE FUNCTION public.user_can_view_claim_intimation()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    public.is_admin()
    OR public.has_module_view('claim_intimation')
    OR public.has_module_view('service_advisor')
    OR public.has_module_view('bodyshop_repair')
    OR public.has_module_view('reception');
$$;

CREATE OR REPLACE FUNCTION public.user_can_modify_claim_intimation()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    public.is_admin()
    OR public.has_module_modify('claim_intimation')
    OR public.has_module_modify('service_advisor')
    OR public.has_module_modify('bodyshop_repair')
    OR public.has_module_modify('reception');
$$;

REVOKE ALL ON FUNCTION public.user_can_view_claim_intimation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_can_modify_claim_intimation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.user_can_view_claim_intimation() TO authenticated;
GRANT EXECUTE ON FUNCTION public.user_can_modify_claim_intimation() TO authenticated;

-- 4) Claim Intimation applications table
CREATE TABLE IF NOT EXISTS public.claim_intimation_applications (
  id                  bigserial PRIMARY KEY,
  application_no      text GENERATED ALWAYS AS ('CI-' || lpad(id::text, 5, '0')) STORED,
  reg_no              text NOT NULL CHECK (reg_no ~ '^[A-Z0-9]{4,15}$'),
  status              text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'submitted', 'pdf_generated', 'archived')),
  submitted_by_kind   text NOT NULL DEFAULT 'staff'
                        CHECK (submitted_by_kind IN ('customer', 'staff')),
  customer_profile_id uuid,
  customer_phone      text,
  rto_idspay_id       uuid REFERENCES public.rto_idspay(id) ON DELETE SET NULL,
  rc_source           text NOT NULL DEFAULT 'manual'
                        CHECK (rc_source IN ('rto_idspay', 'live', 'manual')),
  rc_fetched_at       timestamptz,
  rc_snapshot         jsonb,
  rc_data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  accident_data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  insurer_company_id  integer REFERENCES public.settings_insurance_companies(id) ON DELETE SET NULL,
  insurer_display_name text,
  owner_name          text,
  model               text,
  chassis             text,
  engine              text,
  policy_no           text,
  policy_valid_upto   text,
  rc_financer         text,
  generated_pdf_path  text,
  generated_pdf_name  text,
  generated_pdf_at    timestamptz,
  generated_pdf_mode  text
                        CHECK (generated_pdf_mode IS NULL OR generated_pdf_mode IN ('acroform', 'overlay', 'schedule_with_template', 'standard_form')),
  created_by          uuid,
  created_by_email    text,
  updated_by          uuid,
  updated_by_email    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.claim_intimation_applications IS
  'RC auto-filled motor claim intimation forms submitted by customers (mobile app) or staff/service advisors (web/mobile) with generated insurer claim PDF references (DBL-0377).';

CREATE INDEX IF NOT EXISTS claim_intimation_applications_created_idx
  ON public.claim_intimation_applications (created_at DESC);
CREATE INDEX IF NOT EXISTS claim_intimation_applications_reg_idx
  ON public.claim_intimation_applications (reg_no, created_at DESC);
CREATE INDEX IF NOT EXISTS claim_intimation_applications_status_idx
  ON public.claim_intimation_applications (status, created_at DESC);
CREATE INDEX IF NOT EXISTS claim_intimation_applications_customer_idx
  ON public.claim_intimation_applications (customer_profile_id, created_at DESC)
  WHERE customer_profile_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS claim_intimation_applications_phone_idx
  ON public.claim_intimation_applications (customer_phone, created_at DESC)
  WHERE customer_phone IS NOT NULL;

CREATE OR REPLACE FUNCTION public.claim_intimation_applications_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_intimation_applications_touch() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_claim_intimation_applications_touch ON public.claim_intimation_applications;
CREATE TRIGGER trg_claim_intimation_applications_touch
  BEFORE UPDATE ON public.claim_intimation_applications
  FOR EACH ROW
  EXECUTE FUNCTION public.claim_intimation_applications_touch();

ALTER TABLE public.claim_intimation_applications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.claim_intimation_applications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.claim_intimation_applications_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.claim_intimation_applications TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.claim_intimation_applications_id_seq TO authenticated;

DROP POLICY IF EXISTS claim_intimation_apps_select ON public.claim_intimation_applications;
CREATE POLICY claim_intimation_apps_select
  ON public.claim_intimation_applications
  FOR SELECT
  TO authenticated
  USING ((SELECT public.user_can_view_claim_intimation()));

DROP POLICY IF EXISTS claim_intimation_apps_insert ON public.claim_intimation_applications;
CREATE POLICY claim_intimation_apps_insert
  ON public.claim_intimation_applications
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.user_can_modify_claim_intimation()));

DROP POLICY IF EXISTS claim_intimation_apps_update ON public.claim_intimation_applications;
CREATE POLICY claim_intimation_apps_update
  ON public.claim_intimation_applications
  FOR UPDATE
  TO authenticated
  USING ((SELECT public.user_can_modify_claim_intimation()))
  WITH CHECK ((SELECT public.user_can_modify_claim_intimation()));

DROP POLICY IF EXISTS claim_intimation_apps_delete ON public.claim_intimation_applications;
CREATE POLICY claim_intimation_apps_delete
  ON public.claim_intimation_applications
  FOR DELETE
  TO authenticated
  USING ((SELECT public.is_admin()));

-- 5) Server-only RC lookup rate-limit & audit log
CREATE TABLE IF NOT EXISTS public.rc_lookup_audit (
  id          bigserial PRIMARY KEY,
  actor_kind  text NOT NULL CHECK (actor_kind IN ('customer', 'staff', 'service')),
  actor_id    text NOT NULL,
  reg_no      text NOT NULL,
  source      text NOT NULL CHECK (source IN ('cache', 'live', 'error')),
  http_status integer,
  duration_ms integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.rc_lookup_audit IS
  'Server-side IDSPay RC lookup rate-limiting and audit log (service-role only; DBL-0377).';

CREATE INDEX IF NOT EXISTS rc_lookup_audit_actor_created_idx
  ON public.rc_lookup_audit (actor_kind, actor_id, source, created_at DESC);
CREATE INDEX IF NOT EXISTS rc_lookup_audit_created_idx
  ON public.rc_lookup_audit (source, created_at DESC);

ALTER TABLE public.rc_lookup_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rc_lookup_audit FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.rc_lookup_audit_id_seq FROM PUBLIC, anon, authenticated;

-- 6) Private storage bucket for generated filled claim form PDFs (20 MB limit, PDF only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'claim-intimation-pdfs',
  'claim-intimation-pdfs',
  false,
  20971520,
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS claim_intimation_pdfs_select ON storage.objects;
CREATE POLICY claim_intimation_pdfs_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'claim-intimation-pdfs'
    AND (SELECT public.user_can_view_claim_intimation())
  );
