-- DBL-0251 — Applied Auto provenance: operational email received from mailbox twin (same message thread + match_key).

CREATE OR REPLACE FUNCTION public.insurance_recon_source_message_thread_key(p_source_event_id text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT nullif(btrim(regexp_replace(COALESCE(p_source_event_id, ''), ':[^:]+$', '')), '');
$$;

COMMENT ON FUNCTION public.insurance_recon_source_message_thread_key IS
  'Gmail/message thread key shared by operational row and mailbox_evidence twin (source_event_id minus last segment). DBL-0251.';

CREATE OR REPLACE FUNCTION public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin(p_operational_event_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_op public.insurance_recon_events%ROWTYPE;
  v_mb public.insurance_recon_events%ROWTYPE;
  v_thread text;
  v_fin_before jsonb;
  v_fin_after jsonb;
  v_day date;
BEGIN
  SELECT * INTO v_op FROM public.insurance_recon_events WHERE id = p_operational_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('hydrated', false, 'reason', 'not_found');
  END IF;

  IF v_op.effective_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('hydrated', false, 'reason', 'not_active');
  END IF;

  IF v_op.event_type NOT IN ('payment_advisory', 'insurance_do') OR v_op.excluded_from_post THEN
    RETURN jsonb_build_object('hydrated', false, 'reason', 'not_operational_financial');
  END IF;

  IF v_op.source_email_received_at IS NOT NULL AND v_op.email_received_precision = 'instant' THEN
    RETURN jsonb_build_object('hydrated', false, 'reason', 'already_has_instant');
  END IF;

  IF v_op.match_key IS NULL OR btrim(v_op.match_key) = '' THEN
    RETURN jsonb_build_object('hydrated', false, 'reason', 'no_match_key');
  END IF;

  v_thread := public.insurance_recon_source_message_thread_key(v_op.source_event_id);
  IF v_thread IS NULL THEN
    RETURN jsonb_build_object('hydrated', false, 'reason', 'no_thread_key');
  END IF;

  SELECT m.*
    INTO v_mb
    FROM public.insurance_recon_events m
   WHERE m.match_key = v_op.match_key
     AND m.effective_status = 'active'
     AND m.event_type = 'mailbox_evidence'
     AND m.source_email_received_at IS NOT NULL
     AND public.insurance_recon_source_message_thread_key(m.source_event_id) = v_thread
   ORDER BY m.source_email_received_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('hydrated', false, 'reason', 'no_mailbox_twin');
  END IF;

  v_fin_before := public.insurance_recon_financial_fingerprint(v_op);
  v_day := public.insurance_recon_sync_email_date_columns(
    v_mb.source_email_received_at,
    v_mb.email_received_precision
  );

  UPDATE public.insurance_recon_events
     SET source_email_received_at = v_mb.source_email_received_at,
         email_received_precision = COALESCE(v_mb.email_received_precision, email_received_precision, 'unknown'),
         email_date_ist = COALESCE(v_day, email_date_ist),
         source_email_date = COALESCE(v_day, source_email_date),
         payload = COALESCE(payload, '{}'::jsonb) || jsonb_build_object(
           'email_received_backfill_at', now(),
           'email_received_backfill_source', 'mailbox_evidence_twin',
           'email_received_mailbox_twin_event_id', v_mb.id,
           'email_received_mailbox_twin_source_event_id', v_mb.source_event_id
         )
   WHERE id = v_op.id;

  SELECT public.insurance_recon_financial_fingerprint(e) INTO v_fin_after
    FROM public.insurance_recon_events e WHERE e.id = v_op.id;

  IF v_fin_after IS DISTINCT FROM v_fin_before THEN
    RAISE EXCEPTION 'mailbox twin hydrate changed financial fingerprint' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.insurance_recon_email_received_audit (
    event_id, source_event_id, correction_kind,
    before_received_at, before_precision,
    after_received_at, after_precision,
    evidence_ref, payload_snapshot
  ) VALUES (
    v_op.id, v_op.source_event_id, 'fill_missing',
    v_op.source_email_received_at, v_op.email_received_precision,
    v_mb.source_email_received_at, COALESCE(v_mb.email_received_precision, 'unknown'),
    v_mb.source_event_id,
    jsonb_build_object(
      'hydrate', 'mailbox_evidence_twin',
      'mailbox_event_id', v_mb.id,
      'financial_fingerprint_before', v_fin_before,
      'financial_fingerprint_after', v_fin_after
    )
  );

  RETURN jsonb_build_object(
    'hydrated', true,
    'operational_event_id', v_op.id,
    'mailbox_event_id', v_mb.id,
    'after_received_at', v_mb.source_email_received_at
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin IS
  'Copy source_email_received_at from excluded mailbox_evidence twin when thread key + match_key match. DBL-0251.';

CREATE OR REPLACE FUNCTION public.insurance_recon_trg_hydrate_email_received_after_ingest()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NEW.effective_status IS DISTINCT FROM 'active' THEN
    RETURN NEW;
  END IF;
  IF NEW.event_type IN ('payment_advisory', 'insurance_do')
     AND NOT NEW.excluded_from_post
     AND NEW.source_email_received_at IS NULL THEN
    PERFORM public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin(NEW.id);
  ELSIF NEW.event_type = 'mailbox_evidence'
        AND NEW.source_email_received_at IS NOT NULL
        AND NEW.match_key IS NOT NULL THEN
    PERFORM public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin(op.id)
      FROM public.insurance_recon_events op
     WHERE op.match_key = NEW.match_key
       AND op.effective_status = 'active'
       AND op.event_type IN ('payment_advisory', 'insurance_do')
       AND NOT op.excluded_from_post
       AND op.source_email_received_at IS NULL
       AND public.insurance_recon_source_message_thread_key(op.source_event_id)
           = public.insurance_recon_source_message_thread_key(NEW.source_event_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS insurance_recon_hydrate_email_received_after_ingest
  ON public.insurance_recon_events;

CREATE TRIGGER insurance_recon_hydrate_email_received_after_ingest
  AFTER INSERT ON public.insurance_recon_events
  FOR EACH ROW
  EXECUTE FUNCTION public.insurance_recon_trg_hydrate_email_received_after_ingest();

-- Historical backfill (idempotent when operational row already has instant received).
DO $$
DECLARE
  v_rec record;
  v_n int := 0;
  v_ok int := 0;
BEGIN
  FOR v_rec IN
    SELECT op.id
      FROM public.insurance_recon_events op
     WHERE op.effective_status = 'active'
       AND op.event_type IN ('payment_advisory', 'insurance_do')
       AND NOT op.excluded_from_post
       AND (op.source_email_received_at IS NULL OR op.email_received_precision = 'unknown')
  LOOP
    v_n := v_n + 1;
    IF (public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin(v_rec.id)->>'hydrated')::boolean THEN
      v_ok := v_ok + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'DBL-0251 mailbox twin hydrate scanned % operational rows, hydrated %', v_n, v_ok;
END;
$$;

-- Enrich path: when duplicate ingest has no timestamp, try mailbox twin before giving up.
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
  v_twin jsonb;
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
    v_twin := public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin(p_event_id);
    IF COALESCE((v_twin->>'hydrated')::boolean, false) THEN
      RETURN v_twin || jsonb_build_object('enriched', true, 'via', 'mailbox_evidence_twin');
    END IF;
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

  RETURN jsonb_build_object('enriched', true, 'kind', v_kind);
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_try_hydrate_operational_email_from_mailbox_twin(bigint) TO service_role;