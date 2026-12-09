-- DBL-0175 — Canonical Gmail received timestamps (instant + precision), metadata enrich on duplicate ingest,
-- historical backfill since 2026-03-01, ingest health gap monitoring. Financial columns unchanged.

ALTER TABLE public.insurance_recon_events
  ADD COLUMN IF NOT EXISTS source_email_received_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_received_precision text NOT NULL DEFAULT 'unknown';

ALTER TABLE public.insurance_recon_events
  DROP CONSTRAINT IF EXISTS insurance_recon_events_email_received_precision_check;

ALTER TABLE public.insurance_recon_events
  ADD CONSTRAINT insurance_recon_events_email_received_precision_check CHECK (
    email_received_precision = ANY (ARRAY['instant'::text, 'date_only'::text, 'unknown'::text])
  );

COMMENT ON COLUMN public.insurance_recon_events.source_email_received_at IS
  'Insurer Gmail/message received instant (UTC timestamptz). Distinct from ingested_at and ledger auto-apply.';

COMMENT ON COLUMN public.insurance_recon_events.email_received_precision IS
  'instant = full timestamp; date_only = IST day without time; unknown = missing (UI may show ingest separately).';

CREATE OR REPLACE FUNCTION public.insurance_recon_parse_email_received(p_payload jsonb)
RETURNS TABLE(received_at timestamptz, received_precision text)
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_raw text;
  v_ts timestamptz;
  v_day date;
  v_time text;
  v_ms bigint;
BEGIN
  received_at := NULL;
  received_precision := 'unknown';

  v_raw := nullif(btrim(p_payload->>'source_email_received_at'), '');
  IF v_raw IS NOT NULL THEN
    BEGIN
      v_ts := v_raw::timestamptz;
      received_at := v_ts;
      received_precision := 'instant';
      RETURN NEXT;
      RETURN;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  FOREACH v_raw IN ARRAY ARRAY[
    nullif(btrim(p_payload->>'email_received_at'), ''),
    nullif(btrim(p_payload->>'gmail_received_at'), ''),
    nullif(btrim(p_payload->'gmail'->>'received_at'), ''),
    nullif(btrim(p_payload->'mailbox'->>'received_at'), '')
  ]
  LOOP
    IF v_raw IS NULL THEN
      CONTINUE;
    END IF;
    BEGIN
      v_ts := v_raw::timestamptz;
      received_at := v_ts;
      received_precision := 'instant';
      RETURN NEXT;
      RETURN;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;

  v_ms := nullif(p_payload->'gmail'->>'internalDate', '')::bigint;
  IF v_ms IS NULL THEN
    v_ms := nullif(p_payload->>'gmail_internal_date_ms', '')::bigint;
  END IF;
  IF v_ms IS NOT NULL AND v_ms > 0 THEN
    received_at := to_timestamp(v_ms / 1000.0);
    received_precision := 'instant';
    RETURN NEXT;
    RETURN;
  END IF;

  v_day := COALESCE(
    (nullif(btrim(p_payload->>'source_email_date'), ''))::date,
    (nullif(btrim(p_payload->>'email_date_ist'), ''))::date,
    (nullif(btrim(p_payload->>'received_india_date'), ''))::date
  );
  v_time := nullif(btrim(COALESCE(p_payload->>'source_email_time_ist', p_payload->>'email_time_ist')), '');
  IF v_day IS NOT NULL THEN
    IF v_time IS NOT NULL AND v_time ~ '^\d{1,2}:\d{2}' THEN
      BEGIN
        received_at :=
          (to_char(v_day, 'YYYY-MM-DD') || ' ' || v_time)::timestamp AT TIME ZONE 'Asia/Kolkata';
        received_precision := 'instant';
        RETURN NEXT;
        RETURN;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    received_at := (to_char(v_day, 'YYYY-MM-DD') || ' 12:00:00')::timestamp AT TIME ZONE 'Asia/Kolkata';
    received_precision := 'date_only';
    RETURN NEXT;
    RETURN;
  END IF;

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_sync_email_date_columns(
  p_received_at timestamptz,
  p_precision text
)
RETURNS date
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_received_at IS NULL THEN NULL::date
    ELSE (timezone('Asia/Kolkata', p_received_at))::date
  END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_try_enrich_event_email_received(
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
  v_parsed record;
  v_day date;
BEGIN
  SELECT * INTO v_e FROM public.insurance_recon_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'not_found');
  END IF;

  SELECT * INTO v_parsed FROM public.insurance_recon_parse_email_received(
    COALESCE(p_payload, '{}'::jsonb) || COALESCE(v_e.payload, '{}'::jsonb)
  ) LIMIT 1;

  IF v_parsed.received_at IS NULL THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'no_timestamp_in_payload');
  END IF;

  IF v_e.source_email_received_at IS NOT NULL THEN
    IF v_e.email_received_precision = 'instant' THEN
      RETURN jsonb_build_object('enriched', false, 'reason', 'already_has_instant');
    END IF;
    IF v_e.email_received_precision = 'date_only' AND v_parsed.received_precision <> 'instant' THEN
      RETURN jsonb_build_object('enriched', false, 'reason', 'already_has_date_only');
    END IF;
  END IF;

  v_day := public.insurance_recon_sync_email_date_columns(v_parsed.received_at, v_parsed.received_precision);

  UPDATE public.insurance_recon_events
  SET
    source_email_received_at = v_parsed.received_at,
    email_received_precision = v_parsed.received_precision,
    email_date_ist = COALESCE(v_day, email_date_ist),
    source_email_date = COALESCE(v_day, source_email_date),
    payload = COALESCE(payload, '{}'::jsonb) || jsonb_build_object(
      'email_received_backfill_at', now(),
      'email_received_backfill_source', 'duplicate_ingest_enrich'
    )
  WHERE id = p_event_id;

  RETURN jsonb_build_object(
    'enriched', true,
    'event_id', p_event_id,
    'source_email_received_at', v_parsed.received_at,
    'email_received_precision', v_parsed.received_precision
  );
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_try_enrich_event_email_received(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_try_enrich_event_email_received(bigint, jsonb) TO service_role;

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
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_existing,
      'source_event_id', v_source_event_id,
      'email_metadata_enrich', v_enrich,
      'readback', public.verify_insurance_recon_ingest_readback(v_existing)
    );
  END IF;

  v_strict_infer := public.insurance_recon_strict_payment_component_ingest_enabled();
  v_canonical_ingest := public.insurance_recon_match_key_canonical_ingest_enabled();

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
  IF p_payload ? 'excluded_from_post' AND jsonb_typeof(p_payload->'excluded_from_post') = 'boolean' THEN
    v_excluded := (p_payload->>'excluded_from_post')::boolean;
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
  IF v_strict_infer THEN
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

