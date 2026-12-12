-- BODYSHOP-INSURER-001 / DBL-0042 — Business insurer catalog + identity resolution (no recon key changes).

CREATE TABLE IF NOT EXISTS public.settings_insurance_companies (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dealer_code text NOT NULL DEFAULT 'GLOBAL',
  display_name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL DEFAULT COALESCE(auth.jwt() ->> 'email', auth.uid()::text, 'system'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settings_insurance_companies_dealer_global CHECK (dealer_code = 'GLOBAL'),
  CONSTRAINT settings_insurance_companies_name_not_blank CHECK (length(btrim(display_name)) > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS settings_insurance_companies_display_active_unique
  ON public.settings_insurance_companies (lower(btrim(display_name)))
  WHERE is_active = true;

COMMENT ON TABLE public.settings_insurance_companies IS
  'BODYSHOP-INSURER-001 business insurer catalog (display/filter/SA). Linked to recon operational aliases.';

CREATE TABLE IF NOT EXISTS public.settings_insurance_company_aliases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.settings_insurance_companies (id) ON DELETE CASCADE,
  alias_key text NOT NULL,
  alias_key_compact text NOT NULL DEFAULT '',
  source_kind text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settings_insurance_company_aliases_key_not_blank CHECK (length(btrim(alias_key)) > 0),
  CONSTRAINT settings_insurance_company_aliases_key_unique UNIQUE (alias_key)
);

CREATE INDEX IF NOT EXISTS settings_insurance_company_aliases_compact_idx
  ON public.settings_insurance_company_aliases (alias_key_compact);

COMMENT ON TABLE public.settings_insurance_company_aliases IS
  'Normalized source strings (SA, DMS, mailbox, recon) → business insurer.';

CREATE TABLE IF NOT EXISTS public.settings_insurance_company_recon_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.settings_insurance_companies (id) ON DELETE CASCADE,
  recon_label text NOT NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settings_insurance_recon_label_unique UNIQUE (recon_label)
);

COMMENT ON TABLE public.settings_insurance_company_recon_links IS
  'Maps operational recon/mail prefixes and canonical_insurer text to business company without changing claim keys.';

CREATE TABLE IF NOT EXISTS public.bodyshop_insurer_identity (
  repair_card_id integer PRIMARY KEY REFERENCES public.bodyshop_repair_cards (id) ON DELETE CASCADE,
  settlement_id bigint REFERENCES public.bodyshop_settlements (id) ON DELETE SET NULL,
  sa_insurer_raw text,
  invoice_account_raw text,
  dms_insurer_extracted text,
  dms_customer_extracted text,
  business_company_id bigint REFERENCES public.settings_insurance_companies (id) ON DELETE SET NULL,
  business_display_name text,
  resolution_status text NOT NULL DEFAULT 'unresolved',
  reporting_source text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bodyshop_insurer_identity_status_check CHECK (
    resolution_status = ANY (ARRAY[
      'matched', 'mismatch', 'dms_verified', 'sa_provisional', 'mail_resolved',
      'unresolved', 'non_insurance', 'review_required'
    ])
  )
);

COMMENT ON TABLE public.bodyshop_insurer_identity IS
  'Derived business insurer per repair card. Does not replace raw policy or invoice_account fields.';

CREATE OR REPLACE FUNCTION public.bodyshop_insurer_strip_co(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(
    btrim(
      regexp_replace(
        regexp_replace(
          lower(btrim(split_part(lower(coalesce(p_text, '')), ' c/o ', 1))),
          '^m/s\.?\s+',
          ''
        ),
        '^the\s+',
        ''
      )
    ),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_insurer_extract_customer_co(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(btrim(split_part(coalesce(p_text, ''), ' C/O ', 2)), '')
  WHERE coalesce(p_text, '') ~* ' c/o ';
$$;

CREATE OR REPLACE FUNCTION public.resolve_settings_insurance_company_id(p_raw text)
RETURNS bigint
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
  v_compact text;
  v_id bigint;
  v_norm text;
  v_strip text;
BEGIN
  v_key := lower(btrim(coalesce(p_raw, '')));
  IF v_key = '' THEN
    RETURN NULL;
  END IF;

  SELECT a.company_id INTO v_id
  FROM public.settings_insurance_company_aliases a
  WHERE a.alias_key = v_key
  LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  v_compact := regexp_replace(v_key, '[^a-z0-9]', '', 'g');
  SELECT a.company_id INTO v_id
  FROM public.settings_insurance_company_aliases a
  WHERE a.alias_key_compact = v_compact
  ORDER BY length(a.alias_key) DESC
  LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  v_strip := public.bodyshop_insurer_strip_co(p_raw);
  IF v_strip IS NOT NULL AND v_strip <> v_key THEN
    v_id := public.resolve_settings_insurance_company_id(v_strip);
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;

  v_norm := public.normalize_insurer_for_recon(p_raw);
  IF v_norm IS NOT NULL THEN
    SELECT l.company_id INTO v_id
    FROM public.settings_insurance_company_recon_links l
    WHERE l.recon_label = v_norm
    LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;

  IF v_strip IS NOT NULL THEN
    v_norm := public.normalize_insurer_for_recon(v_strip);
    IF v_norm IS NOT NULL THEN
      SELECT l.company_id INTO v_id
      FROM public.settings_insurance_company_recon_links l
        WHERE l.recon_label = v_norm
        LIMIT 1;
      IF v_id IS NOT NULL THEN RETURN v_id; END IF;
    END IF;
    SELECT l.company_id INTO v_id
    FROM public.settings_insurance_company_recon_links l
    WHERE position(regexp_replace(lower(l.recon_label), '[^a-z0-9]', '', 'g') in regexp_replace(v_strip, '[^a-z0-9]', '', 'g')) > 0
    ORDER BY length(l.recon_label) DESC
    LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.resolve_settings_insurance_company_id(text) IS
  'Business insurer resolution. Does not call recon ingest or mutate match_key.';

CREATE OR REPLACE FUNCTION public.refresh_bodyshop_insurer_identity(p_repair_card_id integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card record;
  v_settle record;
  v_sa_id bigint;
  v_dms_id bigint;
  v_final_id bigint;
  v_status text := 'unresolved';
  v_source text;
  v_dms_ins text;
  v_dms_cust text;
BEGIN
  IF p_repair_card_id IS NULL THEN RETURN; END IF;

  SELECT c.id, c.insurance_company, c.customer_type
    INTO v_card
    FROM public.bodyshop_repair_cards c
   WHERE c.id = p_repair_card_id;
  IF NOT FOUND THEN
    DELETE FROM public.bodyshop_insurer_identity WHERE repair_card_id = p_repair_card_id;
    RETURN;
  END IF;

  IF lower(btrim(coalesce(v_card.customer_type, ''))) IN ('cash', 'foc') THEN
    INSERT INTO public.bodyshop_insurer_identity (
      repair_card_id, sa_insurer_raw, resolution_status, reporting_source, business_company_id, business_display_name, updated_at
    ) VALUES (
      p_repair_card_id, v_card.insurance_company, 'non_insurance', 'cash_foc', NULL, NULL, now()
    )
    ON CONFLICT (repair_card_id) DO UPDATE SET
      sa_insurer_raw = EXCLUDED.sa_insurer_raw,
      invoice_account_raw = NULL,
      dms_insurer_extracted = NULL,
      dms_customer_extracted = NULL,
      business_company_id = NULL,
      business_display_name = NULL,
      resolution_status = 'non_insurance',
      reporting_source = 'cash_foc',
      updated_at = now();
    RETURN;
  END IF;

  SELECT s.id, s.invoice_account
    INTO v_settle
    FROM public.bodyshop_settlements s
   WHERE s.repair_card_id = p_repair_card_id
   ORDER BY s.updated_at DESC NULLS LAST
   LIMIT 1;

  v_dms_ins := public.bodyshop_insurer_strip_co(v_settle.invoice_account);
  v_dms_cust := public.bodyshop_insurer_extract_customer_co(v_settle.invoice_account);

  v_sa_id := public.resolve_settings_insurance_company_id(v_card.insurance_company);
  v_dms_id := public.resolve_settings_insurance_company_id(v_dms_ins);

  IF v_sa_id IS NOT NULL AND v_dms_id IS NOT NULL AND v_sa_id = v_dms_id THEN
    v_final_id := v_sa_id;
    v_status := 'matched';
    v_source := 'sa_dms_agree';
  ELSIF v_dms_id IS NOT NULL AND nullif(btrim(v_settle.invoice_account), '') IS NOT NULL THEN
    v_final_id := v_dms_id;
    v_status := CASE WHEN v_sa_id IS NOT NULL AND v_sa_id <> v_dms_id THEN 'mismatch' ELSE 'dms_verified' END;
    v_source := 'dms_invoice';
  ELSIF v_sa_id IS NOT NULL THEN
    v_final_id := v_sa_id;
    v_status := 'sa_provisional';
    v_source := 'sa_selected';
  ELSIF v_sa_id IS NULL AND v_dms_id IS NULL AND (
    nullif(btrim(v_card.insurance_company), '') IS NOT NULL
    OR nullif(btrim(v_settle.invoice_account), '') IS NOT NULL
  ) THEN
    v_status := 'review_required';
    v_source := 'unresolved';
  ELSE
    v_status := 'unresolved';
    v_source := NULL;
  END IF;

  INSERT INTO public.bodyshop_insurer_identity (
    repair_card_id,
    settlement_id,
    sa_insurer_raw,
    invoice_account_raw,
    dms_insurer_extracted,
    dms_customer_extracted,
    business_company_id,
    business_display_name,
    resolution_status,
    reporting_source,
    updated_at
  ) VALUES (
    p_repair_card_id,
    v_settle.id,
    nullif(btrim(v_card.insurance_company), ''),
    nullif(btrim(v_settle.invoice_account), ''),
    v_dms_ins,
    v_dms_cust,
    v_final_id,
    (SELECT display_name FROM public.settings_insurance_companies WHERE id = v_final_id),
    v_status,
    v_source,
    now()
  )
  ON CONFLICT (repair_card_id) DO UPDATE SET
    settlement_id = EXCLUDED.settlement_id,
    sa_insurer_raw = EXCLUDED.sa_insurer_raw,
    invoice_account_raw = EXCLUDED.invoice_account_raw,
    dms_insurer_extracted = EXCLUDED.dms_insurer_extracted,
    dms_customer_extracted = EXCLUDED.dms_customer_extracted,
    business_company_id = EXCLUDED.business_company_id,
    business_display_name = EXCLUDED.business_display_name,
    resolution_status = EXCLUDED.resolution_status,
    reporting_source = EXCLUDED.reporting_source,
    updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_refresh_bodyshop_insurer_identity_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.refresh_bodyshop_insurer_identity(NEW.id);
  RETURN NEW;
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
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bodyshop_insurer_identity_card ON public.bodyshop_repair_cards;
CREATE TRIGGER trg_bodyshop_insurer_identity_card
  AFTER INSERT OR UPDATE OF insurance_company, customer_type
  ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_refresh_bodyshop_insurer_identity_card();

DROP TRIGGER IF EXISTS trg_bodyshop_insurer_identity_settlement ON public.bodyshop_settlements;
CREATE TRIGGER trg_bodyshop_insurer_identity_settlement
  AFTER INSERT OR UPDATE OF invoice_account
  ON public.bodyshop_settlements
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_refresh_bodyshop_insurer_identity_settlement();

CREATE OR REPLACE FUNCTION public.list_bodyshop_insurer_identity_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT (
       public.is_admin()
       OR public.has_module_view('bodyshop_recovery')
       OR public.has_module_modify('bodyshop_recovery')
       OR public.has_module_view('bodyshop_repair')
       OR public.has_module_modify('bodyshop_repair')
       OR public.has_module_view('settings')
     ) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.repair_card_id), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT
        i.repair_card_id,
        i.settlement_id,
        i.sa_insurer_raw,
        i.invoice_account_raw,
        i.dms_insurer_extracted,
        i.dms_customer_extracted,
        i.business_company_id,
        i.business_display_name,
        i.resolution_status,
        i.reporting_source
      FROM public.bodyshop_insurer_identity i
    ) x;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_active_insurance_company_names()
RETURNS TABLE (id bigint, display_name text, sort_order integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT c.id, c.display_name, c.sort_order
  FROM public.settings_insurance_companies c
  WHERE c.is_active = true
  ORDER BY c.sort_order, c.display_name;
$$;

CREATE OR REPLACE FUNCTION public.resolve_insurance_company_display_name(p_raw text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT c.display_name
  FROM public.settings_insurance_companies c
  WHERE c.id = public.resolve_settings_insurance_company_id(p_raw)
  LIMIT 1;
$$;

GRANT SELECT ON public.settings_insurance_companies TO authenticated;
GRANT SELECT ON public.settings_insurance_company_aliases TO authenticated;
GRANT SELECT ON public.settings_insurance_company_recon_links TO authenticated;
GRANT SELECT ON public.bodyshop_insurer_identity TO authenticated;

GRANT ALL ON public.settings_insurance_companies TO service_role;
GRANT ALL ON public.settings_insurance_company_aliases TO service_role;
GRANT ALL ON public.settings_insurance_company_recon_links TO service_role;
GRANT ALL ON public.bodyshop_insurer_identity TO service_role;

ALTER TABLE public.settings_insurance_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings_insurance_company_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings_insurance_company_recon_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_insurer_identity ENABLE ROW LEVEL SECURITY;

CREATE POLICY settings_insurance_companies_admin ON public.settings_insurance_companies
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY settings_insurance_companies_settings_rw ON public.settings_insurance_companies
  FOR ALL TO authenticated
  USING (public.has_module_view('settings'))
  WITH CHECK (public.has_module_view('settings') AND dealer_code = 'GLOBAL');

CREATE POLICY settings_insurance_companies_read_active ON public.settings_insurance_companies
  FOR SELECT TO authenticated USING (is_active = true);

CREATE POLICY settings_insurance_aliases_read ON public.settings_insurance_company_aliases
  FOR SELECT TO authenticated USING (true);

CREATE POLICY settings_insurance_aliases_settings ON public.settings_insurance_company_aliases
  FOR ALL TO authenticated USING (public.is_admin() OR public.has_module_view('settings'))
  WITH CHECK (public.is_admin() OR public.has_module_view('settings'));

CREATE POLICY settings_insurance_recon_links_read ON public.settings_insurance_company_recon_links
  FOR SELECT TO authenticated USING (true);

CREATE POLICY bodyshop_insurer_identity_read ON public.bodyshop_insurer_identity
  FOR SELECT TO authenticated USING (true);

CREATE POLICY bodyshop_insurer_identity_service ON public.bodyshop_insurer_identity
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Seed business insurers
INSERT INTO public.settings_insurance_companies (display_name, sort_order)
SELECT v.display_name, v.sort_order
FROM (VALUES
  ('ACKO', 10),
  ('Bajaj General', 20),
  ('Chola MS', 30),
  ('Future Generali', 40),
  ('Generali Central', 50),
  ('Go Digit', 60),
  ('HDFC ERGO', 70),
  ('ICICI Lombard', 80),
  ('IFFCO Tokio', 85),
  ('Kotak General', 90),
  ('Liberty General', 100),
  ('Magma General', 110),
  ('National Insurance', 120),
  ('New India', 130),
  ('Oriental Insurance', 140),
  ('Reliance General', 150),
  ('Royal Sundaram', 160),
  ('SBI General', 170),
  ('Shriram General', 175),
  ('Tata AIG', 180),
  ('United India', 190),
  ('Universal Sompo', 200),
  ('Zuno', 210),
  ('Zurich Kotak', 220)
) AS v(display_name, sort_order)
WHERE NOT EXISTS (
  SELECT 1 FROM public.settings_insurance_companies c
  WHERE lower(btrim(c.display_name)) = lower(btrim(v.display_name))
);

INSERT INTO public.settings_insurance_company_recon_links (company_id, recon_label, notes)
SELECT c.id, v.label, 'DBL-0042 operational link'
FROM (VALUES
  ('ACKO'), ('Bajaj General'), ('Chola MS'), ('Future Generali'), ('Go Digit'), ('HDFC ERGO'),
  ('ICICI Lombard'), ('IFFCO Tokio'), ('Kotak General'), ('Liberty General'), ('Magma HDI'),
  ('National Insurance'), ('New India'), ('Oriental Insurance'), ('Reliance General'),
  ('Royal Sundaram'), ('SBI General'), ('Tata AIG'), ('United India'), ('Zurich Kotak'),
  ('Generali Central'), ('Generali'), ('Zuno'), ('Zuno General'), ('Zuno General Insurance'),
  ('Liberty'), ('Liberty General Insurance'), ('Magma'), ('Magma General'), ('Magma General Insurance'),
  ('Oriental'), ('Universal Sompo'), ('Universal Sompo General Insurance'),
  ('Shriram'), ('Shriram General'), ('Shriram General Insurance')
) AS v(label)
JOIN public.settings_insurance_companies c ON c.display_name = CASE
  WHEN v.label IN ('Magma HDI', 'Magma', 'Magma General', 'Magma General Insurance') THEN 'Magma General'
  WHEN v.label IN ('Liberty', 'Liberty General', 'Liberty General Insurance') THEN 'Liberty General'
  WHEN v.label IN ('Zuno', 'Zuno General', 'Zuno General Insurance') THEN 'Zuno'
  WHEN v.label IN ('Generali', 'Generali Central') THEN 'Generali Central'
  WHEN v.label IN ('Oriental', 'Oriental Insurance') THEN 'Oriental Insurance'
  WHEN v.label IN ('Universal Sompo General Insurance') THEN 'Universal Sompo'
  WHEN v.label IN ('Shriram', 'Shriram General', 'Shriram General Insurance') THEN 'Shriram General'
  ELSE v.label
END
ON CONFLICT (recon_label) DO NOTHING;

INSERT INTO public.settings_insurance_company_aliases (company_id, alias_key, alias_key_compact, source_kind)
SELECT c.id, a.alias_key, regexp_replace(a.alias_key, '[^a-z0-9]', '', 'g'), 'recon_seed'
FROM public.insurance_recon_insurer_aliases a
JOIN public.settings_insurance_company_recon_links l ON l.recon_label = a.canonical_insurer
JOIN public.settings_insurance_companies c ON c.id = l.company_id
ON CONFLICT (alias_key) DO NOTHING;

INSERT INTO public.settings_insurance_company_aliases (company_id, alias_key, alias_key_compact, source_kind)
SELECT l.company_id, lower(btrim(l.recon_label)), regexp_replace(lower(btrim(l.recon_label)), '[^a-z0-9]', '', 'g'), 'recon_prefix'
FROM public.settings_insurance_company_recon_links l
ON CONFLICT (alias_key) DO NOTHING;

-- Historical identity backfill (does not touch insurance_company or recon engine)
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.bodyshop_repair_cards ORDER BY id LOOP
    PERFORM public.refresh_bodyshop_insurer_identity(r.id);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION public.list_bodyshop_insurer_identity_snapshot() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_active_insurance_company_names() TO authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_settings_insurance_company_id(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_insurance_company_display_name(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_bodyshop_insurer_identity(integer) TO service_role;