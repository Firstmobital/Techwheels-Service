-- BODYSHOP-INS-RECON-001 W4.3 / DBL-0109 — Dot insurer display → canonical (interim until BODYSHOP-INSURER-001).

CREATE TABLE IF NOT EXISTS public.insurance_recon_insurer_aliases (
  alias_key text PRIMARY KEY,
  canonical_insurer text NOT NULL,
  busy_company_prefix text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.insurance_recon_insurer_aliases IS
  'Interim Dot/workbook insurer names → canonical match_key prefix (Task 2.3).';

ALTER TABLE public.insurance_recon_insurer_aliases ENABLE ROW LEVEL SECURITY;

CREATE POLICY insurance_recon_insurer_aliases_select ON public.insurance_recon_insurer_aliases
  FOR SELECT TO authenticated
  USING (public.insurance_recon_can_view());

CREATE POLICY insurance_recon_insurer_aliases_service ON public.insurance_recon_insurer_aliases
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

INSERT INTO public.insurance_recon_insurer_aliases (alias_key, canonical_insurer, busy_company_prefix) VALUES
  ('bajaj general', 'Bajaj General', 'Bajaj'),
  ('bajaj allianz', 'Bajaj General', 'Bajaj'),
  ('bajaj general insurance', 'Bajaj General', 'Bajaj'),
  ('go digit', 'Go Digit', 'Go Digit'),
  ('go digit general insurance', 'Go Digit', 'Go Digit'),
  ('icici lombard', 'ICICI Lombard', 'ICICI Lombard'),
  ('icici lombard general insurance', 'ICICI Lombard', 'ICICI Lombard'),
  ('tata aig', 'Tata AIG', 'Tata AIG'),
  ('hdfc ergo', 'HDFC ERGO', 'HDFC ERGO'),
  ('iffco tokio', 'IFFCO Tokio', 'IFFCO Tokio'),
  ('royal sundaram', 'Royal Sundaram', 'Royal Sundaram'),
  ('oriental insurance', 'Oriental Insurance', 'Oriental'),
  ('the new india assurance', 'New India', 'New India'),
  ('new india assurance', 'New India', 'New India'),
  ('united india insurance', 'United India', 'United India'),
  ('reliance general', 'Reliance General', 'Reliance'),
  ('sbi general', 'SBI General', 'SBI General'),
  ('kotak general', 'Kotak General', 'Kotak'),
  ('liberty general', 'Liberty General', 'Liberty'),
  ('cholamandalam', 'Chola MS', 'Chola'),
  ('chola ms', 'Chola MS', 'Chola'),
  ('future generali', 'Future Generali', 'Future Generali'),
  ('magma hdi', 'Magma HDI', 'Magma'),
  ('national insurance', 'National Insurance', 'National')
ON CONFLICT (alias_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.normalize_insurer_for_recon(p_insurer text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_raw text;
  v_key text;
  v_canon text;
BEGIN
  v_raw := nullif(btrim(p_insurer), '');
  IF v_raw IS NULL THEN
    RETURN NULL;
  END IF;
  v_key := lower(v_raw);
  SELECT canonical_insurer INTO v_canon
  FROM public.insurance_recon_insurer_aliases
  WHERE alias_key = v_key;
  IF v_canon IS NOT NULL THEN
    RETURN v_canon;
  END IF;
  v_key := regexp_replace(lower(v_raw), '[^a-z0-9]', '', 'g');
  SELECT canonical_insurer INTO v_canon
  FROM public.insurance_recon_insurer_aliases
  WHERE regexp_replace(alias_key, '[^a-z0-9]', '', 'g') = v_key;
  IF v_canon IS NOT NULL THEN
    RETURN v_canon;
  END IF;
  RETURN v_raw;
END;
$$;

COMMENT ON FUNCTION public.normalize_insurer_for_recon(text) IS
  'Map Dot/mail insurer string to canonical display for match_key (W4.3).';

-- Re-ingest path: canonical insurer before match_key
CREATE OR REPLACE FUNCTION public.ingest_insurance_recon_event(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_existing bigint;
  v_id bigint;
  v_event_type text;
  v_claim_raw text;
  v_claim_norm text;
  v_insurer text;
  v_match_key text;
  v_evidence text;
  v_source_event_id text;
  v_excluded boolean;
BEGIN
  v_source_event_id := nullif(btrim(p_payload->>'source_event_id'), '');
  IF v_source_event_id IS NULL THEN
    RAISE EXCEPTION 'source_event_id is required' USING ERRCODE = '23514';
  END IF;

  SELECT id INTO v_existing
  FROM public.insurance_recon_events
  WHERE source_event_id = v_source_event_id;

  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_existing,
      'source_event_id', v_source_event_id
    );
  END IF;

  v_event_type := lower(btrim(COALESCE(p_payload->>'event_type', 'payment_advisory')));
  IF v_event_type NOT IN ('payment_advisory', 'insurance_do', 'exception') THEN
    RAISE EXCEPTION 'invalid event_type' USING ERRCODE = '23514';
  END IF;

  v_insurer := public.normalize_insurer_for_recon(nullif(btrim(p_payload->>'insurer'), ''));
  v_claim_raw := nullif(btrim(p_payload->>'claim_raw'), '');
  IF v_claim_raw IS NULL THEN
    v_claim_raw := nullif(btrim(p_payload->>'claim_number'), '');
  END IF;
  v_claim_norm := public.normalize_insurance_claim_no(
    COALESCE(nullif(btrim(p_payload->>'claim_norm'), ''), v_claim_raw)
  );
  v_match_key := nullif(btrim(p_payload->>'match_key'), '');
  IF v_match_key IS NULL AND v_insurer IS NOT NULL AND v_claim_norm IS NOT NULL THEN
    v_match_key := v_insurer || '|' || v_claim_norm;
  END IF;

  v_evidence := nullif(btrim(COALESCE(p_payload->>'evidence_type', p_payload->>'source_type')), '');
  v_excluded := public._insurance_recon_infer_excluded(
    v_evidence,
    p_payload->>'source_type',
    v_event_type,
    v_claim_norm
  );
  IF p_payload ? 'excluded_from_post' AND jsonb_typeof(p_payload->'excluded_from_post') = 'boolean' THEN
    v_excluded := (p_payload->>'excluded_from_post')::boolean;
  END IF;

  INSERT INTO public.insurance_recon_events (
    batch_id, source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, vehicle, insured_name,
    payment_date, email_date_ist, net_inr, gross_inr, gst_inr, tds_inr, other_deductions_inr,
    do_amount_inr, utr, evidence_type, source_type, payment_notes, excluded_from_post,
    gmail_references, email_subject, source_attachment, exception_category, exception_detail, payload
  ) VALUES (
    (nullif(p_payload->>'batch_id', ''))::bigint,
    v_source_event_id,
    COALESCE(nullif(btrim(p_payload->>'source_system'), ''), 'chatgpt_dot'),
    COALESCE((p_payload->>'schema_version')::smallint, 1),
    v_event_type,
    COALESCE((p_payload->>'ingested_at')::timestamptz, now()),
    v_insurer, v_claim_raw, v_claim_norm, v_match_key,
    nullif(btrim(p_payload->>'vehicle'), ''),
    nullif(btrim(p_payload->>'insured_name'), ''),
    (nullif(p_payload->>'payment_date', ''))::date,
    (nullif(p_payload->>'email_date_ist', ''))::date,
    (nullif(p_payload->>'net_inr', ''))::numeric,
    (nullif(p_payload->>'gross_inr', ''))::numeric,
    (nullif(p_payload->>'gst_inr', ''))::numeric,
    (nullif(p_payload->>'tds_inr', ''))::numeric,
    (nullif(p_payload->>'other_deductions_inr', ''))::numeric,
    (nullif(p_payload->>'do_amount_inr', ''))::numeric,
    nullif(btrim(p_payload->>'utr'), ''),
    v_evidence,
    nullif(btrim(p_payload->>'source_type'), ''),
    nullif(btrim(p_payload->>'payment_notes'), ''),
    v_excluded,
    nullif(btrim(p_payload->>'gmail_references'), ''),
    nullif(btrim(p_payload->>'email_subject'), ''),
    nullif(btrim(p_payload->>'source_attachment'), ''),
    nullif(btrim(p_payload->>'exception_category'), ''),
    nullif(btrim(p_payload->>'exception_detail'), ''),
    COALESCE(p_payload, '{}'::jsonb)
  )
  RETURNING id INTO v_id;

  IF v_match_key IS NOT NULL THEN
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object(
    'status', 'created',
    'event_id', v_id,
    'source_event_id', v_source_event_id,
    'match_key', v_match_key,
    'excluded_from_post', v_excluded
  );
END;
$$;