-- DBL-0042b — Invoice/settlement-level business insurer (DMS bill-to authority per settlement).

CREATE TABLE IF NOT EXISTS public.bodyshop_settlement_insurer_identity (
  settlement_id bigint PRIMARY KEY REFERENCES public.bodyshop_settlements (id) ON DELETE CASCADE,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards (id) ON DELETE CASCADE,
  invoice_account_raw text,
  dms_insurer_extracted text,
  dms_customer_extracted text,
  business_company_id bigint REFERENCES public.settings_insurance_companies (id) ON DELETE SET NULL,
  business_display_name text,
  resolution_status text NOT NULL DEFAULT 'unresolved',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bodyshop_settlement_insurer_identity_status_check CHECK (
    resolution_status = ANY (ARRAY['dms_verified', 'unresolved', 'non_insurance', 'review_required'])
  )
);

COMMENT ON TABLE public.bodyshop_settlement_insurer_identity IS
  'Invoice-level insurer from settlement DMS bill-to (BODYSHOP-INSURER-001).';

CREATE INDEX IF NOT EXISTS bodyshop_settlement_insurer_identity_card_idx
  ON public.bodyshop_settlement_insurer_identity (repair_card_id);

CREATE OR REPLACE FUNCTION public.refresh_bodyshop_settlement_insurer_identity(p_settlement_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_s record;
  v_card record;
  v_dms_ins text;
  v_dms_cust text;
  v_company_id bigint;
  v_status text := 'unresolved';
BEGIN
  IF p_settlement_id IS NULL THEN RETURN; END IF;

  SELECT s.id, s.repair_card_id, s.invoice_account
    INTO v_s
    FROM public.bodyshop_settlements s
   WHERE s.id = p_settlement_id;
  IF NOT FOUND THEN
    DELETE FROM public.bodyshop_settlement_insurer_identity WHERE settlement_id = p_settlement_id;
    RETURN;
  END IF;

  SELECT c.customer_type INTO v_card
    FROM public.bodyshop_repair_cards c
   WHERE c.id = v_s.repair_card_id;

  IF lower(btrim(coalesce(v_card.customer_type, ''))) IN ('cash', 'foc') THEN
    INSERT INTO public.bodyshop_settlement_insurer_identity (
      settlement_id, repair_card_id, invoice_account_raw, resolution_status, updated_at
    ) VALUES (
      p_settlement_id, v_s.repair_card_id, nullif(btrim(v_s.invoice_account), ''), 'non_insurance', now()
    )
    ON CONFLICT (settlement_id) DO UPDATE SET
      resolution_status = 'non_insurance',
      invoice_account_raw = EXCLUDED.invoice_account_raw,
      dms_insurer_extracted = NULL,
      dms_customer_extracted = NULL,
      business_company_id = NULL,
      business_display_name = NULL,
      updated_at = now();
    RETURN;
  END IF;

  v_dms_ins := public.bodyshop_insurer_strip_co(v_s.invoice_account);
  v_dms_cust := public.bodyshop_insurer_extract_customer_co(v_s.invoice_account);
  v_company_id := public.resolve_settings_insurance_company_id(v_dms_ins);

  IF v_company_id IS NOT NULL THEN
    v_status := 'dms_verified';
  ELSIF nullif(btrim(v_s.invoice_account), '') IS NOT NULL THEN
    v_status := 'review_required';
  ELSE
    v_status := 'unresolved';
  END IF;

  INSERT INTO public.bodyshop_settlement_insurer_identity (
    settlement_id,
    repair_card_id,
    invoice_account_raw,
    dms_insurer_extracted,
    dms_customer_extracted,
    business_company_id,
    business_display_name,
    resolution_status,
    updated_at
  ) VALUES (
    p_settlement_id,
    v_s.repair_card_id,
    nullif(btrim(v_s.invoice_account), ''),
    v_dms_ins,
    v_dms_cust,
    v_company_id,
    (SELECT display_name FROM public.settings_insurance_companies WHERE id = v_company_id),
    v_status,
    now()
  )
  ON CONFLICT (settlement_id) DO UPDATE SET
    repair_card_id = EXCLUDED.repair_card_id,
    invoice_account_raw = EXCLUDED.invoice_account_raw,
    dms_insurer_extracted = EXCLUDED.dms_insurer_extracted,
    dms_customer_extracted = EXCLUDED.dms_customer_extracted,
    business_company_id = EXCLUDED.business_company_id,
    business_display_name = EXCLUDED.business_display_name,
    resolution_status = EXCLUDED.resolution_status,
    updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_refresh_bodyshop_insurer_identity_settlement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.repair_card_id IS NOT NULL THEN
    PERFORM public.refresh_bodyshop_insurer_identity(NEW.repair_card_id);
  END IF;
  PERFORM public.refresh_bodyshop_settlement_insurer_identity(NEW.id);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_bodyshop_settlement_insurer_identity_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  RETURN COALESCE(
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.settlement_id)
     FROM (
       SELECT
         i.settlement_id,
         i.repair_card_id,
         i.invoice_account_raw,
         i.dms_insurer_extracted,
         i.dms_customer_extracted,
         i.business_company_id,
         i.business_display_name,
         i.resolution_status
       FROM public.bodyshop_settlement_insurer_identity i
     ) x),
    '[]'::jsonb
  );
END;
$$;

ALTER TABLE public.bodyshop_settlement_insurer_identity ENABLE ROW LEVEL SECURITY;
CREATE POLICY bodyshop_settlement_insurer_identity_read ON public.bodyshop_settlement_insurer_identity
  FOR SELECT TO authenticated USING (true);
CREATE POLICY bodyshop_settlement_insurer_identity_service ON public.bodyshop_settlement_insurer_identity
  FOR ALL TO service_role USING (true) WITH CHECK (true);

GRANT SELECT ON public.bodyshop_settlement_insurer_identity TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_settlement_insurer_identity_snapshot() TO authenticated;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.bodyshop_settlements ORDER BY id LOOP
    PERFORM public.refresh_bodyshop_settlement_insurer_identity(r.id);
  END LOOP;
END $$;