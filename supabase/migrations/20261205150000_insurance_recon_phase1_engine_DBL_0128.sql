-- BODYSHOP-INS-RECON-001 Internal Phase 1 / DBL-0128
-- Canonical insurer match_key at ingest, matcher v2 KPI alignment (effective sums),
-- stricter GST_ONLY inference, duplicate-financial flagging, invoice fallback for card resolve.
-- PRODUCTION: submit for review before apply; no matcher v3 activation; no historical refresh mandated here.

INSERT INTO public.insurance_recon_insurer_aliases (alias_key, canonical_insurer, busy_company_prefix, notes) VALUES
  ('sbi general insurance', 'SBI General', 'SBI General', 'Phase1 alias merge with sbi general'),
  ('sbi general insurance company limited', 'SBI General', 'SBI General', 'Phase1'),
  ('sbi general insurance co ltd', 'SBI General', 'SBI General', 'Phase1'),
  ('go digit general insurance limited', 'Go Digit', 'Go Digit', 'Phase1'),
  ('go digit insurance', 'Go Digit', 'Go Digit', 'Phase1'),
  ('icici lombard gic', 'ICICI Lombard', 'ICICI Lombard', 'Phase1'),
  ('tata aig general insurance', 'Tata AIG', 'Tata AIG', 'Phase1'),
  ('hdfc ergo general insurance', 'HDFC ERGO', 'HDFC ERGO', 'Phase1'),
  ('bajaj allianz general insurance', 'Bajaj General', 'Bajaj', 'Phase1'),
  ('reliance general insurance', 'Reliance General', 'Reliance', 'Phase1'),
  ('kotak mahindra general insurance', 'Kotak General', 'Kotak', 'Phase1'),
  ('chola ms general insurance', 'Chola MS', 'Chola', 'Phase1'),
  ('cholamandalam ms general insurance', 'Chola MS', 'Chola', 'Phase1'),
  ('national insurance company limited', 'National Insurance', 'National', 'Phase1'),
  ('the oriental insurance company limited', 'Oriental Insurance', 'Oriental', 'Phase1'),
  ('united india insurance company limited', 'United India', 'United India', 'Phase1'),
  ('magma hd i general insurance', 'Magma HDI', 'Magma', 'Phase1'),
  ('liberty videocon general insurance', 'Liberty General', 'Liberty', 'Phase1'),
  ('future generali india insurance', 'Future Generali', 'Future Generali', 'Phase1'),
  ('acko', 'ACKO', 'ACKO', 'Phase1 casing'),
  ('acko general insurance', 'ACKO', 'ACKO', 'Phase1')
ON CONFLICT (alias_key) DO UPDATE SET
  canonical_insurer = EXCLUDED.canonical_insurer,
  busy_company_prefix = COALESCE(EXCLUDED.busy_company_prefix, insurance_recon_insurer_aliases.busy_company_prefix),
  notes = COALESCE(EXCLUDED.notes, insurance_recon_insurer_aliases.notes);

