-- DBL-0157: Claim→repair-card linking only (invoice ±window on weak VRN fallback).
-- UTR is never used to pick a card. Advisories/posted KPIs sum all active events on match_key — any date.
-- Weak fallback: any operational mail on match_key within invoice±window (not latest-mail-only).

CREATE OR REPLACE FUNCTION public.resolve_bodyshop_card_for_recon(
  p_insurer text,
  p_claim_norm text,
  p_reg text DEFAULT NULL,
  p_invoice text DEFAULT NULL,
  p_mail_date date DEFAULT NULL,
  p_window_days integer DEFAULT 15,
  p_match_key text DEFAULT NULL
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
  v_window integer;
  v_match_key text;
BEGIN
  v_window := GREATEST(1, LEAST(COALESCE(p_window_days, 15), 45));
  v_match_key := nullif(btrim(p_match_key), '');

  IF nullif(btrim(p_invoice), '') IS NOT NULL THEN
    SELECT s.repair_card_id INTO v_id
    FROM public.bodyshop_settlements s
    WHERE upper(btrim(s.invoice_number)) = upper(btrim(p_invoice))
    ORDER BY s.updated_at DESC
    LIMIT 1;
    IF v_id IS NOT NULL
      AND public.insurance_recon_repair_card_claim_compatible(v_id, p_claim_norm) THEN
      RETURN v_id;
    END IF;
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

  IF v_reg_norm <> '' AND v_insurer_canon IS NOT NULL
    AND (v_match_key IS NOT NULL OR p_mail_date IS NOT NULL) THEN
    SELECT c.id INTO v_id
    FROM public.bodyshop_repair_cards c
    INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    WHERE public._recon_reg_norm(c.reg_number) = v_reg_norm
      AND (
        public.normalize_insurer_for_recon(c.insurance_company) = v_insurer_canon
        OR public.normalize_insurer_for_recon(s.invoice_account) = v_insurer_canon
      )
      AND nullif(btrim(c.claim_intimation_no), '') IS NULL
      AND s.invoice_date IS NOT NULL
      AND (
        (
          v_match_key IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.insurance_recon_events e
            WHERE e.match_key = v_match_key
              AND e.effective_status = 'active'
              AND public.insurance_recon_event_is_operational(e.source_event_id)
              AND public.insurance_recon_mail_date_within_invoice_window(
                COALESCE(
                  e.payment_date,
                  e.email_date_ist,
                  (timezone('Asia/Kolkata', e.ingested_at))::date
                ),
                s.invoice_date,
                v_window
              )
          )
        )
        OR (
          v_match_key IS NULL
          AND public.insurance_recon_mail_date_within_invoice_window(
            p_mail_date, s.invoice_date, v_window
          )
        )
      )
    ORDER BY s.invoice_date DESC NULLS LAST, c.updated_at DESC
    LIMIT 1;
  END IF;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_match_repair_card_id(
  p_insurer text,
  p_claim_norm text,
  p_reg text DEFAULT NULL,
  p_invoice text DEFAULT NULL,
  p_mail_date date DEFAULT NULL,
  p_window_days integer DEFAULT 15,
  p_match_key text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_id integer;
BEGIN
  v_id := public.resolve_bodyshop_card_for_recon(
    p_insurer, p_claim_norm, p_reg, p_invoice, p_mail_date, p_window_days, p_match_key
  );
  IF v_id IS NOT NULL
    AND NOT public.insurance_recon_repair_card_claim_compatible(v_id, p_claim_norm) THEN
    RETURN NULL;
  END IF;
  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.resolve_bodyshop_card_for_recon(text, text, text, text, date, integer, text) IS
  'BODYSHOP-INS-RECON-001: invoice → exact claim → VRN+insurer only if card claim empty and mail(s) within invoice±window. UTR not used. DBL-0153–0157.';

COMMENT ON FUNCTION public.insurance_recon_match_repair_card_id(text, text, text, text, date, integer, text) IS
  'Matcher entry: resolve_bodyshop_card_for_recon + claim-on-card guard; optional match_key for multi-mail window check.';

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

-- Prior 6-arg overloads (0155/0156) superseded by 7-arg signature with DEFAULT p_match_key.
DROP FUNCTION IF EXISTS public.insurance_recon_match_repair_card_id(text, text, text, text, date, integer);
DROP FUNCTION IF EXISTS public.resolve_bodyshop_card_for_recon(text, text, text, text, date, integer);