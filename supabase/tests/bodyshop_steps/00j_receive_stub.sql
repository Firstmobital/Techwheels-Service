-- Local-only stand-in for DBL-0392: the claim record table (columns copied from DBL-0377) without its page.
CREATE TABLE IF NOT EXISTS public.claim_intimation_applications (
  id bigserial PRIMARY KEY, application_no text GENERATED ALWAYS AS ('CI-' || lpad(id::text, 5, '0')) STORED,
  reg_no text NOT NULL CHECK (reg_no ~ '^[A-Z0-9]{4,15}$'), status text NOT NULL DEFAULT 'draft', submitted_by_kind text NOT NULL DEFAULT 'staff',
  customer_phone text, rto_idspay_id uuid, rc_source text NOT NULL DEFAULT 'manual', rc_fetched_at timestamptz, rc_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  accident_data jsonb NOT NULL DEFAULT '{}'::jsonb, insurer_company_id integer, insurer_display_name text, owner_name text, model text, chassis text,
  engine text, policy_no text, policy_valid_upto text, rc_financer text, generated_pdf_name text, generated_pdf_at timestamptz,
  created_by uuid, updated_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.claim_intimation_applications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS t_all ON public.claim_intimation_applications;
CREATE POLICY t_all ON public.claim_intimation_applications TO authenticated USING (public.has_module_view('bodyshop_repair')) WITH CHECK (public.has_module_modify('bodyshop_repair'));
GRANT SELECT, INSERT, UPDATE ON public.claim_intimation_applications TO authenticated;
GRANT USAGE ON SEQUENCE public.claim_intimation_applications_id_seq TO authenticated;
ALTER TABLE public.service_reception_entries ADD COLUMN IF NOT EXISTS updated_at timestamptz;
-- the piece of the old-stage function that DBL-0392 changes (production text), returning the photo count itself
CREATE OR REPLACE FUNCTION public.bodyshop_resolve_operational_stage(p_card public.bodyshop_repair_cards) RETURNS integer LANGUAGE plpgsql STABLE AS $function$
DECLARE v_photo_count integer := 0;
BEGIN
  IF p_card.reception_entry_id IS NOT NULL THEN
    SELECT count(*)::int INTO v_photo_count
    FROM public.bodyshop_intake_vehicle_photos ph
    WHERE ph.reception_entry_id = p_card.reception_entry_id;
  END IF;

  RETURN v_photo_count;
END;
$function$;
GRANT SELECT ON public.service_reception_entries TO authenticated;
GRANT SELECT ON public.settings_insurance_companies TO authenticated;