-- Historical backfill since 1 Mar 2026 (metadata only; no financial column changes).
UPDATE public.insurance_recon_events e
SET
  source_email_received_at = (to_char(COALESCE(e.source_email_date, e.email_date_ist), 'YYYY-MM-DD') || ' 12:00:00')::timestamp
    AT TIME ZONE 'Asia/Kolkata',
  email_received_precision = 'date_only'
WHERE e.ingested_at >= timestamptz '2026-03-01 00:00:00+05:30'
  AND e.source_email_received_at IS NULL
  AND COALESCE(e.source_email_date, e.email_date_ist) IS NOT NULL
  AND public.insurance_recon_event_is_operational(e.source_event_id);

UPDATE public.insurance_recon_events AS tgt
SET
  source_email_received_at = sub.received_at,
  email_received_precision = sub.received_precision,
  email_date_ist = COALESCE(
    public.insurance_recon_sync_email_date_columns(sub.received_at, sub.received_precision),
    tgt.email_date_ist
  ),
  source_email_date = COALESCE(
    public.insurance_recon_sync_email_date_columns(sub.received_at, sub.received_precision),
    tgt.source_email_date
  )
FROM (
  SELECT
    e.id,
    p.received_at,
    p.received_precision
  FROM public.insurance_recon_events e
  CROSS JOIN LATERAL public.insurance_recon_parse_email_received(COALESCE(e.payload, '{}'::jsonb)) p
  WHERE e.ingested_at >= timestamptz '2026-03-01 00:00:00+05:30'
    AND e.source_email_received_at IS NULL
    AND p.received_at IS NOT NULL
    AND public.insurance_recon_event_is_operational(e.source_event_id)
) AS sub
WHERE tgt.id = sub.id;

