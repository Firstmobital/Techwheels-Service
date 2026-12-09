-- DBL-0177 — End-to-end automation: insurer alias consolidation, canonical match_key rekey,
-- payment reference (UTR) resolution from stored mail evidence, duplicate-ingest UTR enrich.
-- Preserves financial integrity: no invented references; align/gap-fill unchanged (DBL-0174).

INSERT INTO public.insurance_recon_insurer_aliases (alias_key, canonical_insurer, busy_company_prefix, notes) VALUES
  ('digit insurance', 'Go Digit', 'Go Digit', 'DBL-0177 Digit vs Go Digit mail variants'),
  ('digit general insurance', 'Go Digit', 'Go Digit', 'DBL-0177'),
  ('go digit general insurance company ltd', 'Go Digit', 'Go Digit', 'DBL-0177'),
  ('zurich kotak general insurance', 'Zurich Kotak', 'Zurich Kotak', 'DBL-0177 alias merge'),
  ('zurich kotak general insurance company ltd', 'Zurich Kotak', 'Zurich Kotak', 'DBL-0177'),
  ('zurich kotak general insurance company limited', 'Zurich Kotak', 'Zurich Kotak', 'DBL-0177'),
  ('zurich kotak', 'Zurich Kotak', 'Zurich Kotak', 'DBL-0177')
ON CONFLICT (alias_key) DO UPDATE SET
  canonical_insurer = EXCLUDED.canonical_insurer,
  busy_company_prefix = COALESCE(EXCLUDED.busy_company_prefix, insurance_recon_insurer_aliases.busy_company_prefix),
  notes = COALESCE(EXCLUDED.notes, insurance_recon_insurer_aliases.notes);

INSERT INTO public.insurance_recon_settings (key, value)
VALUES ('match_key_canonical_ingest', 'true')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

CREATE OR REPLACE FUNCTION public.insurance_recon_extract_utr_from_text(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT nullif(
    btrim(
      substring(
        COALESCE(p_text, '') FROM
        '(?i)(?:utr|neft|rtgs|ref(?:erence)?|txn|transaction)[:\s#\-]*([A-Za-z0-9]{10,30})'
      )
    ),
    ''
  );
$$;

COMMENT ON FUNCTION public.insurance_recon_extract_utr_from_text(text) IS
  'DBL-0177: conservative UTR/reference extraction from mail notes; no fabrication.';

CREATE OR REPLACE FUNCTION public.insurance_recon_resolve_advice_utr(p_match_key text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH adv AS (
    SELECT e.utr, e.payment_notes, e.payload
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND NOT e.excluded_from_post
    ORDER BY e.ingested_at DESC NULLS LAST
  ),
  candidates AS (
    SELECT nullif(btrim(a.utr), '') AS ref, 1 AS ord FROM adv a WHERE nullif(btrim(a.utr), '') IS NOT NULL
    UNION ALL
    SELECT nullif(btrim(a.payload->>'utr'), ''), 2 FROM adv a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'payment_utr'), ''), 3 FROM adv a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'bank_utr'), ''), 4 FROM adv a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'utr_number'), ''), 5 FROM adv a
    UNION ALL
    SELECT nullif(btrim(a.payload->>'neft_reference'), ''), 6 FROM adv a
    UNION ALL
    SELECT public.insurance_recon_extract_utr_from_text(a.payment_notes), 7 FROM adv a
    UNION ALL
    SELECT public.insurance_recon_extract_utr_from_text(a.payload->>'payment_notes'), 8 FROM adv a
  )
  SELECT ref
  FROM candidates
  WHERE ref IS NOT NULL AND btrim(ref) <> ''
  ORDER BY ord
  LIMIT 1;
$$;

COMMENT ON FUNCTION public.insurance_recon_resolve_advice_utr(text) IS
  'DBL-0177: suggested payment reference from active postable advisories (column, payload, notes only).';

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

  IF v_e.event_type <> 'payment_advisory' OR v_e.excluded_from_post THEN
    RETURN jsonb_build_object('enriched', false, 'reason', 'not_postable_advice');
  END IF;

  v_merged := COALESCE(p_payload, '{}'::jsonb) || COALESCE(v_e.payload, '{}'::jsonb);

  v_candidate := nullif(btrim(p_payload->>'utr'), '');
  IF v_candidate IS NULL THEN v_candidate := nullif(btrim(v_merged->>'utr'), ''); END IF;
  IF v_candidate IS NULL THEN v_candidate := nullif(btrim(v_merged->>'payment_utr'), ''); END IF;
  IF v_candidate IS NULL THEN v_candidate := nullif(btrim(v_merged->>'bank_utr'), ''); END IF;
  IF v_candidate IS NULL THEN v_candidate := nullif(btrim(v_merged->>'neft_reference'), ''); END IF;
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

