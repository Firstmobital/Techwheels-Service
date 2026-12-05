-- P5/P7 completion, P2-aware GST integrity, matcher v2.1, P8 stale exception cleanup.

CREATE OR REPLACE FUNCTION public.insurance_recon_p5_split_rules_active_for_key(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT public.insurance_recon_phase2_setting_enabled('phase2_p5_split_payment_rules_active')
    OR public.insurance_recon_p2_classification_active_for_key(p_match_key);
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_integrity_advice_flags(
  p_match_key text,
  p_raw_main numeric,
  p_raw_gst numeric,
  p_eff_main numeric,
  p_eff_gst numeric,
  p_integrity jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_raw_total numeric;
  v_eff_total numeric;
  v_out jsonb := coalesce(p_integrity, '{}'::jsonb);
BEGIN
  v_raw_total := coalesce(p_raw_main, 0) + coalesce(p_raw_gst, 0);
  v_eff_total := coalesce(p_eff_main, 0) + coalesce(p_eff_gst, 0);

  IF public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
    IF abs(v_raw_total - v_eff_total) > 0.05 THEN
      v_out := v_out || jsonb_build_object(
        'gst_double_count_risk', true,
        'advised_total_mismatch_inr', round(v_raw_total - v_eff_total, 2),
        'gst_integrity_mode', 'p2_total_compare'
      );
    ELSE
      v_out := v_out || jsonb_build_object(
        'p2_tranche_split', true,
        'gst_integrity_mode', 'p2_total_compare'
      );
      v_out := v_out - 'gst_double_count_risk';
    END IF;
  ELSE
    IF abs(coalesce(p_raw_main, 0) - coalesce(p_eff_main, 0)) > 0.02
      OR abs(coalesce(p_raw_gst, 0) - coalesce(p_eff_gst, 0)) > 0.02
    THEN
      v_out := v_out || jsonb_build_object('gst_double_count_risk', true, 'gst_integrity_mode', 'legacy_component');
    END IF;
  END IF;
  RETURN v_out;
END;
$$;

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
  v_insurer_canon text;
BEGIN
  IF nullif(btrim(p_invoice), '') IS NOT NULL THEN
    SELECT s.repair_card_id INTO v_id
    FROM public.bodyshop_settlements s
    WHERE upper(btrim(s.invoice_number)) = upper(btrim(p_invoice))
    ORDER BY s.updated_at DESC
    LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;

  IF nullif(btrim(p_claim_norm), '') IS NULL THEN
    RETURN NULL;
  END IF;

  v_reg_norm := public._recon_reg_norm(p_reg);
  v_insurer_canon := public.normalize_insurer_for_recon(p_insurer);

  SELECT c.id INTO v_id
  FROM public.bodyshop_repair_cards c
  LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
  WHERE public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
    AND (
      v_reg_norm = ''
      OR public._recon_reg_norm(c.reg_number) = v_reg_norm
    )
  ORDER BY
    CASE WHEN s.id IS NOT NULL THEN 0 ELSE 1 END,
    c.updated_at DESC NULLS LAST
  LIMIT 1;

  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  IF v_reg_norm <> '' AND v_insurer_canon IS NOT NULL THEN
    SELECT c.id INTO v_id
    FROM public.bodyshop_repair_cards c
    INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    WHERE public._recon_reg_norm(c.reg_number) = v_reg_norm
      AND (
        public.normalize_insurer_for_recon(c.insurance_company) = v_insurer_canon
        OR public.normalize_insurer_for_recon(s.invoice_account) = v_insurer_canon
      )
    ORDER BY s.invoice_date DESC NULLS LAST, c.updated_at DESC
    LIMIT 1;
  END IF;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_event_main_inr(
  p_inferred text,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_gst_inr numeric,
  p_use_split boolean DEFAULT false
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_inferred = 'GST_ONLY' THEN 0
    WHEN p_use_split AND p_net_advised_inr IS NOT NULL AND abs(coalesce(p_net_inr, 0) - coalesce(p_net_advised_inr, 0)) > 0.02
      THEN greatest(coalesce(p_net_advised_inr, 0), 0)
    WHEN coalesce(p_gst_inr, 0) > 0.01 AND abs(coalesce(p_net_inr, 0) - coalesce(p_gst_inr, 0)) > 0.02
      THEN greatest(coalesce(p_net_inr, 0) - coalesce(p_gst_inr, 0), 0)
    ELSE coalesce(p_net_advised_inr, p_net_inr, 0)
  END;
$$;

-- Patch effective MAIN in sum when P5 active (net_advised schedule rows).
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
        OR (e.event_type = 'payment_advisory' AND COALESCE(e.excluded_from_post, false))
      )
  ),
  deduped AS (
    SELECT b.* FROM base b
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR b.fin_fp IS NULL
      OR b.id = (SELECT min(b2.id) FROM base b2 WHERE b2.fin_fp = b.fin_fp)
  )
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
  ), 0)
  FROM deduped;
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
  PERFORM public.insurance_recon_p7_require_accounts_for_posting();

  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.insurance_recon_corrections WHERE id = p_correction_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'correction not found'; END IF;
  IF v_row.verification_status = 'rejected' THEN
    RAISE EXCEPTION 'correction rejected' USING ERRCODE = '42501';
  END IF;
  IF v_row.verification_status = 'verified' THEN
    RETURN jsonb_build_object('status', 'already_verified', 'correction_id', p_correction_id);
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
      v_revision_source, 'insurance_do', v_src.insurer, v_src.claim_raw, v_src.claim_norm, v_src.match_key,
      v_new_liability, v_new_liability, v_new_tds, 'LIABILITY', 'Liability authorization', 'active',
      v_row.supersedes_event_id,
      jsonb_build_object('correction_id', p_correction_id, 'revision_kind', 'supersede_liability',
        'payload_after', v_row.payload_after, 'evidence_ref', v_row.evidence_ref)
    )
    ON CONFLICT (source_event_id) DO NOTHING
    RETURNING id INTO v_new_event_id;
  END IF;

  IF v_row.correction_kind = 'classification' AND v_row.payload_after ? 'payment_component' THEN
    UPDATE public.insurance_recon_events
    SET payment_component = v_row.payload_after->>'payment_component', record_version = record_version + 1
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

  UPDATE public.insurance_recon_corrections SET verification_status = 'verified' WHERE id = p_correction_id;
  IF v_match_key IS NOT NULL THEN PERFORM public.refresh_insurance_recon_match(v_match_key); END IF;
  RETURN jsonb_build_object('status', 'finalized', 'correction_id', p_correction_id,
    'match_key', v_match_key, 'revision_event_id', v_new_event_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p8_resolve_stale_exceptions(p_limit integer DEFAULT 2000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_n int;
BEGIN
  WITH resolved AS (
    UPDATE public.insurance_recon_managed_exceptions me
    SET status = 'resolved', resolved_at = now(), updated_at = now()
    FROM public.insurance_recon_claim_status cs
    WHERE me.match_key = cs.match_key
      AND me.status = 'open'
      AND me.exception_code IN ('GST_DOUBLE_COUNT_RISK', 'GST_DOUBLE_COUNT_RISK')
      AND coalesce((cs.integrity_flags->>'gst_double_count_risk')::boolean, false) = false
    RETURNING me.id
  )
  SELECT count(*) INTO v_n FROM resolved;
  RETURN jsonb_build_object('resolved', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p8_sync_match_exceptions(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE cs public.insurance_recon_claim_status%ROWTYPE;
  c text;
BEGIN
  SELECT * INTO cs FROM public.insurance_recon_claim_status WHERE match_key = p_match_key;
  IF NOT FOUND THEN RETURN; END IF;

  IF coalesce((cs.integrity_flags->>'gst_double_count_risk')::boolean, false) THEN
    PERFORM public.insurance_recon_p8_upsert_exception(
      p_match_key, 'GST_DOUBLE_COUNT_RISK', p_match_key || ':GST_DOUBLE_COUNT_RISK',
      jsonb_build_object('effective_gst', cs.effective_gst, 'effective_main', cs.effective_main), 'review'
    );
  ELSE
    UPDATE public.insurance_recon_managed_exceptions
    SET status = 'resolved', resolved_at = now(), updated_at = now()
    WHERE match_key = p_match_key
      AND exception_code = 'GST_DOUBLE_COUNT_RISK'
      AND status = 'open';
  END IF;

  IF cs.exception_codes IS NOT NULL THEN
    FOREACH c IN ARRAY cs.exception_codes LOOP
      PERFORM public.insurance_recon_p8_upsert_exception(
        p_match_key, c, p_match_key || ':' || c,
        jsonb_build_object('action_code', cs.action_code), 'review'
      );
    END LOOP;
  END IF;
END;
$$;

-- Replace GST flag assignment in refresh (full body from DBL-0149 with integrity helper).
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
    'matcher_resolver_revision', '20261205-dbl-0151'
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

  SELECT e.insurer, e.claim_norm, e.vehicle,
    nullif(btrim(COALESCE(e.payload->>'invoice_number', e.payload->>'invoice_no', e.payload->>'invoice')), '')
  INTO v_insurer, v_claim_norm, v_vehicle, v_invoice
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.effective_status = 'active'
  ORDER BY e.ingested_at DESC NULLS LAST LIMIT 1;

  v_card_id := public.resolve_bodyshop_card_for_recon(v_insurer, v_claim_norm, v_vehicle, v_invoice);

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
    WHEN v_claim_norm IS NOT NULL AND v_vehicle IS NOT NULL THEN 100
    WHEN v_claim_norm IS NOT NULL THEN 90 ELSE 70 END;

  v_mail_do := public._insurance_recon_effective_mail_do(v_key);
  IF v_card_id IS NOT NULL THEN v_internal_do := public._insurance_recon_internal_do_amount(v_card_id); END IF;

  IF v_card_id IS NULL THEN
    v_exceptions := array_append(v_exceptions, 'NO_CARD');
    v_msgs := v_msgs || jsonb_build_array(jsonb_build_object('code', 'NO_CARD', 'text', 'No repair card for match_key'));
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
    SELECT e.utr INTO v_utr FROM public.insurance_recon_events e
    WHERE e.match_key = v_key AND e.utr IS NOT NULL AND e.excluded_from_post = false
    ORDER BY e.ingested_at DESC LIMIT 1;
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
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_activate_p5_p7_production()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.insurance_recon_settings SET value = 'true' WHERE key IN (
    'phase2_p5_split_payment_rules_active',
    'phase2_p7_accounts_gate_active'
  );
  RETURN jsonb_build_object(
    'p5', true,
    'p7', true,
    'note', 'P7 gates correction finalize when authenticated; ledger posting unchanged'
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.insurance_recon_integrity_advice_flags(text, numeric, numeric, numeric, numeric, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_p8_resolve_stale_exceptions(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_activate_p5_p7_production() TO service_role;