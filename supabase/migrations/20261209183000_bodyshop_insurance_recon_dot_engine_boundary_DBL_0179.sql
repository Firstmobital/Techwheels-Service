-- DBL-0179 — Restore Dot capture vs engine interpretation boundary.
-- Dot: ingest all mailbox communications (incl. mailbox_evidence + extracted_payment).
-- Engine: derive effective MAIN/GST/TDS from stored evidence; auto-apply gap rules unchanged.

ALTER TABLE public.insurance_recon_events
  DROP CONSTRAINT IF EXISTS insurance_recon_events_event_type_check;

ALTER TABLE public.insurance_recon_events
  ADD CONSTRAINT insurance_recon_events_event_type_check CHECK (
    event_type = ANY (
      ARRAY[
        'payment_advisory'::text,
        'insurance_do'::text,
        'exception'::text,
        'mailbox_evidence'::text
      ]
    )
  );

COMMENT ON COLUMN public.insurance_recon_events.event_type IS
  'payment_advisory|insurance_do|exception|mailbox_evidence (capture-only; engine interprets extracted_payment).';

CREATE OR REPLACE FUNCTION public.insurance_recon_engine_interpret_extracted_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(
    (
      SELECT value = 'true'
      FROM public.insurance_recon_settings s
      WHERE s.key = 'engine_interpret_extracted_payment'
      LIMIT 1
    ),
    true
  );
$$;

INSERT INTO public.insurance_recon_settings (key, value)
VALUES ('engine_interpret_extracted_payment', 'true')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

