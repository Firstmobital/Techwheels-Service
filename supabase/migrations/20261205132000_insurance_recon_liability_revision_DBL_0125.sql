-- DBL-0125 — revised liability via supersede correction + TDS semantics + correction history read

CREATE OR REPLACE FUNCTION public.insurance_recon_effective_tds_inr(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH pay AS (
    SELECT COALESCE(sum(e.tds_inr), 0) AS n
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.event_type = 'payment_advisory'
      AND COALESCE(e.excluded_from_post, false) = false
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND COALESCE(e.tds_inr, 0) > 0
  ),
  do_row AS (
    SELECT COALESCE(max(e.tds_inr), 0) AS n
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.event_type = 'insurance_do'
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND COALESCE(e.tds_inr, 0) > 0
  )
  SELECT CASE WHEN (SELECT n FROM pay) > 0 THEN (SELECT n FROM pay) ELSE (SELECT n FROM do_row) END;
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
    WHEN 'TDS' THEN public.insurance_recon_effective_tds_inr(p_match_key)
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
  v_src public.insurance_recon_events%ROWTYPE;
  v_new_liability numeric;
  v_new_tds numeric;
  v_new_event_id bigint;
  v_revision_source text;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.insurance_recon_corrections WHERE id = p_correction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'correction not found';
  END IF;

  SELECT * INTO v_src FROM public.insurance_recon_events WHERE id = v_row.target_event_id;
  v_match_key := v_src.match_key;

  IF v_row.correction_kind = 'supersede_liability' THEN
    IF v_row.supersedes_event_id IS NOT NULL THEN
      UPDATE public.insurance_recon_events
      SET effective_status = 'superseded', record_version = record_version + 1
      WHERE id = v_row.supersedes_event_id AND effective_status = 'active';
    END IF;

    v_new_liability := COALESCE(
      (v_row.payload_after->>'liability_amount_inr')::numeric,
      (v_row.payload_after->>'do_amount_inr')::numeric
    );
    v_new_tds := (v_row.payload_after->>'tds_inr')::numeric;
    v_revision_source := 'correction:' || v_row.idempotency_key;

    INSERT INTO public.insurance_recon_events (
      source_event_id, event_type, insurer, claim_raw, claim_norm, match_key,
      liability_amount_inr, do_amount_inr, tds_inr, payment_component,
      evidence_type, effective_status, supersedes_event_id, payload
    )
    VALUES (
      v_revision_source,
      'insurance_do',
      v_src.insurer,
      v_src.claim_raw,
      v_src.claim_norm,
      v_src.match_key,
      v_new_liability,
      v_new_liability,
      v_new_tds,
      'LIABILITY',
      'Liability authorization',
      'active',
      v_row.supersedes_event_id,
      jsonb_build_object(
        'correction_id', p_correction_id,
        'revision_kind', 'supersede_liability',
        'payload_after', v_row.payload_after,
        'evidence_ref', v_row.evidence_ref
      )
    )
    ON CONFLICT (source_event_id) DO NOTHING
    RETURNING id INTO v_new_event_id;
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

  IF v_match_key IS NOT NULL THEN
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object(
    'status', 'finalized',
    'correction_id', p_correction_id,
    'match_key', v_match_key,
    'revision_event_id', v_new_event_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_insurance_recon_corrections(p_match_key text)
RETURNS SETOF public.insurance_recon_corrections
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT c.*
  FROM public.insurance_recon_corrections c
  JOIN public.insurance_recon_events e ON e.id = c.target_event_id
  WHERE e.match_key = nullif(btrim(p_match_key), '')
  ORDER BY c.created_at DESC;
$$;

GRANT EXECUTE ON FUNCTION public.list_insurance_recon_corrections(text) TO authenticated, service_role;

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
  v_corrections jsonb;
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

  SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC), '[]'::jsonb)
  INTO v_corrections
  FROM public.list_insurance_recon_corrections(v_key) c;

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
      'liability_amount_inr', e.liability_amount_inr,
      'do_amount_inr', e.do_amount_inr,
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
    'correction_history', v_corrections,
    'events', v_events
  );
END;
$$;