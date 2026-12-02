-- BODYSHOP-INS-RECON-001 Wave W4 / DBL-0108. Matcher + audit RPCs (read-only).
-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.list_bodyshop_insurance_recon_recent(timestamptz);
--   DROP FUNCTION IF EXISTS public.list_bodyshop_insurance_recon_audit(timestamptz, text, text);
--   DROP FUNCTION IF EXISTS public.refresh_insurance_recon_match(text);
--   DROP FUNCTION IF EXISTS public.resolve_bodyshop_card_for_recon(text, text, text, text);
--   Revert ingest_insurance_recon_event from prior migration if needed.

CREATE OR REPLACE FUNCTION public.resolve_bodyshop_card_for_recon(
  p_insurer text,
  p_claim_norm text,
  p_reg text DEFAULT NULL,
  p_invoice text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_id integer;
  v_reg_norm text;
BEGIN
  IF nullif(btrim(p_claim_norm), '') IS NULL THEN
      IF nullif(btrim(p_invoice), '') IS NOT NULL THEN
      SELECT s.repair_card_id INTO v_id
      FROM public.bodyshop_settlements s
      WHERE upper(btrim(s.invoice_number)) = upper(btrim(p_invoice))
      ORDER BY s.updated_at DESC
      LIMIT 1;
      RETURN v_id;
    END IF;
    RETURN NULL;
  END IF;

  v_reg_norm := upper(regexp_replace(COALESCE(p_reg, ''), '[^0-9A-Za-z]', '', 'g'));

  SELECT c.id INTO v_id
  FROM public.bodyshop_repair_cards c
  LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
  WHERE public.normalize_insurance_claim_no(c.claim_intimation_no) = p_claim_norm
    AND (
      v_reg_norm = ''
      OR upper(regexp_replace(COALESCE(c.reg_number, ''), '[^0-9A-Za-z]', '', 'g')) = v_reg_norm
    )
  ORDER BY
    CASE WHEN s.id IS NOT NULL THEN 0 ELSE 1 END,
  c.updated_at DESC NULLS LAST
  LIMIT 1;

  RETURN v_id;
END;
$$;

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
  v_posted_main numeric(14,2);
  v_posted_gst numeric(14,2);
  v_posted_tds numeric(14,2);
  v_batch_amt numeric(14,2);
  v_action text;
  v_confidence smallint;
  v_utr text;
  v_msgs jsonb := '[]'::jsonb;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN;
  END IF;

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
      AND is_reversed = false;
  END IF;

  v_confidence := CASE
    WHEN v_card_id IS NULL THEN 0
    WHEN v_claim_norm IS NOT NULL AND v_vehicle IS NOT NULL THEN 100
    WHEN v_claim_norm IS NOT NULL THEN 90
    ELSE 70
  END;

  v_action := 'OK';
  IF v_card_id IS NULL THEN
    v_action := 'NO_CARD';
    v_msgs := jsonb_build_array(jsonb_build_object('code', 'NO_CARD', 'text', 'No repair card for match_key'));
  ELSIF v_advised_main > 0 AND v_posted_main = 0 THEN
    v_action := 'POST_MISSING';
  ELSIF v_posted_main > 0 AND v_advised_main > 0 AND abs(v_posted_main - v_advised_main) > 0.01 THEN
    SELECT max(net_inr) INTO v_batch_amt
    FROM public.insurance_recon_events e
    WHERE e.excluded_from_post = true
      AND e.evidence_type ILIKE 'batch control'
      AND e.utr IS NOT NULL
      AND e.utr IN (
        SELECT DISTINCT utr FROM public.insurance_recon_events WHERE match_key = v_key AND utr IS NOT NULL
      );
    IF v_batch_amt IS NOT NULL AND abs(v_posted_main - v_batch_amt) < 0.01 THEN
      v_action := 'BATCH_LEAK';
      v_msgs := jsonb_build_array(jsonb_build_object('code', 'BATCH_LEAK', 'text', 'Posted MAIN matches batch control UTR total'));
    ELSE
      v_action := 'AMOUNT_MISMATCH';
    END IF;
  END IF;

  SELECT e.utr INTO v_utr
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.utr IS NOT NULL AND e.excluded_from_post = false
  ORDER BY e.ingested_at DESC
  LIMIT 1;

  INSERT INTO public.insurance_recon_claim_status (
    match_key, repair_card_id, match_confidence, last_event_at, action_code,
    suggested_main, suggested_gst, suggested_tds, suggested_reference, messages, updated_at
  ) VALUES (
    v_key, v_card_id, v_confidence, now(), v_action,
    NULLIF(v_advised_main, 0), NULLIF(v_advised_gst, 0), NULLIF(v_advised_tds, 0),
    v_utr, v_msgs, now()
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
    updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.list_bodyshop_insurance_recon_recent(p_since timestamptz DEFAULT (now() - interval '7 days'))
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.ingested_at DESC)
    FROM (
      SELECT e.id, e.source_event_id, e.match_key, e.event_type, e.insurer, e.claim_raw,
             e.vehicle, e.net_inr, e.gst_inr, e.tds_inr, e.utr, e.evidence_type,
             e.excluded_from_post, e.ingested_at,
             cs.repair_card_id, cs.action_code, cs.match_confidence
      FROM public.insurance_recon_events e
      LEFT JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
      WHERE e.ingested_at >= p_since
      LIMIT 500
    ) t
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_bodyshop_insurance_recon_audit(
  p_since timestamptz DEFAULT NULL,
  p_insurer text DEFAULT NULL,
  p_action_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.last_event_at DESC NULLS LAST)
    FROM (
      SELECT cs.*
      FROM public.insurance_recon_claim_status cs
      WHERE (p_action_code IS NULL OR cs.action_code = p_action_code)
        AND (p_since IS NULL OR cs.last_event_at >= p_since)
        AND (
          p_insurer IS NULL
          OR EXISTS (
            SELECT 1 FROM public.insurance_recon_events e
            WHERE e.match_key = cs.match_key
              AND e.insurer ILIKE '%' || btrim(p_insurer) || '%'
          )
        )
      LIMIT 1000
    ) t
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match_all(p_since timestamptz DEFAULT (now() - interval '30 days'))
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE e.match_key IS NOT NULL
      AND e.ingested_at >= p_since
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
  END LOOP;

  RETURN v_n;
END;
$$;

-- Re-define ingest to refresh matcher after new event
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
  v_result jsonb;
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

REVOKE ALL ON FUNCTION public.resolve_bodyshop_card_for_recon(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_bodyshop_card_for_recon(text, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_match(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_match(text) TO service_role;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_match_all(timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_match_all(timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_bodyshop_insurance_recon_recent(timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_insurance_recon_recent(timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_bodyshop_insurance_recon_audit(timestamptz, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_insurance_recon_audit(timestamptz, text, text) TO authenticated, service_role;