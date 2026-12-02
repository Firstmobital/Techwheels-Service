-- BODYSHOP-INS-RECON-001 Wave W1 / DBL-0107.
-- Insurance mailbox evidence staging (Dot API + optional batch). No changes to bodyshop_settlement_* ledger.
--
-- ROLLBACK (run only if no production events depend on audit):
--   DROP FUNCTION IF EXISTS public.ingest_insurance_recon_batch(jsonb);
--   DROP FUNCTION IF EXISTS public.ingest_insurance_recon_event(jsonb);
--   DROP FUNCTION IF EXISTS public.insurance_recon_can_view();
--   DROP FUNCTION IF EXISTS public.normalize_insurance_claim_no(text);
--   DROP TABLE IF EXISTS public.insurance_recon_claim_status;
--   DROP TABLE IF EXISTS public.insurance_recon_events;
--   DROP TABLE IF EXISTS public.insurance_recon_batches;

CREATE OR REPLACE FUNCTION public.normalize_insurance_claim_no(p_claim text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN nullif(btrim(p_claim), '') IS NULL THEN NULL
    ELSE upper(regexp_replace(btrim(p_claim), '[^0-9A-Za-z]', '', 'g'))
  END;
$$;

COMMENT ON FUNCTION public.normalize_insurance_claim_no(text) IS
  'BODYSHOP-INS-RECON-001: Uppercase alphanumeric claim id for match_key (workbook convention).';

CREATE OR REPLACE FUNCTION public.insurance_recon_can_view()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    public.is_admin()
    OR public.has_module_view('accounts')
    OR public.has_module_modify('accounts')
    OR public.has_module_view('bodyshop_recovery')
    OR public.has_module_modify('bodyshop_recovery');
$$;

COMMENT ON FUNCTION public.insurance_recon_can_view() IS
  'True when caller may read insurance_recon_* staging (Recovery, Accounts, admin).';

CREATE TABLE public.insurance_recon_batches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  period_start date,
  period_end date,
  source_filename text,
  source_system text NOT NULL DEFAULT 'manual',
  content_sha256 text,
  closing_status text,
  notes text,
  uploaded_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT insurance_recon_batches_source_system_check CHECK (
    source_system = ANY (ARRAY['manual'::text, 'chatgpt_dot'::text, 'xlsx_upload'::text])
  )
);

COMMENT ON TABLE public.insurance_recon_batches IS
  'BODYSHOP-INS-RECON-001: Month/upload wrapper; Dot period-close or XLSX Path A.';

CREATE TABLE public.insurance_recon_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_id bigint REFERENCES public.insurance_recon_batches (id) ON DELETE SET NULL,
  source_event_id text NOT NULL,
  source_system text NOT NULL DEFAULT 'chatgpt_dot',
  schema_version smallint NOT NULL DEFAULT 1,
  event_type text NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  insurer text,
  claim_raw text,
  claim_norm text,
  match_key text,
  vehicle text,
  insured_name text,
  payment_date date,
  email_date_ist date,
  net_inr numeric(14,2),
  gross_inr numeric(14,2),
  gst_inr numeric(14,2),
  tds_inr numeric(14,2),
  other_deductions_inr numeric(14,2),
  do_amount_inr numeric(14,2),
  utr text,
  evidence_type text,
  source_type text,
  payment_notes text,
  excluded_from_post boolean NOT NULL DEFAULT false,
  gmail_references text,
  email_subject text,
  source_attachment text,
  exception_category text,
  exception_detail text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT insurance_recon_events_source_event_id_key UNIQUE (source_event_id),
  CONSTRAINT insurance_recon_events_event_type_check CHECK (
    event_type = ANY (ARRAY['payment_advisory'::text, 'insurance_do'::text, 'exception'::text])
  ),
  CONSTRAINT insurance_recon_events_source_system_check CHECK (
    source_system = ANY (ARRAY['chatgpt_dot'::text, 'xlsx_upload'::text, 'manual'::text])
  )
);

COMMENT ON TABLE public.insurance_recon_events IS
  'BODYSHOP-INS-RECON-001: Append-only mailbox evidence (Dot realtime or batch). Not settlement truth.';

COMMENT ON COLUMN public.insurance_recon_events.source_event_id IS
  'Idempotency key from Dot (gmail message id + row index) or import hash.';

CREATE INDEX idx_insurance_recon_events_match_key_ingested
  ON public.insurance_recon_events (match_key, ingested_at DESC);

CREATE INDEX idx_insurance_recon_events_batch
  ON public.insurance_recon_events (batch_id)
  WHERE batch_id IS NOT NULL;

CREATE INDEX idx_insurance_recon_events_payment_date
  ON public.insurance_recon_events (payment_date DESC NULLS LAST);

