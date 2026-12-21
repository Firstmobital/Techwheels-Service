-- DBL-0248: Matcher KPI uses advised (scoped) targets; cron drains scoped component underposts.

CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_has_scoped_component_underpost(
  p_repair_card_id integer,
  p_match_key text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_tm numeric;
  v_tg numeric;
  v_tt numeric;
  v_pm numeric;
  v_pg numeric;
  v_pt numeric;
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN false;
  END IF;
  IF NOT public.bodyshop_recon_has_validated_payment_advice(btrim(p_match_key)) THEN
    RETURN false;
  END IF;

  v_tm := public.bodyshop_recon_scoped_advice_target(btrim(p_match_key), 'MAIN');
  v_tg := public.bodyshop_recon_scoped_advice_target(btrim(p_match_key), 'GST');
  v_tt := public.bodyshop_recon_scoped_advice_target(btrim(p_match_key), 'TDS');

  v_pm := coalesce(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'MAIN'), 0);
  v_pg := coalesce(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'GST'), 0);
  v_pt := coalesce(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'TDS'), 0);

  IF (v_tm IS NOT NULL AND v_pm > v_tm + 0.01)
     OR (v_tg IS NOT NULL AND v_pg > v_tg + 0.01)
     OR (v_tt IS NOT NULL AND v_pt > v_tt + 0.01) THEN
    RETURN false;
  END IF;

  RETURN (v_tm IS NOT NULL AND v_pm < v_tm - 0.01)
    OR (v_tg IS NOT NULL AND v_pg < v_tg - 0.01)
    OR (v_tt IS NOT NULL AND v_pt < v_tt - 0.01);
END;
$$;

COMMENT ON FUNCTION public._bodyshop_insurance_recon_has_scoped_component_underpost(integer, text) IS
  'DBL-0248: true when scoped advice target exceeds posted on any component and no structural overpost.';

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_post_missing_batch(
  p_limit integer DEFAULT 12,
  p_after_repair_card_id integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_key text;
  v_n integer := 0;
  v_ok integer := 0;
  v_samples jsonb := '[]'::jsonb;
  v_sync jsonb;
  v_lim integer := greatest(coalesce(p_limit, 12), 1);
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  FOR v_card, v_key IN
    SELECT cs.repair_card_id, cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND (p_after_repair_card_id IS NULL OR cs.repair_card_id > p_after_repair_card_id)
      AND (
        cs.action_code IN ('POST_MISSING', 'AMOUNT_MISMATCH')
        OR public._bodyshop_insurance_recon_has_scoped_component_underpost(cs.repair_card_id, cs.match_key)
      )
    ORDER BY cs.repair_card_id
    LIMIT v_lim
  LOOP
    v_n := v_n + 1;
    BEGIN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, true);
      IF coalesce(v_sync->>'outcome', '') IN ('processed', 'eligible') THEN
        v_ok := v_ok + 1;
      END IF;
      IF jsonb_array_length(v_samples) < 12 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card,
          'match_key', v_key,
          'outcome', v_sync->>'outcome',
          'reason', v_sync->>'reason'
        ));
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        IF jsonb_array_length(v_samples) < 12 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card,
            'match_key', v_key,
            'outcome', 'error',
            'reason', left(SQLERRM, 200)
          ));
        END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'attempted', v_n,
    'processed_ok', v_ok,
    'samples', v_samples
  );
END;
$$;

