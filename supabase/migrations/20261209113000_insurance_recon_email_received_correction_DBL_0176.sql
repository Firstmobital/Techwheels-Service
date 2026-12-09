-- DBL-0176 — Verified correction of wrong email received timestamps; enrichment audit; progress RPC.
-- Metadata only: financial columns on insurance_recon_events are never updated by enrich/ingest duplicate path.

CREATE TABLE IF NOT EXISTS public.insurance_recon_email_received_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id bigint NOT NULL REFERENCES public.insurance_recon_events (id),
  source_event_id text NOT NULL,
  correction_kind text NOT NULL CHECK (
    correction_kind = ANY (ARRAY['fill_missing'::text, 'upgrade_date_only'::text, 'verified_correction'::text])
  ),
  before_received_at timestamptz,
  before_precision text,
  after_received_at timestamptz NOT NULL,
  after_precision text NOT NULL,
  evidence_ref text,
  payload_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_insurance_recon_email_received_audit_event
  ON public.insurance_recon_email_received_audit (event_id, created_at DESC);

COMMENT ON TABLE public.insurance_recon_email_received_audit IS
  'Append-only audit for Gmail received metadata enrich/correct (not financial corrections).';

ALTER TABLE public.insurance_recon_email_received_audit ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.insurance_recon_financial_fingerprint(p_e public.insurance_recon_events)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'event_type', p_e.event_type,
    'net_inr', p_e.net_inr,
    'gross_inr', p_e.gross_inr,
    'gst_inr', p_e.gst_inr,
    'tds_inr', p_e.tds_inr,
    'do_amount_inr', p_e.do_amount_inr,
    'utr', p_e.utr,
    'payment_component', p_e.payment_component,
    'excluded_from_post', p_e.excluded_from_post
  );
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
  v_verified boolean := false;
  v_evidence_ref text;
  v_kind text;
  v_fin_before jsonb;
  v_fin_after jsonb;
  v_before_received_at timestamptz;
  v_before_precision text;
  v_before_source_event_id text;
