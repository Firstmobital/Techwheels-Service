-- BODYSHOP-INS-RECON-001 E2/E3 — ingest v2, matcher v3 effective sums, read-back, correction finalize

CREATE TABLE IF NOT EXISTS public.insurance_recon_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.insurance_recon_settings (key, value)
VALUES ('matcher_version', 'v2')
ON CONFLICT (key) DO NOTHING;

COMMENT ON TABLE public.insurance_recon_settings IS
  'E3: Feature flags. matcher_version v2|v3 — default v2 until production gate.';

ALTER TABLE public.insurance_recon_claim_status
  ADD COLUMN IF NOT EXISTS effective_main numeric(14,2),
  ADD COLUMN IF NOT EXISTS effective_gst numeric(14,2),
  ADD COLUMN IF NOT EXISTS effective_tds numeric(14,2),
  ADD COLUMN IF NOT EXISTS effective_liability_inr numeric(14,2),
  ADD COLUMN IF NOT EXISTS matcher_version_used text,
  ADD COLUMN IF NOT EXISTS integrity_flags jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.insurance_recon_matcher_version()
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT value FROM public.insurance_recon_settings WHERE key = 'matcher_version'),
    'v2'
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_effective_liability_inr(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (
      SELECT COALESCE(
        e.liability_amount_inr,
        e.do_amount_inr,
        CASE WHEN e.event_type = 'insurance_do' THEN e.net_inr END
      )
      FROM public.insurance_recon_events e
      WHERE e.match_key = p_match_key
        AND e.event_type = 'insurance_do'
        AND e.effective_status = 'active'
        AND public.insurance_recon_event_is_operational(e.source_event_id)
      ORDER BY
        COALESCE(e.source_email_date, e.email_date_ist, e.payment_date, e.ingested_at::date) DESC NULLS LAST,
        e.id DESC
      LIMIT 1
    ),
    0
  );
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
  SELECT CASE p_component
    WHEN 'LIABILITY' THEN public.insurance_recon_effective_liability_inr(p_match_key)
    ELSE COALESCE(
      (
        SELECT sum(
          CASE p_component
            WHEN 'MAIN' THEN
              CASE
                WHEN e.event_type <> 'payment_advisory' THEN 0
                WHEN COALESCE(e.payment_component, public.insurance_recon_infer_payment_component(
                  e.event_type, e.net_inr, e.gst_inr, e.excluded_from_post
                )) = 'GST_ONLY' THEN 0
                WHEN COALESCE(e.payment_component, 'MAIN') = 'MAIN' THEN
                  COALESCE(e.net_advised_inr, e.net_inr, 0)
                ELSE 0
              END
            WHEN 'GST' THEN
              CASE
                WHEN e.event_type = 'payment_advisory'
                  AND COALESCE(e.excluded_from_post, false) = false
                  THEN COALESCE(e.gst_inr, 0)
                ELSE 0
              END
            WHEN 'TDS' THEN
              CASE
                WHEN e.event_type IN ('payment_advisory', 'insurance_do')
                  AND COALESCE(e.excluded_from_post, false) = false
                  THEN COALESCE(e.tds_inr, 0)
                ELSE 0
              END
            ELSE 0
          END
        )
        FROM public.insurance_recon_events e
        WHERE e.match_key = p_match_key
          AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
      ),
      0
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_insurance_recon_correction(p_correction_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_row public.insurance_recon_corrections%ROWTYPE;
  v_match_key text;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.insurance_recon_corrections WHERE id = p_correction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'correction not found';
  END IF;

  IF v_row.correction_kind = 'supersede_liability' AND v_row.supersedes_event_id IS NOT NULL THEN
    UPDATE public.insurance_recon_events
    SET effective_status = 'superseded', record_version = record_version + 1
    WHERE id = v_row.supersedes_event_id AND effective_status = 'active';
  END IF;

  IF v_row.correction_kind = 'classification' AND v_row.payload_after ? 'payment_component' THEN
    UPDATE public.insurance_recon_events
    SET payment_component = v_row.payload_after->>'payment_component',
        record_version = record_version + 1
    WHERE id = v_row.target_event_id;
  END IF;

  IF v_row.correction_kind = 'exclude_from_post' THEN
    UPDATE public.insurance_recon_events
    SET excluded_from_post = COALESCE((v_row.payload_after->>'excluded_from_post')::boolean, true),
        record_version = record_version + 1
    WHERE id = v_row.target_event_id;
  END IF;

  IF v_row.correction_kind = 'financial_field' THEN
    UPDATE public.insurance_recon_events
    SET
      net_inr = COALESCE((v_row.payload_after->>'net_inr')::numeric, net_inr),
      gst_inr = COALESCE((v_row.payload_after->>'gst_inr')::numeric, gst_inr),
      tds_inr = COALESCE((v_row.payload_after->>'tds_inr')::numeric, tds_inr),
      gross_inr = COALESCE((v_row.payload_after->>'gross_inr')::numeric, gross_inr),
      do_amount_inr = COALESCE((v_row.payload_after->>'do_amount_inr')::numeric, do_amount_inr),
      liability_amount_inr = COALESCE((v_row.payload_after->>'liability_amount_inr')::numeric, liability_amount_inr),
      net_advised_inr = COALESCE((v_row.payload_after->>'net_advised_inr')::numeric, net_advised_inr),
        record_version = record_version + 1
    WHERE id = v_row.target_event_id;
  END IF;

  UPDATE public.insurance_recon_corrections
  SET verification_status = 'verified'
  WHERE id = p_correction_id;

  SELECT match_key INTO v_match_key FROM public.insurance_recon_events WHERE id = v_row.target_event_id;
  IF v_match_key IS NOT NULL THEN
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object('status', 'finalized', 'correction_id', p_correction_id, 'match_key', v_match_key);
END;
$$;

COMMENT ON FUNCTION public.finalize_insurance_recon_correction(bigint) IS
  'Applies approved correction to effective_status / classification; preserves audit row.';

CREATE OR REPLACE FUNCTION public.get_insurance_recon_claim_state(p_match_key text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
  v_cs public.insurance_recon_claim_status%ROWTYPE;
  v_v3 jsonb;
  v_events jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN '{}'::jsonb;
  END IF;

  SELECT * INTO v_cs FROM public.insurance_recon_claim_status WHERE match_key = v_key;

  v_v3 := jsonb_build_object(
    'effective_main', public.sum_insurance_recon_effective_component(v_key, 'MAIN'),
    'effective_gst', public.sum_insurance_recon_effective_component(v_key, 'GST'),
    'effective_tds', public.sum_insurance_recon_effective_component(v_key, 'TDS'),
    'effective_liability_inr', public.insurance_recon_effective_liability_inr(v_key)
  );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', e.id,
      'source_event_id', e.source_event_id,
      'event_type', e.event_type,
      'payment_component', COALESCE(
        e.payment_component,
        public.insurance_recon_infer_payment_component(e.event_type, e.net_inr, e.gst_inr, e.excluded_from_post)
      ),
      'net_inr', e.net_inr,
      'gst_inr', e.gst_inr,
      'tds_inr', e.tds_inr,
      'effective_status', e.effective_status,
      'excluded_from_post', e.excluded_from_post,
      'utr', e.utr
    )
    ORDER BY e.ingested_at
  ), '[]'::jsonb)
  INTO v_events
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key
    AND public.insurance_recon_event_is_operational(e.source_event_id);

  RETURN jsonb_build_object(
    'match_key', v_key,
    'matcher_version', public.insurance_recon_matcher_version(),
    'claim_status', CASE WHEN v_cs.match_key IS NULL THEN NULL ELSE to_jsonb(v_cs) END,
    'effective_totals', v_v3,
    'matcher_shadow', public.compare_insurance_recon_matcher_v2_v3(v_key),
    'events', v_events
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_insurance_recon_claim_state(text) TO authenticated, service_role;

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
    RETURN jsonb_build_object('ok', true, 'event_id', p_event_id, 'note', 'no match_key');
  END IF;

  v_state := public.get_insurance_recon_claim_state(v_e.match_key);
  RETURN jsonb_build_object(
    'ok', true,
    'event_id', p_event_id,
    'source_event_id', v_e.source_event_id,
    'match_key', v_e.match_key,
    'claim_state', v_state
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_insurance_recon_ingest_readback(bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.list_insurance_recon_integrity_alerts(p_since timestamptz DEFAULT (now() - interval '30 days'))
RETURNS SETOF public.insurance_recon_claim_status
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT cs.*
  FROM public.insurance_recon_claim_status cs
  WHERE cs.last_event_at >= p_since
    AND (
      auth.uid() IS NULL
      OR public.insurance_recon_can_view()
    )
    AND (
      cs.action_code IS DISTINCT FROM 'OK'
      OR (cs.integrity_flags ? 'gst_double_count_risk')
      OR (public.insurance_recon_matcher_version() = 'v2' AND (
        abs(COALESCE(cs.suggested_main, 0) - COALESCE(cs.effective_main, cs.suggested_main, 0)) > 0.02
        OR abs(COALESCE(cs.suggested_gst, 0) - COALESCE(cs.effective_gst, cs.suggested_gst, 0)) > 0.02
      ))
    )
  ORDER BY cs.last_event_at DESC NULLS LAST;
$$;

GRANT EXECUTE ON FUNCTION public.list_insurance_recon_integrity_alerts(timestamptz) TO authenticated, service_role;

-- ingest v2: optional E1 fields + supersedes + read-back hint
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
  v_supersedes bigint;
  v_component_inferred text;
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
      'source_event_id', v_source_event_id,
      'readback', public.verify_insurance_recon_ingest_readback(v_existing)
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
    v_evidence, p_payload->>'source_type', v_event_type, v_claim_norm
  );
  IF p_payload ? 'excluded_from_post' AND jsonb_typeof(p_payload->'excluded_from_post') = 'boolean' THEN
    v_excluded := (p_payload->>'excluded_from_post')::boolean;
  END IF;

  v_email_date := COALESCE(
    (nullif(p_payload->>'source_email_date', ''))::date,
    (nullif(p_payload->>'email_date_ist', ''))::date
  );
  IF v_email_date IS NOT NULL AND v_email_date > (current_date + 1) THEN
    RAISE EXCEPTION 'source email date cannot be in the future' USING ERRCODE = '23514';
  END IF;

  v_payment_component := nullif(btrim(p_payload->>'payment_component'), '');
  v_component_inferred := public.insurance_recon_infer_payment_component(
    v_event_type,
    (nullif(p_payload->>'net_inr', ''))::numeric,
    (nullif(p_payload->>'gst_inr', ''))::numeric,
    v_excluded
  );
  IF v_payment_component IS NULL THEN
    v_payment_component := v_component_inferred;
  END IF;

  v_supersedes := (nullif(p_payload->>'supersedes_event_id', ''))::bigint;

  INSERT INTO public.insurance_recon_events (
    batch_id, source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, vehicle, insured_name,
    payment_date, email_date_ist, net_inr, gross_inr, gst_inr, tds_inr, other_deductions_inr,
    do_amount_inr, utr, evidence_type, source_type, payment_notes, excluded_from_post,
    gmail_references, email_subject, source_attachment, exception_category, exception_detail, payload,
    payment_component, liability_amount_inr, gross_advised_inr, net_advised_inr,
    source_email_date, idempotency_key, supersedes_event_id
  ) VALUES (
    (nullif(p_payload->>'batch_id', ''))::bigint,
    v_source_event_id,
    COALESCE(nullif(btrim(p_payload->>'source_system'), ''), 'chatgpt_dot'),
    COALESCE((p_payload->>'schema_version')::smallint, 2),
    v_event_type,
    COALESCE((p_payload->>'ingested_at')::timestamptz, now()),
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
    v_supersedes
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
    'readback', public.verify_insurance_recon_ingest_readback(v_id)
  );
END;
$$;

-- Patch refresh: always compute effective_* ; use v3 for suggested when setting=v3
CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_card_id integer;
  v_insurer text;
  v_claim_norm text;
  v_vehicle text;
  v_advised_main numeric(14,2);
  v_advised_gst numeric(14,2);
  v_advised_tds numeric(14,2);
  v_eff_main numeric(14,2);
  v_eff_gst numeric(14,2);
  v_eff_tds numeric(14,2);
  v_eff_liab numeric(14,2);
  v_posted_main numeric(14,2);
  v_posted_gst numeric(14,2);
  v_posted_tds numeric(14,2);
  v_batch_amt numeric(14,2);
  v_action text := 'OK';
  v_confidence smallint;
  v_utr text;
  v_msgs jsonb := '[]'::jsonb;
  v_exceptions text[] := '{}'::text[];
  v_mail_do numeric(14,2);
  v_internal_do numeric(14,2);
  v_ref_missing boolean := false;
  v_mver text;
  v_integrity jsonb := '{}'::jsonb;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN;
  END IF;

  v_mver := public.insurance_recon_matcher_version();

  SELECT e.insurer, e.claim_norm, e.vehicle
  INTO v_insurer, v_claim_norm, v_vehicle
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key
  ORDER BY e.ingested_at DESC
  LIMIT 1;

  v_card_id := public.resolve_bodyshop_card_for_recon(v_insurer, v_claim_norm, v_vehicle, NULL);

  SELECT
    COALESCE(sum(net_inr), 0),
    COALESCE(sum(gst_inr), 0),
    COALESCE(sum(tds_inr), 0)
  INTO v_advised_main, v_advised_gst, v_advised_tds
  FROM public.insurance_recon_events
  WHERE match_key = v_key
    AND excluded_from_post = false
    AND event_type = 'payment_advisory';

  v_eff_main := public.sum_insurance_recon_effective_component(v_key, 'MAIN');
  v_eff_gst := public.sum_insurance_recon_effective_component(v_key, 'GST');
  v_eff_tds := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_eff_liab := public.insurance_recon_effective_liability_inr(v_key);

  IF abs(v_advised_main - v_eff_main) > 0.02 OR abs(v_advised_gst - v_eff_gst) > 0.02 THEN
    v_integrity := v_integrity || jsonb_build_object('gst_double_count_risk', true);
  END IF;

  IF v_mver = 'v3' THEN
    v_advised_main := v_eff_main;
    v_advised_gst := v_eff_gst;
    v_advised_tds := v_eff_tds;
  END IF;

  v_posted_main := 0;
  v_posted_gst := 0;
  v_posted_tds := 0;
  IF v_card_id IS NOT NULL THEN
    SELECT
      COALESCE(sum(CASE WHEN component = 'MAIN' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'GST' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'TDS' THEN amount ELSE 0 END), 0)
    INTO v_posted_main, v_posted_gst, v_posted_tds
    FROM public.bodyshop_settlement_lines
    WHERE repair_card_id = v_card_id
      AND party = 'insurance'
      AND is_reversed = false
      AND line_type = 'do_component';
  END IF;

  v_confidence := CASE
    WHEN v_card_id IS NULL THEN 0
    WHEN v_claim_norm IS NOT NULL AND v_vehicle IS NOT NULL THEN 100
    WHEN v_claim_norm IS NOT NULL THEN 90
    ELSE 70
  END;

  v_mail_do := public._insurance_recon_effective_mail_do(v_key);
  IF v_card_id IS NOT NULL THEN
    v_internal_do := public._insurance_recon_internal_do_amount(v_card_id);
  END IF;

  IF v_card_id IS NULL THEN
    v_exceptions := array_append(v_exceptions, 'NO_CARD');
    v_msgs := jsonb_build_array(jsonb_build_object('code', 'NO_CARD', 'text', 'No repair card for match_key'));
  ELSE
    IF (v_internal_do IS NULL OR v_internal_do <= 0) THEN
      IF v_mail_do IS NOT NULL AND v_mail_do > 0 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      ELSIF v_advised_main > 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      END IF;
    END IF;

    IF v_mail_do IS NOT NULL AND v_mail_do > 0
      AND v_internal_do IS NOT NULL AND v_internal_do > 0
      AND abs(v_internal_do - v_mail_do) > 0.50
    THEN
      v_exceptions := array_append(v_exceptions, 'DO_AMOUNT_MISMATCH');
    END IF;

    IF v_advised_main > 0.01 AND v_posted_main < 0.01 THEN
      v_exceptions := array_append(v_exceptions, 'POST_MISSING');
    ELS    IF v_advised_main > 0.01 AND abs(v_posted_main - v_advised_main) > 0.01 THEN
      SELECT max(net_inr) INTO v_batch_amt
      FROM public.insurance_recon_events e
      WHERE e.excluded_from_post = true
        AND e.evidence_type ILIKE 'batch control'
        AND e.utr IS NOT NULL
        AND e.utr IN (
          SELECT utr FROM public.insurance_recon_events
          WHERE match_key = v_key AND utr IS NOT NULL AND excluded_from_post = false
        );
      IF v_batch_amt IS NOT NULL AND abs(v_posted_main - v_batch_amt) <= 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'BATCH_LEAK');
      ELSE
        v_exceptions := array_append(v_exceptions, 'AMOUNT_MISMATCH');
      END IF;
    END IF;

    SELECT e.utr INTO v_utr
    FROM public.insurance_recon_events e
    WHERE e.match_key = v_key AND e.utr IS NOT NULL AND e.excluded_from_post = false
    ORDER BY e.ingested_at DESC
    LIMIT 1;

    IF v_advised_main > 0.01 AND v_posted_main > 0.01
      AND (v_utr IS NULL OR btrim(COALESCE(v_utr, '')) = '')
    THEN
      v_ref_missing := true;
      v_exceptions := array_append(v_exceptions, 'REF_MISSING');
    END IF;
  END IF;

  IF array_length(v_exceptions, 1) IS NULL THEN
    v_action := 'OK';
  ELSE
    v_action := v_exceptions[1];
    IF 'NO_CARD' = ANY (v_exceptions) THEN v_action := 'NO_CARD';
    ELSIF 'DO_CAPTURE_MISSING' = ANY (v_exceptions) THEN v_action := 'DO_CAPTURE_MISSING';
    ELSIF 'DO_AMOUNT_MISMATCH' = ANY (v_exceptions) THEN v_action := 'DO_AMOUNT_MISMATCH';
    ELSIF 'POST_MISSING' = ANY (v_exceptions) THEN v_action := 'POST_MISSING';
    ELSIF 'REF_MISSING' = ANY (v_exceptions) THEN v_action := 'REF_MISSING';
    ELSIF 'AMOUNT_MISMATCH' = ANY (v_exceptions) THEN v_action := 'AMOUNT_MISMATCH';
    ELSIF 'BATCH_LEAK' = ANY (v_exceptions) THEN v_action := 'BATCH_LEAK';
    END IF;
  END IF;

  INSERT INTO public.insurance_recon_claim_status (
    match_key, repair_card_id, match_confidence, last_event_at, action_code,
    suggested_main, suggested_gst, suggested_tds, suggested_reference, messages, updated_at,
    exception_codes, mail_do_inr, internal_do_inr,
    effective_main, effective_gst, effective_tds, effective_liability_inr,
    matcher_version_used, integrity_flags
  ) VALUES (
    v_key, v_card_id, v_confidence, now(), v_action,
    NULLIF(v_advised_main, 0), NULLIF(v_advised_gst, 0), NULLIF(v_advised_tds, 0),
    v_utr, v_msgs, now(),
    COALESCE(v_exceptions, '{}'::text[]), v_mail_do, v_internal_do,
    NULLIF(v_eff_main, 0), NULLIF(v_eff_gst, 0), NULLIF(v_eff_tds, 0), NULLIF(v_eff_liab, 0),
    v_mver, v_integrity
  )
  ON CONFLICT (match_key) DO UPDATE SET
    repair_card_id = EXCLUDED.repair_card_id,
    match_confidence = EXCLUDED.match_confidence,
    last_event_at = GREATEST(insurance_recon_claim_status.last_event_at, EXCLUDED.last_event_at),
    action_code = EXCLUDED.action_code,
    suggested_main = EXCLUDED.suggested_main,
    suggested_gst = EXCLUDED.suggested_gst,
    suggested_tds = EXCLUDED.suggested_tds,
    suggested_reference = EXCLUDED.suggested_reference,
    messages = EXCLUDED.messages,
    updated_at = now(),
    exception_codes = EXCLUDED.exception_codes,
    mail_do_inr = EXCLUDED.mail_do_inr,
    internal_do_inr = EXCLUDED.internal_do_inr,
    effective_main = EXCLUDED.effective_main,
    effective_gst = EXCLUDED.effective_gst,
    effective_tds = EXCLUDED.effective_tds,
    effective_liability_inr = EXCLUDED.effective_liability_inr,
    matcher_version_used = EXCLUDED.matcher_version_used,
    integrity_flags = EXCLUDED.integrity_flags;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_insurance_recon_correction(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_id bigint;
  v_key text;
  v_dry boolean := false;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'insurance_recon correction forbidden' USING ERRCODE = '42501';
  END IF;

  v_dry := COALESCE((p->>'dry_run')::boolean, false);
  v_id := public.apply_insurance_recon_correction(p);

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'duplicate', 'dry_run', v_dry);
  END IF;

  IF NOT v_dry THEN
    PERFORM public.finalize_insurance_recon_correction(v_id);
  END IF;

  SELECT match_key INTO v_key FROM public.insurance_recon_events WHERE id = (p->>'target_event_id')::bigint;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_dry THEN 'dry_run' ELSE 'applied' END,
    'correction_id', v_id,
    'match_key', v_key,
    'readback', CASE WHEN v_key IS NOT NULL THEN public.get_insurance_recon_claim_state(v_key) ELSE NULL END
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_insurance_recon_correction(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finalize_insurance_recon_correction(bigint) TO authenticated, service_role;