REVOKE ALL ON FUNCTION public.insurance_recon_try_enrich_event_payment_reference(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_try_enrich_event_payment_reference(bigint, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.insurance_recon_recanonicalize_match_keys()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_pair record;
  v_key text;
  v_row integer;
  v_events_updated integer := 0;
  v_keys_refresh text[] := '{}'::text[];
  v_old_keys text[] := '{}'::text[];
BEGIN
  FOR v_pair IN
    SELECT DISTINCT
      e.match_key AS old_key,
      public.insurance_recon_build_match_key(e.insurer, e.claim_norm) AS new_key
    FROM public.insurance_recon_events e
    WHERE e.match_key IS NOT NULL
      AND nullif(btrim(e.claim_norm), '') IS NOT NULL
      AND nullif(btrim(e.insurer), '') IS NOT NULL
      AND e.match_key <> public.insurance_recon_build_match_key(e.insurer, e.claim_norm)
  LOOP
    UPDATE public.insurance_recon_events
    SET match_key = v_pair.new_key
    WHERE match_key = v_pair.old_key;
    GET DIAGNOSTICS v_row = ROW_COUNT;
    v_events_updated := v_events_updated + coalesce(v_row, 0);

    v_old_keys := array_append(v_old_keys, v_pair.old_key);
    v_keys_refresh := array_append(v_keys_refresh, v_pair.new_key);
  END LOOP;

  DELETE FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key = ANY (v_old_keys)
    AND NOT EXISTS (
      SELECT 1 FROM public.insurance_recon_events e WHERE e.match_key = cs.match_key
    );

  IF array_length(v_keys_refresh, 1) IS NOT NULL THEN
    SELECT coalesce(array_agg(DISTINCT k), '{}'::text[]) INTO v_keys_refresh FROM unnest(v_keys_refresh) k;
    FOREACH v_key IN ARRAY v_keys_refresh
    LOOP
      PERFORM public.refresh_insurance_recon_match(v_key);
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'events_updated', v_events_updated,
    'keys_refreshed', coalesce(array_length(v_keys_refresh, 1), 0),
    'orphan_status_pruned', coalesce(array_length(v_old_keys, 1), 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_recanonicalize_match_keys() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_recanonicalize_match_keys() TO service_role;

-- Backfill utr column from payload/notes where evidence already exists (no invented values).
UPDATE public.insurance_recon_events e
SET utr = src.ref
FROM (
  SELECT
    e2.id,
    coalesce(
      nullif(btrim(e2.utr), ''),
      nullif(btrim(e2.payload->>'utr'), ''),
      nullif(btrim(e2.payload->>'payment_utr'), ''),
      nullif(btrim(e2.payload->>'bank_utr'), ''),
      nullif(btrim(e2.payload->>'neft_reference'), ''),
      public.insurance_recon_extract_utr_from_text(e2.payment_notes),
      public.insurance_recon_extract_utr_from_text(e2.payload->>'payment_notes')
    ) AS ref
  FROM public.insurance_recon_events e2
  WHERE e2.event_type = 'payment_advisory'
    AND e2.effective_status = 'active'
    AND NOT e2.excluded_from_post
    AND nullif(btrim(coalesce(e2.utr, '')), '') IS NULL
) src
WHERE e.id = src.id
  AND src.ref IS NOT NULL
  AND btrim(src.ref) <> '';

SELECT public.insurance_recon_recanonicalize_match_keys();

-- Duplicate ingest: enrich payment reference metadata (same idempotency as DBL-0175 email enrich).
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
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_existing,
      'source_event_id', v_source_event_id,
      'email_metadata_enrich', v_enrich,
      'payment_reference_enrich', v_utr_enrich,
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
$$;-- DBL-0177: UTR resolution via insurance_recon_resolve_advice_utr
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
  v_kpi_main numeric(14,2);
  v_kpi_gst numeric(14,2);
  v_kpi_tds numeric(14,2);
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
  v_mver text;
  v_kpi_rev text;
  v_use_new_kpi boolean;
  v_integrity jsonb;
  v_dup_fin boolean := false;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN RETURN; END IF;

  v_mver := public.insurance_recon_matcher_version();
  v_kpi_rev := public.insurance_recon_kpi_calculation_revision();
  v_use_new_kpi := (v_kpi_rev = '20261205-dbl-0128');

  v_integrity := jsonb_build_object(
    'kpi_calculation', CASE WHEN v_use_new_kpi THEN 'effective_component_sums' ELSE 'raw_net_sum_v2' END,
    'kpi_calculation_revision', v_kpi_rev,
    'matcher_setting', v_mver,
    'matcher_resolver_revision', '20261205-dbl-0157',
    'card_link_rule', 'invoice_window_weak_fallback_only; no_utr_card_match; kpi_all_match_key_events'
  );

  IF public.insurance_recon_financial_duplicate_dedup_enabled() THEN
    v_integrity := v_integrity || jsonb_build_object(
      'financial_duplicate_dedup', true,
      'financial_duplicate_dedup_revision', public.insurance_recon_financial_duplicate_dedup_revision()
    );
  END IF;

  IF public.insurance_recon_p2_classification_active_for_key(v_key) THEN
    v_integrity := v_integrity || jsonb_build_object(
      'p2_classification_active', true,
      'p2_classification_revision', public.insurance_recon_phase2_classification_revision()
    );
  END IF;

  IF public.insurance_recon_phase2_setting_enabled('phase2_p5_split_payment_rules_active') THEN
    v_integrity := v_integrity || jsonb_build_object('p5_split_payment_rules', true);
  END IF;

  SELECT
    e.insurer,
    e.claim_norm,
    e.vehicle,
    nullif(btrim(COALESCE(e.payload->>'invoice_number', e.payload->>'invoice_no', e.payload->>'invoice')), '')
  INTO v_insurer, v_claim_norm, v_vehicle, v_invoice
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.effective_status = 'active'
  ORDER BY e.ingested_at DESC NULLS LAST LIMIT 1;

  v_card_id := public.insurance_recon_match_repair_card_id(
    v_insurer, v_claim_norm, v_vehicle, v_invoice, NULL, 15, v_key
  );

  SELECT COALESCE(sum(net_inr), 0), COALESCE(sum(gst_inr), 0), COALESCE(sum(tds_inr), 0)
  INTO v_raw_main, v_raw_gst, v_raw_tds
  FROM public.insurance_recon_events
  WHERE match_key = v_key AND excluded_from_post = false AND event_type = 'payment_advisory' AND effective_status = 'active';

  v_eff_main := public.sum_insurance_recon_effective_component(v_key, 'MAIN');
  v_eff_gst := public.sum_insurance_recon_effective_component(v_key, 'GST');
  v_eff_tds := public.sum_insurance_recon_effective_component(v_key, 'TDS');
  v_eff_liab := public.insurance_recon_effective_liability_inr(v_key);

  v_integrity := public.insurance_recon_integrity_advice_flags(
    v_key, v_raw_main, v_raw_gst, v_eff_main, v_eff_gst, v_integrity
  );

  IF v_use_new_kpi THEN
    v_kpi_main := v_eff_main; v_kpi_gst := v_eff_gst; v_kpi_tds := v_eff_tds;
    SELECT EXISTS (
      SELECT 1 FROM (
        SELECT upper(btrim(utr)) AS utr_u, net_inr, gst_inr, payment_component, count(*) AS c
        FROM public.insurance_recon_events
        WHERE match_key = v_key AND event_type = 'payment_advisory' AND effective_status = 'active'
          AND NOT excluded_from_post AND utr IS NOT NULL AND btrim(utr) <> ''
        GROUP BY 1, 2, 3, 4 HAVING count(*) > 1
      ) d
    ) INTO v_dup_fin;
    IF v_dup_fin THEN
      v_integrity := v_integrity || jsonb_build_object('duplicate_financial_evidence', true);
      v_exceptions := array_append(v_exceptions, 'DUPLICATE_FINANCIAL_EVIDENCE');
      v_msgs := v_msgs || jsonb_build_array(jsonb_build_object(
        'code', 'DUPLICATE_FINANCIAL_EVIDENCE',
        'text', 'Repeated UTR/amount/component on active advisories (excluded from effective totals when dedup enabled)'));
    END IF;
  ELSE
    v_kpi_main := v_raw_main; v_kpi_gst := v_raw_gst; v_kpi_tds := v_raw_tds;
    IF v_mver = 'v3' THEN
      v_kpi_main := v_eff_main; v_kpi_gst := v_eff_gst; v_kpi_tds := v_eff_tds;
    END IF;
  END IF;

  v_posted_main := 0; v_posted_gst := 0; v_posted_tds := 0;
  IF v_card_id IS NOT NULL THEN
    SELECT
      COALESCE(sum(CASE WHEN component = 'MAIN' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'GST' THEN amount ELSE 0 END), 0),
      COALESCE(sum(CASE WHEN component = 'TDS' THEN amount ELSE 0 END), 0)
    INTO v_posted_main, v_posted_gst, v_posted_tds
    FROM public.bodyshop_settlement_lines
    WHERE repair_card_id = v_card_id AND party = 'insurance' AND is_reversed = false AND line_type = 'do_component';
  END IF;

  v_confidence := CASE
    WHEN v_card_id IS NULL THEN 0
    WHEN nullif(btrim(v_claim_norm), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.bodyshop_repair_cards c
        WHERE c.id = v_card_id
          AND public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(v_claim_norm)
      )
      AND nullif(btrim(v_vehicle), '') IS NOT NULL THEN 100
    WHEN nullif(btrim(v_claim_norm), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.bodyshop_repair_cards c
        WHERE c.id = v_card_id
          AND public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(v_claim_norm)
      ) THEN 90
    ELSE 70 END;

  v_mail_do := public._insurance_recon_effective_mail_do(v_key);
  IF v_card_id IS NOT NULL THEN v_internal_do := public._insurance_recon_internal_do_amount(v_card_id); END IF;

  IF v_card_id IS NULL THEN
    v_exceptions := array_append(v_exceptions, 'NO_CARD');
    IF nullif(btrim(v_claim_norm), '') IS NOT NULL
      AND public._recon_reg_norm(v_vehicle) <> ''
      AND public.normalize_insurer_for_recon(v_insurer) IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.bodyshop_repair_cards c
        INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
        WHERE public._recon_reg_norm(c.reg_number) = public._recon_reg_norm(v_vehicle)
          AND nullif(btrim(c.claim_intimation_no), '') IS NOT NULL
          AND public.normalize_insurance_claim_no(c.claim_intimation_no) <> btrim(v_claim_norm)
          AND (
            public.normalize_insurer_for_recon(c.insurance_company) = public.normalize_insurer_for_recon(v_insurer)
            OR public.normalize_insurer_for_recon(s.invoice_account) = public.normalize_insurer_for_recon(v_insurer)
          )
      ) THEN
      v_msgs := v_msgs || jsonb_build_array(jsonb_build_object(
        'code', 'NO_CARD',
        'text', 'No repair card for this claim; same VRN has another JC with a different claim number'));
    ELSE
      v_msgs := v_msgs || jsonb_build_array(jsonb_build_object('code', 'NO_CARD', 'text', 'No repair card for match_key'));
    END IF;
  ELSE
    IF (v_internal_do IS NULL OR v_internal_do <= 0) THEN
      IF v_mail_do IS NOT NULL AND v_mail_do > 0 THEN v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      ELSIF v_kpi_main > 0.01 THEN v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      END IF;
    END IF;
    IF v_mail_do IS NOT NULL AND v_mail_do > 0 AND v_internal_do IS NOT NULL AND v_internal_do > 0
      AND abs(v_internal_do - v_mail_do) > 0.50 THEN
      v_exceptions := array_append(v_exceptions, 'DO_AMOUNT_MISMATCH');
    END IF;
    IF v_kpi_main > 0.01 AND v_posted_main < 0.01 THEN
      v_exceptions := array_append(v_exceptions, 'POST_MISSING');
    ELSIF v_kpi_main > 0.01 AND abs(v_posted_main - v_kpi_main) > 0.01 THEN
      SELECT max(net_inr) INTO v_batch_amt
      FROM public.insurance_recon_events e
      WHERE e.excluded_from_post = true AND e.evidence_type ILIKE 'batch control' AND e.utr IS NOT NULL
        AND e.utr IN (SELECT utr FROM public.insurance_recon_events WHERE match_key = v_key AND utr IS NOT NULL AND excluded_from_post = false);
      IF v_batch_amt IS NOT NULL AND abs(v_posted_main - v_batch_amt) <= 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'BATCH_LEAK');
      ELSE v_exceptions := array_append(v_exceptions, 'AMOUNT_MISMATCH');
      END IF;
    END IF;
    v_utr := public.insurance_recon_resolve_advice_utr(v_key);
    IF v_kpi_main > 0.01 AND v_posted_main > 0.01 AND (v_utr IS NULL OR btrim(COALESCE(v_utr, '')) = '') THEN
      v_exceptions := array_append(v_exceptions, 'REF_MISSING');
    END IF;
  END IF;

  IF array_length(v_exceptions, 1) IS NULL THEN v_action := 'OK';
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
    NULLIF(v_kpi_main, 0), NULLIF(v_kpi_gst, 0), NULLIF(v_kpi_tds, 0),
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
  PERFORM public._insurance_recon_post_ingest_card_sync(v_key);
END;
$$;