CREATE TABLE public.insurance_recon_claim_status (
  match_key text PRIMARY KEY,
  repair_card_id integer REFERENCES public.bodyshop_repair_cards (id) ON DELETE SET NULL,
  match_confidence smallint,
  last_event_at timestamptz,
  action_code text,
  suggested_main numeric(14,2),
  suggested_gst numeric(14,2),
  suggested_tds numeric(14,2),
  suggested_reference text,
  messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.insurance_recon_claim_status IS
  'BODYSHOP-INS-RECON-001: Matcher cache per match_key (populated in DBL-0108 / Wave W4).';

CREATE OR REPLACE FUNCTION public._insurance_recon_infer_excluded(
  p_evidence_type text,
  p_source_type text,
  p_event_type text,
  p_claim_norm text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT
    lower(btrim(COALESCE(p_evidence_type, p_source_type, ''))) IN ('batch control', 'bank advice only')
    OR (
      p_event_type = 'payment_advisory'
      AND nullif(btrim(COALESCE(p_claim_norm, '')), '') IS NULL
      AND lower(btrim(COALESCE(p_evidence_type, ''))) <> 'insurer advice'
    );
$$;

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

  v_insurer := nullif(btrim(p_payload->>'insurer'), '');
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
    batch_id,
    source_event_id,
    source_system,
    schema_version,
    event_type,
    ingested_at,
    insurer,
    claim_raw,
    claim_norm,
    match_key,
    vehicle,
    insured_name,
    payment_date,
    email_date_ist,
    net_inr,
    gross_inr,
    gst_inr,
    tds_inr,
    other_deductions_inr,
    do_amount_inr,
    utr,
    evidence_type,
    source_type,
    payment_notes,
    excluded_from_post,
    gmail_references,
    email_subject,
    source_attachment,
    exception_category,
    exception_detail,
    payload
  ) VALUES (
    (nullif(p_payload->>'batch_id', ''))::bigint,
    v_source_event_id,
    COALESCE(nullif(btrim(p_payload->>'source_system'), ''), 'chatgpt_dot'),
    COALESCE((p_payload->>'schema_version')::smallint, 1),
    v_event_type,
    COALESCE((p_payload->>'ingested_at')::timestamptz, now()),
    v_insurer,
    v_claim_raw,
    v_claim_norm,
    v_match_key,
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
    INSERT INTO public.insurance_recon_claim_status (match_key, last_event_at, updated_at)
    VALUES (v_match_key, now(), now())
    ON CONFLICT (match_key) DO UPDATE
    SET last_event_at = GREATEST(insurance_recon_claim_status.last_event_at, EXCLUDED.last_event_at),
        updated_at = now();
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

COMMENT ON FUNCTION public.ingest_insurance_recon_event(jsonb) IS
  'BODYSHOP-INS-RECON-001: Dot/Edge idempotent event ingest. service_role only.';

CREATE OR REPLACE FUNCTION public.ingest_insurance_recon_batch(p_batch jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_batch_id bigint;
  v_events jsonb;
  v_elem jsonb;
  v_results jsonb := '[]'::jsonb;
  v_one jsonb;
  v_created int := 0;
  v_dup int := 0;
  v_fail int := 0;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT (
       public.is_admin()
       OR public.has_module_modify('bodyshop_recovery')
       OR public.has_module_modify('accounts')
     ) THEN
    RAISE EXCEPTION 'permission denied: batch ingest requires accounts or bodyshop_recovery modify'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.insurance_recon_batches (
    period_start,
    period_end,
    source_filename,
    source_system,
    content_sha256,
    closing_status,
    notes
  ) VALUES (
    (nullif(p_batch->>'period_start', ''))::date,
    (nullif(p_batch->>'period_end', ''))::date,
    nullif(btrim(p_batch->>'source_filename'), ''),
    COALESCE(nullif(btrim(p_batch->>'source_system'), ''), 'xlsx_upload'),
    nullif(btrim(p_batch->>'content_sha256'), ''),
    nullif(btrim(p_batch->>'closing_status'), ''),
    nullif(btrim(p_batch->>'notes'), '')
  )
  RETURNING id INTO v_batch_id;

  v_events := COALESCE(p_batch->'events', '[]'::jsonb);
  IF jsonb_typeof(v_events) <> 'array' THEN
    RAISE EXCEPTION 'events must be a json array' USING ERRCODE = '23514';
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_events)
  LOOP
    BEGIN
      v_one := public.ingest_insurance_recon_event(
        v_elem || jsonb_build_object('batch_id', v_batch_id::text)
      );
      v_results := v_results || jsonb_build_array(v_one);
      IF v_one->>'status' = 'created' THEN
        v_created := v_created + 1;
      ELSIF v_one->>'status' = 'duplicate' THEN
        v_dup := v_dup + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fail := v_fail + 1;
      v_results := v_results || jsonb_build_array(
        jsonb_build_object('status', 'failed', 'error', SQLERRM, 'source_event_id', v_elem->>'source_event_id')
      );
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'batch_id', v_batch_id,
    'created', v_created,
    'duplicate', v_dup,
    'failed', v_fail,
    'results', v_results
  );
END;
$$;

COMMENT ON FUNCTION public.ingest_insurance_recon_batch(jsonb) IS
  'BODYSHOP-INS-RECON-001: XLSX/period batch wrapper; calls ingest_insurance_recon_event per row.';

ALTER TABLE public.insurance_recon_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_claim_status ENABLE ROW LEVEL SECURITY;

CREATE POLICY insurance_recon_batches_select ON public.insurance_recon_batches
  FOR SELECT TO authenticated
  USING (public.insurance_recon_can_view());

CREATE POLICY insurance_recon_events_select ON public.insurance_recon_events
  FOR SELECT TO authenticated
  USING (public.insurance_recon_can_view());

CREATE POLICY insurance_recon_claim_status_select ON public.insurance_recon_claim_status
  FOR SELECT TO authenticated
  USING (public.insurance_recon_can_view());

REVOKE ALL ON public.insurance_recon_batches,
  public.insurance_recon_events,
  public.insurance_recon_claim_status
FROM PUBLIC, anon;

GRANT SELECT ON public.insurance_recon_batches,
  public.insurance_recon_events,
  public.insurance_recon_claim_status
TO authenticated;

GRANT ALL ON public.insurance_recon_batches,
  public.insurance_recon_events,
  public.insurance_recon_claim_status
TO service_role;

REVOKE ALL ON FUNCTION public.ingest_insurance_recon_event(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_insurance_recon_event(jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.ingest_insurance_recon_batch(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ingest_insurance_recon_batch(jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_can_view() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_can_view() TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.normalize_insurance_claim_no(text) TO authenticated, service_role;