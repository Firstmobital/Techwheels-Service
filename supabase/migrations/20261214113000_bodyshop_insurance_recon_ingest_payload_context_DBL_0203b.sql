-- DBL-0203b: Persist match_key + claim_norm inside event payload for mailbox partial/derive helpers.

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
  v_payload_stored jsonb;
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

  IF v_event_type = 'mailbox_evidence' THEN
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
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

  v_payload_stored := COALESCE(p_payload, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'match_key', v_match_key,
    'claim_norm', v_claim_norm
  ));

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
    v_payload_stored,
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

UPDATE public.insurance_recon_events e
SET payload = coalesce(e.payload, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'match_key', e.match_key,
      'claim_norm', e.claim_norm
    ))
WHERE e.match_key IS NOT NULL
  AND (
    e.id IN (6617, 4915)
    OR (
      e.event_type IN ('mailbox_evidence', 'exception')
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
      AND NOT (coalesce(e.payload, '{}'::jsonb) ? 'match_key')
    )
  );