CREATE OR REPLACE FUNCTION public.insurance_recon_normalize_extracted_payment(p_payload jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_payload IS NULL OR NOT (p_payload ? 'extracted_payment') THEN NULL
    ELSE p_payload->'extracted_payment'
  END;
$$;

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
SET search_path TO 'public'
AS $$
  SELECT
    lower(btrim(p_event_type)) = 'mailbox_evidence'
    OR lower(btrim(COALESCE(p_evidence_type, p_source_type, ''))) IN ('batch control', 'bank advice only')
    OR (
      p_event_type = 'payment_advisory'
      AND nullif(btrim(COALESCE(p_claim_norm, '')), '') IS NULL
      AND lower(btrim(COALESCE(p_evidence_type, ''))) <> 'insurer advice'
    );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_try_enrich_event_extracted_payment(
  p_event_id bigint,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_e public.insurance_recon_events%ROWTYPE;
  v_in jsonb;
  v_merged jsonb;
  v_match_key text;
  v_main numeric;
  v_tds numeric;
  v_gst_pay numeric;
  v_def_gst numeric;
  v_utr text;
BEGIN
  SELECT * INTO v_e FROM public.insurance_recon_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'not_found');
  END IF;

  IF v_e.event_type NOT IN ('mailbox_evidence', 'exception', 'payment_advisory', 'insurance_do') THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'unsupported_event_type');
  END IF;

  v_in := public.insurance_recon_normalize_extracted_payment(COALESCE(p_payload, '{}'::jsonb));
  IF v_in IS NULL THEN
    v_in := public.insurance_recon_normalize_extracted_payment(COALESCE(v_e.payload, '{}'::jsonb));
  END IF;
  IF v_in IS NULL THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'no_extracted_payment');
  END IF;

  v_merged := COALESCE(v_e.payload, '{}'::jsonb) || COALESCE(p_payload, '{}'::jsonb);
  IF NOT (v_merged ? 'extracted_payment') THEN
    v_merged := v_merged || jsonb_build_object('extracted_payment', v_in);
  END IF;

  v_main := nullif(v_in->>'main_inr', '')::numeric;
  v_tds := nullif(v_in->>'tds_inr', '')::numeric;
  v_gst_pay := nullif(v_in->>'gst_payment_inr', '')::numeric;
  v_def_gst := nullif(v_in->>'deferred_gst_liability_inr', '')::numeric;
  v_utr := nullif(btrim(COALESCE(p_payload->>'utr', v_in->>'utr', v_e.utr)), '');

  UPDATE public.insurance_recon_events
  SET
    payload = v_merged || jsonb_build_object(
      'extracted_payment_enriched_at', now(),
      'extracted_payment_enrich_source', 'duplicate_ingest_enrich'
    ),
    utr = COALESCE(v_e.utr, v_utr),
    net_inr = COALESCE(v_e.net_inr, v_main),
    tds_inr = COALESCE(v_e.tds_inr, v_tds),
    gst_inr = CASE
      WHEN coalesce(v_def_gst, 0) > 0.01 AND coalesce(v_gst_pay, 0) <= 0.01 THEN v_e.gst_inr
      ELSE COALESCE(v_e.gst_inr, v_gst_pay)
    END,
    liability_amount_inr = COALESCE(
      v_e.liability_amount_inr,
      v_def_gst,
      nullif(v_in->>'deferred_gst_liability_inr', '')::numeric
    )
  WHERE id = p_event_id
  RETURNING match_key INTO v_match_key;

  IF v_match_key IS NOT NULL THEN
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object(
    'enriched', true,
    'event_id', p_event_id,
    'extracted_payment', v_in
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_try_enrich_event_payment_reference(
  p_event_id bigint,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_e public.insurance_recon_events%ROWTYPE;
  v_candidate text;
  v_merged jsonb;
  v_match_key text;
BEGIN
  SELECT * INTO v_e FROM public.insurance_recon_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'not_found');
  END IF;

  IF nullif(btrim(v_e.utr), '') IS NOT NULL THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'already_has_utr');
  END IF;

  IF v_e.event_type = 'payment_advisory' AND v_e.excluded_from_post THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'not_postable_advice');
  END IF;

  v_merged := COALESCE(p_payload, '{}'::jsonb) || COALESCE(v_e.payload, '{}'::jsonb);

  v_candidate := nullif(btrim(p_payload->>'utr'), '');
  IF v_candidate IS NULL THEN v_candidate := nullif(btrim(v_merged->>'utr'), ''); END IF;
  IF v_candidate IS NULL THEN
    v_candidate := nullif(btrim(v_merged->'extracted_payment'->>'utr'), '');
  END IF;
  IF v_candidate IS NULL THEN v_candidate := nullif(btrim(v_merged->>'payment_utr'), ''); END IF;
  IF v_candidate IS NULL THEN
    v_candidate := public.insurance_recon_extract_utr_from_text(
      COALESCE(nullif(btrim(p_payload->>'payment_notes'), ''), v_e.payment_notes)
    );
  END IF;

  IF v_candidate IS NULL OR btrim(v_candidate) = '' THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'no_reference_in_payload');
  END IF;

  UPDATE public.insurance_recon_events
  SET
    utr = v_candidate,
    payload = COALESCE(payload, '{}'::jsonb) || jsonb_build_object(
      'payment_reference_backfill_at', now(),
      'payment_reference_backfill_source', 'duplicate_ingest_enrich'
    )
  WHERE id = p_event_id
  RETURNING match_key INTO v_match_key;

  IF v_match_key IS NOT NULL THEN
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object('enriched', true, 'event_id', p_event_id, 'utr', v_candidate);
END;
$$;

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_engine_extracted_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH extracted AS (
    SELECT
      e.id,
      e.utr,
      e.payment_date,
      e.payment_component,
      public.insurance_recon_normalize_extracted_payment(e.payload) AS xp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type IN ('mailbox_evidence', 'exception')
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
      AND public.insurance_recon_engine_interpret_extracted_enabled()
  ),
  shaped AS (
    SELECT
      x.id,
      x.utr,
      x.payment_date,
      x.payment_component,
      nullif(x.xp->>'main_inr', '')::numeric AS main_inr,
      nullif(x.xp->>'tds_inr', '')::numeric AS tds_inr,
      nullif(x.xp->>'gst_payment_inr', '')::numeric AS gst_payment_inr,
      nullif(x.xp->>'deferred_gst_liability_inr', '')::numeric AS deferred_gst_liability_inr,
      public.insurance_recon_financial_duplicate_fingerprint(
        x.utr,
        nullif(x.xp->>'main_inr', '')::numeric,
        nullif(x.xp->>'gst_payment_inr', '')::numeric,
        'MAIN',
        x.payment_date
      ) AS fin_fp
    FROM extracted x
  ),
  advisory_fp AS (
    SELECT DISTINCT public.insurance_recon_financial_duplicate_fingerprint(
      e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
    ) AS fin_fp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND NOT e.excluded_from_post
      AND public.insurance_recon_event_is_operational(e.source_event_id)
  ),
  deduped AS (
    SELECT s.*
    FROM shaped s
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR s.fin_fp IS NULL
      OR s.fin_fp NOT IN (SELECT fin_fp FROM advisory_fp)
      OR s.id = (SELECT min(s2.id) FROM shaped s2 WHERE s2.fin_fp = s.fin_fp)
  )
  SELECT coalesce(sum(
    CASE p_component
      WHEN 'MAIN' THEN coalesce(d.main_inr, 0)
      WHEN 'TDS' THEN coalesce(d.tds_inr, 0)
      WHEN 'GST' THEN
        CASE
          WHEN coalesce(d.deferred_gst_liability_inr, 0) > 0.01
            AND coalesce(d.gst_payment_inr, 0) <= 0.01 THEN 0
          ELSE coalesce(d.gst_payment_inr, 0)
        END
      ELSE 0
    END
  ), 0)
  FROM deduped d;
