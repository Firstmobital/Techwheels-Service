-- DB-wide Phase 2 production activation (P2–P8); pilot superseded when global gates on.

INSERT INTO public.insurance_recon_settings (key, value)
VALUES ('p2_classification_revision', '20261205-dbl-0149-phase2')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.insurance_recon_phase2_classification_revision()
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(
    (SELECT value FROM public.insurance_recon_settings WHERE key = 'p2_classification_revision'),
    '20261205-dbl-0149-phase2'
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_dbwide_financial_aggregate(p_since timestamptz DEFAULT '2026-03-01T00:00:00+05:30'::timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object(
    'since', p_since,
    'claim_rows',
      (SELECT count(*) FROM public.insurance_recon_claim_status cs WHERE cs.last_event_at >= p_since),
    'sum_effective_main_inr',
      (SELECT coalesce(sum(cs.effective_main), 0) FROM public.insurance_recon_claim_status cs WHERE cs.last_event_at >= p_since),
    'sum_effective_gst_inr',
      (SELECT coalesce(sum(cs.effective_gst), 0) FROM public.insurance_recon_claim_status cs WHERE cs.last_event_at >= p_since),
    'sum_effective_tds_inr',
      (SELECT coalesce(sum(cs.effective_tds), 0) FROM public.insurance_recon_claim_status cs WHERE cs.last_event_at >= p_since),
    'gst_double_count_risk_rows',
      (SELECT count(*) FROM public.insurance_recon_claim_status cs
       WHERE cs.last_event_at >= p_since AND (cs.integrity_flags->>'gst_double_count_risk')::boolean IS TRUE)
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_activate_phase2_production(p_run_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_pilot_active';
  UPDATE public.insurance_recon_settings SET value = '[]' WHERE key = 'phase2_pilot_match_keys';
  UPDATE public.insurance_recon_settings SET value = coalesce(nullif(btrim(p_run_id), ''), 'dbwide-' || to_char(now(), 'YYYYMMDD')) WHERE key = 'phase2_pilot_run_id';

  UPDATE public.insurance_recon_settings SET value = 'true' WHERE key IN (
    'phase2_p2_classification_active',
    'phase2_p3_liability_version_active',
    'phase2_p4_outstanding_authoritative_active',
    'phase2_p6_recalc_queue_active',
    'phase2_p8_managed_exceptions_active'
  );
  -- P5/P7 remain off until posting workflow explicitly approved.

  RETURN jsonb_build_object(
    'status', 'activated',
    'run_id', (SELECT value FROM public.insurance_recon_settings WHERE key = 'phase2_pilot_run_id'),
    'aggregate_before', public.insurance_recon_dbwide_financial_aggregate()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_rollback_phase2_production(p_run_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key IN (
    'phase2_p2_classification_active',
    'phase2_p3_liability_version_active',
    'phase2_p4_outstanding_authoritative_active',
    'phase2_p6_recalc_queue_active',
    'phase2_p8_managed_exceptions_active',
    'phase2_pilot_active'
  );
  RETURN jsonb_build_object('status', 'gates_off', 'run_id', p_run_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_drain_recalc_queue(p_limit integer DEFAULT 200)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE r record; v_n int := 0;
BEGIN
  IF NOT public.insurance_recon_phase2_setting_enabled('phase2_p6_recalc_queue_active') THEN
    RETURN jsonb_build_object('drained', 0, 'reason', 'p6_off');
  END IF;
  FOR r IN
    SELECT match_key FROM public.insurance_recon_recalc_queue
    WHERE completed_at IS NULL
    ORDER BY requested_at ASC
    LIMIT greatest(1, least(p_limit, 2000))
  LOOP
    PERFORM public.refresh_insurance_recon_match(r.match_key);
    UPDATE public.insurance_recon_recalc_queue
    SET completed_at = now(), attempt_count = attempt_count + 1, last_error = NULL
    WHERE match_key = r.match_key;
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('drained', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match_all(p_since timestamptz DEFAULT (now() - interval '30 days'))
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE v_key text; v_n integer := 0;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  FOR v_key IN
    SELECT DISTINCT u.match_key
    FROM (
      SELECT e.match_key FROM public.insurance_recon_events e
      WHERE e.match_key IS NOT NULL AND e.ingested_at >= p_since
      UNION
      SELECT cs.match_key FROM public.insurance_recon_claim_status cs
      WHERE cs.match_key IS NOT NULL AND cs.last_event_at >= p_since
    ) u
    WHERE u.match_key IS NOT NULL
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;

-- Stamp P2 revision on integrity_flags when classification rules apply.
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
    'matcher_setting', v_mver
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

  IF abs(v_raw_main - v_eff_main) > 0.02 OR abs(v_raw_gst - v_eff_gst) > 0.02 THEN
    v_integrity := v_integrity || jsonb_build_object('gst_double_count_risk', true);
  END IF;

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
      IF v_mail_do IS NOT NULL AND v_mail_do > 0 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      ELSIF v_kpi_main > 0.01 THEN
        v_exceptions := array_append(v_exceptions, 'DO_CAPTURE_MISSING');
      END IF;
    END IF;

    IF v_mail_do IS NOT NULL AND v_mail_do > 0
      AND v_internal_do IS NOT NULL AND v_internal_do > 0
      AND abs(v_internal_do - v_mail_do) > 0.50
    THEN
      v_exceptions := array_append(v_exceptions, 'DO_AMOUNT_MISMATCH');
    END IF;

    IF v_kpi_main > 0.01 AND v_posted_main < 0.01 THEN
      v_exceptions := array_append(v_exceptions, 'POST_MISSING');
    ELSIF v_kpi_main > 0.01 AND abs(v_posted_main - v_kpi_main) > 0.01 THEN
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

    IF v_kpi_main > 0.01 AND v_posted_main > 0.01
      AND (v_utr IS NULL OR btrim(COALESCE(v_utr, '')) = '')
    THEN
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

GRANT EXECUTE ON FUNCTION public.insurance_recon_dbwide_financial_aggregate(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_activate_phase2_production(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_rollback_phase2_production(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_drain_recalc_queue(integer) TO service_role;