CREATE OR REPLACE FUNCTION public.get_insurance_recon_ingest_health()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_last_ingest timestamptz;
  v_today_count bigint;
  v_total_events bigint;
  v_needs_action bigint;
  v_last_refresh timestamptz;
  v_refresh_fail timestamptz;
  v_latest_event_id bigint;
  v_latest_error text;
  v_c30 bigint; v_c1h bigint; v_c6h bigint; v_c24h bigint;
  v_email_missing bigint;
  v_email_date_only bigint;
  v_email_instant bigint;
  v_since constant timestamptz := timestamptz '2026-03-01 00:00:00+05:30';
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT max(ingested_at) INTO v_last_ingest
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT max(id) INTO v_latest_event_id
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*) INTO v_today_count
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.ingested_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata');

  SELECT count(*) INTO v_total_events
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*) FILTER (WHERE ingested_at > now() - interval '30 minutes'),
    count(*) FILTER (WHERE ingested_at > now() - interval '1 hour'),
    count(*) FILTER (WHERE ingested_at > now() - interval '6 hours'),
    count(*) FILTER (WHERE ingested_at > now() - interval '24 hours')
  INTO v_c30, v_c1h, v_c6h, v_c24h
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT
    count(*) FILTER (
      WHERE e.event_type IN ('payment_advisory', 'insurance_do')
        AND NOT e.excluded_from_post
        AND (e.source_email_received_at IS NULL OR e.email_received_precision = 'unknown')
    ),
    count(*) FILTER (WHERE e.email_received_precision = 'date_only'),
    count(*) FILTER (WHERE e.email_received_precision = 'instant')
  INTO v_email_missing, v_email_date_only, v_email_instant
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.ingested_at >= v_since;

  SELECT count(*) INTO v_needs_action
  FROM public.insurance_recon_claim_status cs
  WHERE cs.action_code IS NOT NULL AND cs.action_code <> 'OK';

  SELECT max(created_at) INTO v_last_refresh
  FROM public.insurance_recon_oauth_audit a WHERE a.event = 'token_refreshed';

  SELECT max(created_at) INTO v_refresh_fail
  FROM public.insurance_recon_oauth_audit a WHERE a.event = 'refresh_failed';

  SELECT a.error_code INTO v_latest_error
  FROM public.insurance_recon_oauth_audit a
  WHERE a.error_code IS NOT NULL
  ORDER BY a.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'mcp_oauth_last_refresh_at', v_last_refresh,
    'mcp_oauth_last_refresh_failed_at', v_refresh_fail,
    'last_api_ingest_at', v_last_ingest,
    'latest_event_id', v_latest_event_id,
    'events_ingested_today', v_today_count,
    'events_last_30m', v_c30,
    'events_last_1h', v_c1h,
    'events_last_6h', v_c6h,
    'events_last_24h', v_c24h,
    'total_raw_events', v_total_events,
    'unique_claims_needs_action', v_needs_action,
    'latest_oauth_error_code', v_latest_error,
    'ingestion_path', 'dot_mcp',
    'email_received_monitoring', jsonb_build_object(
      'since', '2026-03-01',
      'operational_missing_received_at', v_email_missing,
      'precision_instant', v_email_instant,
      'precision_date_only', v_email_date_only,
      'note', 'Missing timestamp does not block ingest; Dot may enrich via duplicate dotIngestEvent with source_email_received_at.'
    ),
    'gmail_worker', jsonb_build_object(
      'status', 'not_required',
      'phase', 'C_deferred',
      'note', 'Dot reads Gmail and submits via MCP; no parallel Techwheels Gmail worker required.'
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_insurance_recon_ingest_readback(p_event_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_e public.insurance_recon_events%ROWTYPE;
  v_state jsonb;
BEGIN
  SELECT * INTO v_e FROM public.insurance_recon_events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'event_not_found');
  END IF;
  IF v_e.match_key IS NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'event_id', p_event_id,
      'note', 'no match_key',
      'source_email_received_at', v_e.source_email_received_at,
      'email_received_precision', v_e.email_received_precision,
      'ingested_at', v_e.ingested_at
    );
  END IF;

  v_state := public.get_insurance_recon_claim_state(v_e.match_key);
  RETURN jsonb_build_object(
    'ok', true,
    'event_id', p_event_id,
    'source_event_id', v_e.source_event_id,
    'match_key', v_e.match_key,
    'source_email_received_at', v_e.source_email_received_at,
    'email_received_precision', v_e.email_received_precision,
    'ingested_at', v_e.ingested_at,
    'claim_state', v_state
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.insurance_recon_parse_email_received(jsonb) TO authenticated, service_role;