$$;

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_effective_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH base AS (
    SELECT
      e.id, e.event_type, e.payment_component, e.net_inr, e.net_advised_inr, e.gst_inr, e.tds_inr,
      e.liability_amount_inr, e.do_amount_inr, e.excluded_from_post, e.source_event_id,
      e.gmail_references, e.payment_notes, e.payload,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp,
      CASE WHEN public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
        public.insurance_recon_p2_infer_payment_component(
          e.payment_component, e.source_event_id, e.net_inr, e.gst_inr,
          e.gmail_references, e.payment_notes, e.payload
        )
      ELSE NULL END AS p2_inferred,
      public.insurance_recon_p5_split_rules_active_for_key(p_match_key) AS p5_on
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND NOT (
        e.event_type = 'exception'
        OR e.event_type = 'mailbox_evidence'
        OR (e.event_type = 'payment_advisory' AND COALESCE(e.excluded_from_post, false))
      )
  ),
  deduped AS (
    SELECT b.* FROM base b
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR b.fin_fp IS NULL
      OR b.id = (SELECT min(b2.id) FROM base b2 WHERE b2.fin_fp = b.fin_fp)
  ),
  core AS (
    SELECT COALESCE(sum(
      CASE p_component
        WHEN 'MAIN' THEN
          CASE
            WHEN deduped.event_type = 'insurance_do' THEN 0
            WHEN deduped.p2_inferred IS NOT NULL THEN
              public.insurance_recon_p2_event_main_inr(
                deduped.p2_inferred, deduped.net_inr, deduped.net_advised_inr, deduped.gst_inr, deduped.p5_on
              )
            WHEN deduped.payment_component = 'GST_ONLY' THEN 0
            WHEN deduped.payment_component = 'MAIN' THEN COALESCE(deduped.net_advised_inr, deduped.net_inr)
            WHEN deduped.payment_component IS NULL AND deduped.event_type = 'payment_advisory'
              AND NOT (COALESCE(deduped.gst_inr, 0) > 0.01
                AND abs(COALESCE(deduped.net_inr, 0) - COALESCE(deduped.gst_inr, 0)) <= 0.02)
              THEN COALESCE(deduped.net_advised_inr, deduped.net_inr)
            ELSE 0
          END
        WHEN 'GST' THEN
          CASE
            WHEN deduped.event_type <> 'payment_advisory' THEN 0
            WHEN deduped.p2_inferred IS NOT NULL THEN
              public.insurance_recon_p2_event_gst_inr(
                deduped.p2_inferred, deduped.net_inr, deduped.gst_inr, deduped.payload
              )
            ELSE COALESCE(deduped.gst_inr, 0)
          END
        WHEN 'TDS' THEN
          CASE WHEN deduped.event_type = 'insurance_do' THEN 0 ELSE COALESCE(deduped.tds_inr, 0) END
        WHEN 'LIABILITY' THEN
          COALESCE(deduped.liability_amount_inr, deduped.do_amount_inr,
            CASE WHEN deduped.event_type = 'insurance_do' THEN deduped.net_inr END)
        ELSE 0
      END
    ), 0) AS amt
    FROM deduped
  )
  SELECT round(
    coalesce((SELECT amt FROM core), 0)
    + coalesce(public.sum_insurance_recon_engine_extracted_component(p_match_key, p_component), 0),
    2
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
  v_payment_component text;
  v_email_date date;
  v_email_received_at timestamptz;
  v_email_precision text := 'unknown';
  v_supersedes bigint;
  v_component_inferred text;
  v_strict_infer boolean;
  v_canonical_ingest boolean;
  v_enrich jsonb;
  v_utr_enrich jsonb;
  v_extract_enrich jsonb;
  v_warn_missing_email_ts boolean := false;
  v_parsed record;
BEGIN
  v_source_event_id := nullif(btrim(p_payload->>'source_event_id'), '');
  IF v_source_event_id IS NULL THEN
    RAISE EXCEPTION 'source_event_id is required' USING ERRCODE = '23514';
  END IF;

  SELECT id INTO v_existing
  FROM public.insurance_recon_events
  WHERE source_event_id = v_source_event_id;

  IF v_existing IS NOT NULL THEN
    v_enrich := public.insurance_recon_try_enrich_event_email_received(v_existing, p_payload);
    v_utr_enrich := public.insurance_recon_try_enrich_event_payment_reference(v_existing, p_payload);
    v_extract_enrich := public.insurance_recon_try_enrich_event_extracted_payment(v_existing, p_payload);
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_existing,
      'source_event_id', v_source_event_id,
      'email_metadata_enrich', v_enrich,
      'payment_reference_enrich', v_utr_enrich,
      'extracted_payment_enrich', v_extract_enrich,
      'readback', public.verify_insurance_recon_ingest_readback(v_existing)
    );
  END IF;

  v_strict_infer := public.insurance_recon_strict_payment_component_ingest_enabled();
  v_canonical_ingest := public.insurance_recon_match_key_canonical_ingest_enabled();

  v_event_type := lower(btrim(COALESCE(p_payload->>'event_type', 'payment_advisory')));
  IF v_event_type NOT IN ('payment_advisory', 'insurance_do', 'exception', 'mailbox_evidence') THEN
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

  IF v_canonical_ingest AND v_insurer IS NOT NULL AND v_claim_norm IS NOT NULL THEN
    v_match_key := public.insurance_recon_build_match_key(v_insurer, v_claim_norm);
  ELSE
    v_match_key := nullif(btrim(p_payload->>'match_key'), '');
    IF v_match_key IS NULL AND v_insurer IS NOT NULL AND v_claim_norm IS NOT NULL THEN
      v_match_key := v_insurer || '|' || v_claim_norm;
    END IF;
  END IF;

  IF v_match_key IS NULL THEN
    v_match_key := nullif(btrim(p_payload->>'match_key'), '');
  END IF;

  v_evidence := nullif(btrim(COALESCE(p_payload->>'evidence_type', p_payload->>'source_type')), '');
  v_excluded := public._insurance_recon_infer_excluded(
    v_evidence, p_payload->>'source_type', v_event_type, v_claim_norm
  );
  IF v_event_type = 'mailbox_evidence' THEN
    v_excluded := true;
  END IF;
  IF p_payload ? 'excluded_from_post' AND jsonb_typeof(p_payload->'excluded_from_post') = 'boolean' THEN
    v_excluded := (p_payload->>'excluded_from_post')::boolean;
    IF v_event_type = 'mailbox_evidence' THEN
      v_excluded := true;
    END IF;
  END IF;

  SELECT * INTO v_parsed FROM public.insurance_recon_parse_email_received(p_payload) LIMIT 1;
  v_email_received_at := v_parsed.received_at;
  v_email_precision := COALESCE(v_parsed.received_precision, 'unknown');

  v_email_date := COALESCE(
    public.insurance_recon_sync_email_date_columns(v_email_received_at, v_email_precision),
    (nullif(p_payload->>'source_email_date', ''))::date,
    (nullif(p_payload->>'email_date_ist', ''))::date
  );
  IF v_email_date IS NOT NULL AND v_email_received_at IS NULL THEN
    v_email_received_at := (to_char(v_email_date, 'YYYY-MM-DD') || ' 12:00:00')::timestamp AT TIME ZONE 'Asia/Kolkata';
    v_email_precision := 'date_only';
  END IF;

  IF v_email_date IS NOT NULL AND v_email_date > (current_date + 1) THEN
    RAISE EXCEPTION 'source email date cannot be in the future' USING ERRCODE = '23514';
  END IF;
  IF v_email_received_at IS NOT NULL AND v_email_received_at > (now() + interval '36 hours') THEN
    RAISE EXCEPTION 'source email received timestamp cannot be in the future' USING ERRCODE = '23514';
  END IF;

  v_payment_component := nullif(btrim(p_payload->>'payment_component'), '');
  IF v_strict_infer AND v_event_type NOT IN ('mailbox_evidence') THEN
    v_component_inferred := public.insurance_recon_infer_payment_component(
      v_event_type,
      (nullif(p_payload->>'net_inr', ''))::numeric,
      (nullif(p_payload->>'gst_inr', ''))::numeric,
      v_excluded
    );
    IF v_payment_component IS NULL THEN
      v_payment_component := v_component_inferred;
    END IF;
  END IF;

  v_supersedes := (nullif(p_payload->>'supersedes_event_id', ''))::bigint;

  IF v_event_type IN ('payment_advisory', 'insurance_do')
    AND NOT v_excluded
    AND v_email_received_at IS NULL
    AND public.insurance_recon_event_is_operational(v_source_event_id) THEN
    v_warn_missing_email_ts := true;
  END IF;

  INSERT INTO public.insurance_recon_events (
    batch_id, source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, vehicle, insured_name,
    payment_date, email_date_ist, net_inr, gross_inr, gst_inr, tds_inr, other_deductions_inr,
    do_amount_inr, utr, evidence_type, source_type, payment_notes, excluded_from_post,
    gmail_references, email_subject, source_attachment, exception_category, exception_detail, payload,
    payment_component, liability_amount_inr, gross_advised_inr, net_advised_inr,
    source_email_date, idempotency_key, supersedes_event_id,
    source_email_received_at, email_received_precision
  ) VALUES (
    (nullif(p_payload->>'batch_id', ''))::bigint,
    v_source_event_id,
    COALESCE(nullif(btrim(p_payload->>'source_system'), ''), 'chatgpt_dot'),
    COALESCE((p_payload->>'schema_version')::smallint, 2),
    v_event_type,
    COALESCE((nullif(p_payload->>'ingested_at', ''))::timestamptz, now()),
    v_insurer, v_claim_raw, v_claim_norm, v_match_key,
    nullif(btrim(p_payload->>'vehicle'), ''),
    nullif(btrim(p_payload->>'insured_name'), ''),
    (nullif(p_payload->>'payment_date', ''))::date,
    v_email_date,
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
    COALESCE(p_payload, '{}'::jsonb),
    v_payment_component,
    (nullif(p_payload->>'liability_amount_inr', ''))::numeric,
    (nullif(p_payload->>'gross_advised_inr', ''))::numeric,
    (nullif(p_payload->>'net_advised_inr', ''))::numeric,
    v_email_date,
    COALESCE(nullif(btrim(p_payload->>'idempotency_key'), ''), v_source_event_id),
    v_supersedes,
    v_email_received_at,
    v_email_precision
  )
  RETURNING id INTO v_id;

  IF v_supersedes IS NOT NULL THEN
    UPDATE public.insurance_recon_events
    SET effective_status = 'superseded', record_version = record_version + 1
    WHERE id = v_supersedes AND effective_status = 'active';
  END IF;

  IF v_match_key IS NOT NULL THEN
    INSERT INTO public.insurance_recon_claim_status (match_key, last_event_at, updated_at)
    VALUES (v_match_key, now(), now())
    ON CONFLICT (match_key) DO UPDATE
    SET last_event_at = GREATEST(insurance_recon_claim_status.last_event_at, EXCLUDED.last_event_at),
        updated_at = now();
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object(
    'status', 'created',
    'event_id', v_id,
    'source_event_id', v_source_event_id,
    'match_key', v_match_key,
    'excluded_from_post', v_excluded,
    'payment_component', v_payment_component,
    'source_email_received_at', v_email_received_at,
    'email_received_precision', v_email_precision,
    'warn_missing_email_received', v_warn_missing_email_ts,
    'readback', public.verify_insurance_recon_ingest_readback(v_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_interpreted_keys(p_limit integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
BEGIN
  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE e.match_key IS NOT NULL
      AND e.effective_status = 'active'
      AND e.event_type IN ('mailbox_evidence', 'exception')
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
    ORDER BY 1
    LIMIT greatest(p_limit, 1)
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('refreshed_match_keys', v_n);
END;
$$;

REVOKE ALL ON FUNCTION public.sum_insurance_recon_engine_extracted_component(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sum_insurance_recon_engine_extracted_component(text, text) TO service_role;
REVOKE ALL ON FUNCTION public.insurance_recon_try_enrich_event_extracted_payment(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_try_enrich_event_extracted_payment(bigint, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.sync_bodyshop_insurance_recon_interpreted_keys(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_bodyshop_insurance_recon_interpreted_keys(integer) TO service_role;