BEGIN
  SELECT * INTO v_e FROM public.insurance_recon_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'not_found');
  END IF;

  v_fin_before := public.insurance_recon_financial_fingerprint(v_e);

  v_verified := COALESCE((p_payload->>'email_received_correction_verified')::boolean, false);
  v_evidence_ref := nullif(
    btrim(
      COALESCE(
        p_payload->>'email_received_correction_evidence_ref',
        p_payload->>'gmail_references',
        p_payload->>'evidence_ref'
      )
    ),
    ''
  );

  v_before_received_at := v_e.source_email_received_at;
  v_before_precision := v_e.email_received_precision;
  v_before_source_event_id := v_e.source_event_id;

  IF (
    (p_payload ? 'net_inr' AND (p_payload->>'net_inr')::numeric IS DISTINCT FROM v_e.net_inr)
    OR (p_payload ? 'gst_inr' AND (p_payload->>'gst_inr')::numeric IS DISTINCT FROM v_e.gst_inr)
    OR (p_payload ? 'tds_inr' AND (p_payload->>'tds_inr')::numeric IS DISTINCT FROM v_e.tds_inr)
    OR (p_payload ? 'do_amount_inr' AND (p_payload->>'do_amount_inr')::numeric IS DISTINCT FROM v_e.do_amount_inr)
    OR (p_payload ? 'utr' AND nullif(p_payload->>'utr', '') IS DISTINCT FROM v_e.utr)
  ) THEN
    RETURN jsonb_build_object(
      'enriched', false,
      'reason', 'financial_fields_conflict',
      'note', 'Use dotApplyCorrection for financial changes; duplicate ingest may only enrich email_received metadata.'
    );
  END IF;

  SELECT * INTO v_parsed FROM public.insurance_recon_parse_email_received(
    COALESCE(p_payload, '{}'::jsonb) || COALESCE(v_e.payload, '{}'::jsonb)
  ) LIMIT 1;

  IF v_parsed.received_at IS NULL THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'no_timestamp_in_payload');
  END IF;

  IF v_e.source_email_received_at IS NOT NULL THEN
    IF v_parsed.received_at = v_e.source_email_received_at
      AND v_parsed.received_precision = v_e.email_received_precision THEN
      RETURN jsonb_build_object('enriched', false, 'reason', 'no_change');
    END IF;

    IF v_e.email_received_precision = 'instant' AND NOT v_verified THEN
      RETURN jsonb_build_object(
        'enriched', false,
        'reason', 'already_has_instant',
        'hint', 'Set email_received_correction_verified=true and email_received_correction_evidence_ref for verified fixes.'
      );
    END IF;

    IF v_verified AND v_evidence_ref IS NULL THEN
      RETURN jsonb_build_object(
        'enriched', false,
        'reason', 'correction_requires_evidence_ref'
      );
    END IF;

    IF v_e.email_received_precision = 'date_only'
      AND v_parsed.received_precision <> 'instant'
      AND NOT v_verified
      AND v_parsed.received_at::date = v_e.source_email_received_at::date THEN
      RETURN jsonb_build_object('enriched', false, 'reason', 'already_has_date_only');
    END IF;
  END IF;

  IF v_e.source_email_received_at IS NULL THEN
    v_kind := 'fill_missing';
  ELSIF v_verified THEN
    v_kind := 'verified_correction';
  ELSE
    v_kind := 'upgrade_date_only';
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
      'email_received_backfill_source', CASE WHEN v_verified THEN 'verified_correction' ELSE 'duplicate_ingest_enrich' END,
      'email_received_correction_evidence_ref', v_evidence_ref
    )
  WHERE id = p_event_id;

  SELECT public.insurance_recon_financial_fingerprint(e) INTO v_fin_after
  FROM public.insurance_recon_events e
  WHERE e.id = p_event_id;

  IF v_fin_after IS DISTINCT FROM v_fin_before THEN
    RAISE EXCEPTION 'email enrich unexpectedly changed financial fingerprint' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.insurance_recon_email_received_audit (
    event_id,
    source_event_id,
    correction_kind,
    before_received_at,
    before_precision,
    after_received_at,
    after_precision,
    evidence_ref,
    payload_snapshot
  )
  VALUES (
    p_event_id,
    v_before_source_event_id,
    v_kind,
    v_before_received_at,
    v_before_precision,
    v_parsed.received_at,
    v_parsed.received_precision,
    v_evidence_ref,
    jsonb_build_object(
      'financial_fingerprint_before', v_fin_before,
      'financial_fingerprint_after', v_fin_after,
      'request_flags', jsonb_build_object('verified', v_verified)
    )
  );

  RETURN jsonb_build_object(
    'enriched', true,
    'correction_kind', v_kind,
    'event_id', p_event_id,
    'source_email_received_at', v_parsed.received_at,
    'email_received_precision', v_parsed.received_precision,
    'financial_unchanged', true
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_insurance_recon_email_received_progress()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_since constant timestamptz := timestamptz '2026-03-01 00:00:00+05:30';
  v_missing bigint;
  v_instant bigint;
  v_date_only bigint;
  v_unknown bigint;
  v_enriched bigint;
  v_corrections bigint;
  v_last_enrich timestamptz;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT
    count(*) FILTER (
      WHERE e.event_type IN ('payment_advisory', 'insurance_do')
        AND NOT e.excluded_from_post
        AND (e.source_email_received_at IS NULL OR e.email_received_precision = 'unknown')
    ),
    count(*) FILTER (WHERE e.email_received_precision = 'instant'),
    count(*) FILTER (WHERE e.email_received_precision = 'date_only'),
    count(*) FILTER (WHERE e.email_received_precision = 'unknown'),
    count(*) FILTER (WHERE (e.payload ? 'email_received_backfill_at'))
  INTO v_missing, v_instant, v_date_only, v_unknown, v_enriched
  FROM public.insurance_recon_events e
  WHERE e.ingested_at >= v_since
    AND public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*), max(created_at)
  INTO v_corrections, v_last_enrich
  FROM public.insurance_recon_email_received_audit;

  RETURN jsonb_build_object(
    'since', '2026-03-01',
    'operational_missing_received_at', v_missing,
    'precision_instant', v_instant,
    'precision_date_only', v_date_only,
    'precision_unknown', v_unknown,
    'payload_marked_enriched', v_enriched,
    'audit_rows', v_corrections,
    'last_audit_at', v_last_enrich
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_insurance_recon_email_received_progress() TO authenticated, service_role;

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
  v_health jsonb;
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
    count(*) FILTER (WHERE e.email_received_precision = 'instant'),
    count(*) FILTER (WHERE e.email_received_precision = 'date_only')
  INTO v_email_missing, v_email_instant, v_email_date_only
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

  v_health := jsonb_build_object(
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
      'note', 'Missing does not block ingest. Verified corrections: email_received_correction_verified + evidence_ref on duplicate dotIngestEvent.'
    ),
    'email_received_progress', public.get_insurance_recon_email_received_progress(),
    'gmail_worker', jsonb_build_object(
      'status', 'not_required',
      'phase', 'C_deferred',
      'note', 'Dot reads Gmail and submits via MCP; no parallel Techwheels Gmail worker required.'
    )
  );
  RETURN v_health;
END;
$$;