CREATE OR REPLACE FUNCTION public.insurance_recon_build_match_key(p_insurer text, p_claim_norm text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN nullif(btrim(p_claim_norm), '') IS NULL THEN NULL
    WHEN nullif(btrim(p_insurer), '') IS NULL THEN NULL
    ELSE public.normalize_insurer_for_recon(p_insurer) || '|' || btrim(p_claim_norm)
  END;
$$;

COMMENT ON FUNCTION public.insurance_recon_build_match_key(text, text) IS
  'Canonical match_key: normalized insurer + claim_norm; preserves raw insurer on event row.';

CREATE OR REPLACE FUNCTION public.insurance_recon_infer_payment_component(
  p_event_type text,
  p_net numeric,
  p_gst numeric,
  p_excluded boolean
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN lower(COALESCE(p_event_type, '')) = 'insurance_do' THEN 'LIABILITY'
    WHEN lower(COALESCE(p_event_type, '')) = 'exception' THEN 'OTHER'
  WHEN lower(COALESCE(p_event_type, '')) = 'payment_advisory'
      AND COALESCE(p_gst, 0) > 0.01
      AND COALESCE(p_net, 0) > 0.01
      AND abs(COALESCE(p_net, 0) - COALESCE(p_gst, 0)) <= 0.02
      AND COALESCE(p_gst, 0) >= COALESCE(p_net, 0) * 0.99
      THEN 'GST_ONLY'
    WHEN COALESCE(p_excluded, false) THEN 'OTHER'
    WHEN lower(COALESCE(p_event_type, '')) = 'payment_advisory' THEN 'MAIN'
    ELSE 'MAIN'
  END;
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
  v_match_key := public.insurance_recon_build_match_key(v_insurer, v_claim_norm);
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
  v_invoice text;
  v_raw_main numeric(14,2);
  v_raw_gst numeric(14,2);
  v_raw_tds numeric(14,2);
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
  v_integrity jsonb;
  v_dup_fin boolean := false;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN;
  END IF;

  v_mver := public.insurance_recon_matcher_version();
  v_integrity := jsonb_build_object(
    'kpi_calculation', 'effective_component_sums',
    'kpi_calculation_revision', '20261205-dbl-0128',
    'matcher_setting', v_mver
  );

  SELECT e.insurer, e.claim_norm, e.vehicle,
    nullif(btrim(COALESCE(e.payload->>'invoice_number', e.payload->>'invoice_no', e.payload->>'invoice')), '')
  INTO v_insurer, v_claim_norm, v_vehicle, v_invoice
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key
  ORDER BY e.ingested_at DESC
  LIMIT 1;

  v_card_id := public.resolve_bodyshop_card_for_recon(v_insurer, v_claim_norm, v_vehicle, v_invoice);

  SELECT
    COALESCE(sum(net_inr), 0),
    COALESCE(sum(gst_inr), 0),
    COALESCE(sum(tds_inr), 0)
  INTO v_raw_main, v_raw_gst, v_raw_tds
  FROM public.insurance_recon_events
  WHERE match_key = v_key
    AND excluded_from_post = false
    AND event_type = 'payment_advisory'
    AND effective_status = 'active';

  v_eff_main := public.sum_insurance_recon_effective_component(v_key, 'MAIN');
  v_eff_gst := public.sum_insurance_recon_effective_component(v_key, 'GST');
  v_eff_tds := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_eff_liab := public.insurance_recon_effective_liability_inr(v_key);

  IF abs(v_raw_main - v_eff_main) > 0.02 OR abs(v_raw_gst - v_eff_gst) > 0.02 THEN
    v_integrity := v_integrity || jsonb_build_object('gst_double_count_risk', true);
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM (
      SELECT upper(btrim(utr)) AS utr_u, net_inr, gst_inr, payment_component, count(*) AS c
      FROM public.insurance_recon_events
      WHERE match_key = v_key
        AND event_type = 'payment_advisory'
        AND effective_status = 'active'
        AND NOT excluded_from_post
        AND utr IS NOT NULL
        AND btrim(utr) <> ''
      GROUP BY 1, 2, 3, 4
      HAVING count(*) > 1
    ) d
  ) INTO v_dup_fin;

  IF v_dup_fin THEN
    v_integrity := v_integrity || jsonb_build_object('duplicate_financial_evidence', true);
    v_exceptions := array_append(v_exceptions, 'DUPLICATE_FINANCIAL_EVIDENCE');
    v_msgs := v_msgs || jsonb_build_array(
      jsonb_build_object('code', 'DUPLICATE_FINANCIAL_EVIDENCE', 'text', 'Repeated UTR/amount/component on active advisories')
    );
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
    v_msgs := v_msgs || jsonb_build_array(jsonb_build_object('code', 'NO_CARD', 'text', 'No repair card for match_key'));
  ELSE
    IF (v_internal_do IS NULL OR v_internal_do <= 0) THEN
      IF v_mail_do IS NOT NULL AND v_mail_do > 0 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      ELSIF v_eff_main > 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      END IF;
    END IF;

    IF v_mail_do IS NOT NULL AND v_mail_do > 0
      AND v_internal_do IS NOT NULL AND v_internal_do > 0
      AND abs(v_internal_do - v_mail_do) > 0.50
    THEN
      v_exceptions := array_append(v_exceptions, 'DO_AMOUNT_MISMATCH');
    END IF;

    IF v_eff_main > 0.01 AND v_posted_main < 0.01 THEN
      v_exceptions := array_append(v_exceptions, 'POST_MISSING');
    ELSIF v_eff_main > 0.01 AND abs(v_posted_main - v_eff_main) > 0.01 THEN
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

    IF v_eff_main > 0.01 AND v_posted_main > 0.01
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
    ELSIF 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (v_exceptions) THEN v_action := 'DUPLICATE_FINANCIAL_EVIDENCE';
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
    NULLIF(v_eff_main, 0), NULLIF(v_eff_gst, 0), NULLIF(v_eff_tds, 0),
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