-- refresh_insurance_recon_match: KPI + component-gap exceptions (from DBL-0245b + advised authority)
CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match(p_match_key text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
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
  v_prev_card integer;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN RETURN; END IF;

  v_mver := public.insurance_recon_matcher_version();
  v_kpi_rev := public.insurance_recon_kpi_calculation_revision();
  v_use_new_kpi := (v_kpi_rev = '20261205-dbl-0128');

  SELECT cs.repair_card_id INTO v_prev_card
  FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key = v_key;

  v_integrity := jsonb_build_object(
    'kpi_calculation', CASE WHEN v_use_new_kpi THEN 'effective_component_sums' ELSE 'raw_net_sum_v2' END,
    'kpi_calculation_revision', v_kpi_rev,
    'matcher_setting', v_mver,
    'matcher_resolver_revision', '20261210-dbl-0180',
    'card_link_rule', 'accumulated_identity; placeholder_vrn_ignored; preserve_compatible_prior_link'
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

  SELECT i.insurer, i.claim_norm, i.vehicle, i.invoice
  INTO v_insurer, v_claim_norm, v_vehicle, v_invoice
  FROM public.insurance_recon_resolve_match_identity(v_key) i;

  v_card_id := public.insurance_recon_resolve_repair_card_for_match_key(v_key);

  IF v_card_id IS NOT NULL
     AND v_prev_card IS NOT NULL
     AND v_card_id = v_prev_card
     AND public.insurance_recon_match_repair_card_id(
       v_insurer, v_claim_norm, v_vehicle, v_invoice, NULL, 45, v_key
     ) IS NULL THEN
    v_integrity := v_integrity || jsonb_build_object(
      'card_link_preserved', true,
      'card_link_preserved_revision', '20261211-dbl-0193'
    );
  END IF;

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

  IF public.bodyshop_recon_has_validated_payment_advice(v_key) THEN
    SELECT coalesce(ac.main_inr, 0), coalesce(ac.gst_inr, 0), coalesce(ac.tds_inr, 0)
      INTO v_kpi_main, v_kpi_gst, v_kpi_tds
      FROM public.bodyshop_recon_advised_components(v_key) ac;
    v_integrity := v_integrity || jsonb_build_object('matcher_kpi_source', 'bodyshop_recon_advised_components');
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

  v_confidence := public.insurance_recon_compute_match_confidence(
    v_card_id, v_key, v_insurer, v_claim_norm, v_vehicle
  );
  v_integrity := v_integrity || jsonb_build_object(
    'match_confidence_revision', '20261211-dbl-0193'
  );

  v_mail_do := public._insurance_recon_effective_mail_do(v_key);
  IF v_card_id IS NOT NULL THEN v_internal_do := public._insurance_recon_internal_do_amount(v_card_id); END IF;

  IF v_card_id IS NULL THEN
    v_exceptions := array_append(v_exceptions, 'NO_CARD');
    IF nullif(btrim(v_claim_norm), '') IS NOT NULL
      AND public.insurance_recon_reg_norm_for_card_link(v_vehicle) <> ''
      AND public.normalize_insurer_for_recon(v_insurer) IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.bodyshop_repair_cards c
        INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
        WHERE public._recon_reg_norm(c.reg_number) = public.insurance_recon_reg_norm_for_card_link(v_vehicle)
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
    ELSIF (v_kpi_gst > 0.01 AND v_posted_gst + 0.01 < v_kpi_gst)
       OR (v_kpi_tds > 0.01 AND v_posted_tds + 0.01 < v_kpi_tds)
       OR (v_kpi_main > 0.01 AND v_posted_main + 0.01 < v_kpi_main) THEN
      v_exceptions := array_append(v_exceptions, 'AMOUNT_MISMATCH');
    END IF;
    v_utr := public.insurance_recon_resolve_advice_utr(v_key);
    IF v_kpi_main > 0.01 AND v_posted_main > 0.01 AND (v_utr IS NULL OR btrim(COALESCE(v_utr, '')) = '') THEN
      v_exceptions := array_append(v_exceptions, 'REF_MISSING');
    END IF;
  END IF;

  IF array_length(v_exceptions, 1) IS NULL THEN v_action := 'OK';
  ELSE
    v_action := 'OK';
    IF 'NO_CARD' = ANY (v_exceptions) THEN v_action := 'NO_CARD';
    ELSIF 'DO_CAPTURE_MISSING' = ANY (v_exceptions) THEN v_action := 'DO_CAPTURE_MISSING';
    ELSIF 'DO_AMOUNT_MISMATCH' = ANY (v_exceptions) AND v_card_id IS NULL THEN v_action := 'DO_AMOUNT_MISMATCH';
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
$function$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261221-dbl-0248';
$$;