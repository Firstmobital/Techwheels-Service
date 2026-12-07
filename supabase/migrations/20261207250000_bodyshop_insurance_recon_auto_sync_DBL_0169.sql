-- DBL-0169 — Auto mail recon: DO capture (Phase A) + MAIN/GST/TDS ledger gaps (Phase B).
-- Uses effective component sums + insurance_do mail DO; never derived DO on partial/GST-only advice.

CREATE OR REPLACE FUNCTION public.bodyshop_recon_card_is_cash_or_foc(p_repair_card_id integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT lower(btrim(coalesce(c.customer_type, ''))) IN ('cash', 'foc')
  FROM public.bodyshop_repair_cards c
  WHERE c.id = p_repair_card_id;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recon_derived_do_allowed(p_match_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_mail_do numeric;
  v_main numeric;
  v_gst numeric;
  v_integrity jsonb;
BEGIN
  v_mail_do := public._insurance_recon_effective_mail_do(p_match_key);
  IF coalesce(v_mail_do, 0) > 0 THEN
    RETURN false;
  END IF;

  v_main := public.sum_insurance_recon_effective_component(p_match_key, 'MAIN');
  v_gst := public.sum_insurance_recon_effective_component(p_match_key, 'GST');

  IF coalesce(v_main, 0) <= 0.01 THEN
    RETURN false;
  END IF;

  IF coalesce(v_main, 0) <= 0.01 AND coalesce(v_gst, 0) > 0.01 THEN
    RETURN false;
  END IF;

  SELECT coalesce(cs.integrity_flags, '{}'::jsonb)
    INTO v_integrity
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = p_match_key;

  IF coalesce(v_integrity ->> 'gst_double_count_risk', 'false') = 'true' THEN
    RETURN false;
  END IF;

  IF 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (
    coalesce(
      (SELECT cs.exception_codes FROM public.insurance_recon_claim_status cs WHERE cs.match_key = p_match_key),
      '{}'::text[]
    )
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recon_target_do_inr(
  p_match_key text,
  OUT target_do numeric,
  OUT do_source text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_mail numeric;
  v_main numeric;
  v_gst numeric;
  v_tds numeric;
BEGIN
  target_do := NULL;
  do_source := NULL;

  v_mail := public._insurance_recon_effective_mail_do(p_match_key);
  IF coalesce(v_mail, 0) > 0 THEN
    target_do := round(v_mail, 2);
    do_source := 'insurance_do_event';
    RETURN;
  END IF;

  IF NOT public.bodyshop_recon_derived_do_allowed(p_match_key) THEN
    RETURN;
  END IF;

  v_main := public.sum_insurance_recon_effective_component(p_match_key, 'MAIN');
  v_gst := public.sum_insurance_recon_effective_component(p_match_key, 'GST');
  v_tds := public.sum_insurance_recon_effective_component(p_match_key, 'TDS');
  target_do := round(coalesce(v_main, 0) + coalesce(v_gst, 0) - coalesce(v_tds, 0), 2);
  IF target_do > 0.01 THEN
    do_source := 'advisory_derived';
  ELSE
    target_do := NULL;
    do_source := NULL;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_recon_auto_import_token(p_match_key text, p_component text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'ins-recon-auto:' || left(replace(btrim(p_match_key), '|', '_'), 80) || ':' || lower(btrim(p_component));
$$;

-- Mirror insuranceReconAdvisedAmounts() in src/lib/insuranceReconAudit.ts (Recovery / gap fix authority).
CREATE OR REPLACE FUNCTION public.bodyshop_recon_advised_components(p_match_key text)
RETURNS TABLE(main_inr numeric, gst_inr numeric, tds_inr numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_if jsonb;
  v_dedup boolean;
  v_kpi boolean;
  v_p2 boolean;
  v_p2_split boolean;
  v_gst_risk boolean;
  v_s record;
BEGIN
  SELECT cs.integrity_flags, cs.suggested_main, cs.suggested_gst, cs.suggested_tds,
         cs.effective_main, cs.effective_gst, cs.effective_tds
    INTO v_s
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = p_match_key;

  IF NOT FOUND THEN
    main_inr := NULL; gst_inr := NULL; tds_inr := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_if := coalesce(v_s.integrity_flags, '{}'::jsonb);
  v_dedup := coalesce(v_if ->> 'financial_duplicate_dedup', 'false') = 'true';
  v_kpi := v_if ->> 'kpi_calculation_revision' = '20261205-dbl-0128';
  v_p2 := coalesce(v_if ->> 'p2_classification_active', 'false') = 'true';
  v_p2_split := coalesce(v_if ->> 'p2_tranche_split', 'false') = 'true';
  v_gst_risk := coalesce(v_if ->> 'gst_double_count_risk', 'false') = 'true' AND NOT v_p2_split;

  IF v_dedup OR v_p2 THEN
    main_inr := coalesce(v_s.effective_main, v_s.suggested_main);
    gst_inr := coalesce(v_s.effective_gst, v_s.suggested_gst);
    tds_inr := coalesce(v_s.effective_tds, v_s.suggested_tds);
  ELSIF v_kpi THEN
    main_inr := coalesce(v_s.suggested_main, v_s.effective_main);
    gst_inr := coalesce(v_s.suggested_gst, v_s.effective_gst);
    tds_inr := coalesce(v_s.suggested_tds, v_s.effective_tds);
  ELSIF v_gst_risk THEN
    main_inr := coalesce(v_s.effective_main, v_s.suggested_main);
    gst_inr := coalesce(v_s.effective_gst, v_s.suggested_gst);
    tds_inr := coalesce(v_s.effective_tds, v_s.suggested_tds);
  ELSE
    main_inr := v_s.suggested_main;
    gst_inr := v_s.suggested_gst;
    tds_inr := v_s.suggested_tds;
  END IF;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_capture_do(
  p_repair_card_id integer,
  p_do_amount numeric
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_id bigint;
  v_parts text;
  v_amt numeric;
BEGIN
  v_amt := round(coalesce(p_do_amount, 0), 2);
  IF v_amt <= 0 THEN
    RETURN;
  END IF;
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  v_id := public._bodyshop_ensure_settlement(p_repair_card_id);
  SELECT coalesce(c.parts_entry_status, 'pending') INTO v_parts
    FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id;
  IF EXISTS (
    SELECT 1 FROM public.bodyshop_settlements s WHERE s.id = v_id AND coalesce(s.invoice_amount, 0) >= 0
  ) THEN
    v_parts := 'billed';
  END IF;
  UPDATE public.bodyshop_settlements s
     SET do_amount = v_amt,
         do_status = 'received',
         do_not_received = false,
         updated_at = now(),
         updated_by = 'insurance-recon-auto@system'
   WHERE s.id = v_id;
  UPDATE public.bodyshop_repair_cards c
     SET do_amount = v_amt,
         do_status = 'received',
         parts_entry_status = v_parts,
         updated_at = now()
   WHERE c.id = p_repair_card_id;
  PERFORM public.recalc_bodyshop_settlement(v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_post_do_gap(
  p_repair_card_id integer,
  p_component text,
  p_amount numeric,
  p_txn_date date,
  p_reference text,
  p_import_row_token text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_id bigint;
  v_amt numeric;
  v_comp text;
  v_token text;
  v_do numeric;
BEGIN
  v_comp := upper(btrim(coalesce(p_component, '')));
  v_amt := round(coalesce(p_amount, 0), 2);
  v_token := nullif(btrim(p_import_row_token), '');
  IF v_amt <= 0.005 OR v_comp NOT IN ('MAIN', 'GST', 'TDS') OR v_token IS NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.bodyshop_settlement_lines l
     WHERE l.repair_card_id = p_repair_card_id
       AND l.import_row_token = v_token
       AND l.component = v_comp
       AND NOT l.is_reversed
       AND l.line_type <> 'reversal'
  ) THEN
    RETURN false;
  END IF;
  v_id := public._bodyshop_ensure_settlement(p_repair_card_id);
  SELECT coalesce(s.do_amount, c.do_amount) INTO v_do
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE s.id = v_id;
  IF coalesce(v_do, 0) <= 0 THEN
    RAISE EXCEPTION 'DO amount must be captured before posting DO payment' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.bodyshop_settlement_lines (
    settlement_id, repair_card_id, party, line_type, component, amount,
    txn_date, reference, remarks, actor_id, actor_email, import_row_token
  ) VALUES (
    v_id, p_repair_card_id, 'insurance', 'do_component', v_comp, v_amt,
    coalesce(p_txn_date, CURRENT_DATE), p_reference,
    'Auto mail recon (' || v_comp || ')',
    NULL, 'insurance-recon-auto@system', v_token
  );
  UPDATE public.bodyshop_settlements SET do_not_received = false, updated_by = 'insurance-recon-auto@system' WHERE id = v_id;
  PERFORM public.recalc_bodyshop_settlement(v_id);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_for_card(
  p_repair_card_id integer,
  p_dry_run boolean DEFAULT false,
  p_refresh_first boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_match_key text;
  v_confidence smallint;
  v_exceptions text[];
  v_target_do numeric;
  v_do_source text;
  v_internal_do numeric;
  v_main_tgt numeric;
  v_gst_tgt numeric;
  v_tds_tgt numeric;
  v_posted_main numeric;
  v_posted_gst numeric;
  v_posted_tds numeric;
  v_gap_main numeric;
  v_gap_gst numeric;
  v_gap_tds numeric;
  v_ref text;
  v_txn date;
  v_token text;
  v_outcome text := 'skipped';
  v_reason text := NULL;
  v_do_captured boolean := false;
  v_lines_posted jsonb := '[]'::jsonb;
  v_flag boolean := false;
  v_match_count integer;
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'invalid_card_id');
  END IF;

  IF public.bodyshop_recon_card_is_cash_or_foc(p_repair_card_id) THEN
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'cash_or_foc', 'repair_card_id', p_repair_card_id);
  END IF;

  IF coalesce(current_setting('bodyshop.insurance_recon_sync_depth', true), '') = '1' THEN
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'sync_reentrant', 'repair_card_id', p_repair_card_id);
  END IF;

  PERFORM set_config('bodyshop.insurance_recon_sync_depth', '1', true);

  IF p_refresh_first THEN
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
    PERFORM public.refresh_insurance_recon_for_repair_card(p_repair_card_id);
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
  END IF;

  SELECT count(DISTINCT cs.match_key)::integer
    INTO v_match_count
    FROM public.insurance_recon_claim_status cs
   WHERE cs.repair_card_id = p_repair_card_id;

  IF coalesce(v_match_count, 0) = 0 THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'no_recon_match', 'repair_card_id', p_repair_card_id);
  END IF;

  IF v_match_count > 1 THEN
    v_flag := true;
    v_outcome := 'flagged';
    v_reason := 'multiple_match_keys';
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_ensure_settlement(p_repair_card_id);
      UPDATE public.bodyshop_settlements s
         SET needs_accounts_review = true, updated_at = now()
       WHERE s.repair_card_id = p_repair_card_id;
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', v_outcome, 'reason', v_reason, 'repair_card_id', p_repair_card_id, 'match_key_count', v_match_count
    );
  END IF;

  SELECT cs.match_key, cs.match_confidence, coalesce(cs.exception_codes, '{}'::text[])
    INTO v_match_key, v_confidence, v_exceptions
    FROM public.insurance_recon_claim_status cs
   WHERE cs.repair_card_id = p_repair_card_id
   ORDER BY cs.updated_at DESC
   LIMIT 1;

  IF v_confidence < 90 THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'skipped', 'reason', 'low_match_confidence', 'repair_card_id', p_repair_card_id,
      'match_key', v_match_key, 'confidence', v_confidence
    );
  END IF;

  IF 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (v_exceptions) THEN
    v_flag := true;
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_ensure_settlement(p_repair_card_id);
      UPDATE public.bodyshop_settlements s SET needs_accounts_review = true, updated_at = now()
       WHERE s.repair_card_id = p_repair_card_id;
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'flagged', 'reason', 'duplicate_financial_evidence',
      'repair_card_id', p_repair_card_id, 'match_key', v_match_key
    );
  END IF;

  SELECT t.target_do, t.do_source
    INTO v_target_do, v_do_source
    FROM public.bodyshop_recon_target_do_inr(v_match_key) t;

  v_internal_do := public._insurance_recon_internal_do_amount(p_repair_card_id);

  IF coalesce(v_target_do, 0) <= 0 THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'skipped', 'reason', 'no_verified_do', 'repair_card_id', p_repair_card_id, 'match_key', v_match_key
    );
  END IF;

  IF coalesce(v_internal_do, 0) > 0 AND abs(coalesce(v_internal_do, 0) - v_target_do) > 0.5 THEN
    v_flag := true;
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_ensure_settlement(p_repair_card_id);
      UPDATE public.bodyshop_settlements s SET needs_accounts_review = true, updated_at = now()
       WHERE s.repair_card_id = p_repair_card_id;
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'flagged', 'reason', 'do_amount_mismatch',
      'repair_card_id', p_repair_card_id, 'match_key', v_match_key,
      'internal_do', v_internal_do, 'target_do', v_target_do, 'do_source', v_do_source
    );
  END IF;

  IF coalesce(v_internal_do, 0) <= 0 THEN
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_capture_do(p_repair_card_id, v_target_do);
    END IF;
    v_do_captured := true;
    v_internal_do := v_target_do;
  END IF;

  SELECT cs.suggested_reference INTO v_ref
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_match_key;

  SELECT coalesce(a.main_inr, 0), coalesce(a.gst_inr, 0), coalesce(a.tds_inr, 0)
    INTO v_main_tgt, v_gst_tgt, v_tds_tgt
    FROM public.bodyshop_recon_advised_components(v_match_key) a;

  SELECT
    coalesce(sum(CASE WHEN component = 'MAIN' THEN amount ELSE 0 END), 0),
    coalesce(sum(CASE WHEN component = 'GST' THEN amount ELSE 0 END), 0),
    coalesce(sum(CASE WHEN component = 'TDS' THEN amount ELSE 0 END), 0)
  INTO v_posted_main, v_posted_gst, v_posted_tds
  FROM public.bodyshop_settlement_lines l
  WHERE l.repair_card_id = p_repair_card_id
    AND l.party = 'insurance'
    AND l.is_reversed = false
    AND l.line_type = 'do_component';

  v_gap_main := round(greatest(coalesce(v_main_tgt, 0) - coalesce(v_posted_main, 0), 0), 2);
  v_gap_gst := round(greatest(coalesce(v_gst_tgt, 0) - coalesce(v_posted_gst, 0), 0), 2);
  v_gap_tds := round(greatest(coalesce(v_tds_tgt, 0) - coalesce(v_posted_tds, 0), 0), 2);

  IF coalesce(v_posted_main, 0) > coalesce(v_main_tgt, 0) + 0.01
     OR coalesce(v_posted_gst, 0) > coalesce(v_gst_tgt, 0) + 0.01
     OR coalesce(v_posted_tds, 0) > coalesce(v_tds_tgt, 0) + 0.01 THEN
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_ensure_settlement(p_repair_card_id);
      UPDATE public.bodyshop_settlements s SET needs_accounts_review = true, updated_at = now()
       WHERE s.repair_card_id = p_repair_card_id;
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'flagged', 'reason', 'ledger_over_posted',
      'repair_card_id', p_repair_card_id, 'match_key', v_match_key,
      'targets', jsonb_build_object('main', v_main_tgt, 'gst', v_gst_tgt, 'tds', v_tds_tgt),
      'posted', jsonb_build_object('main', v_posted_main, 'gst', v_posted_gst, 'tds', v_posted_tds),
      'do_captured', v_do_captured, 'do_source', v_do_source
    );
  END IF;

  SELECT coalesce(max(e.email_date_ist), max(e.payment_date), CURRENT_DATE)
    INTO v_txn
    FROM public.insurance_recon_events e
   WHERE e.match_key = v_match_key
     AND e.effective_status = 'active'
     AND NOT e.excluded_from_post;

  IF NOT p_dry_run THEN
    IF v_gap_main > 0.005 THEN
      v_token := public._bodyshop_recon_auto_import_token(v_match_key, 'MAIN');
      IF public._bodyshop_insurance_recon_post_do_gap(p_repair_card_id, 'MAIN', v_gap_main, v_txn, v_ref, v_token) THEN
        v_lines_posted := v_lines_posted || jsonb_build_array(jsonb_build_object('component', 'MAIN', 'amount', v_gap_main));
      END IF;
    END IF;
    IF v_gap_gst > 0.005 THEN
      v_token := public._bodyshop_recon_auto_import_token(v_match_key, 'GST');
      IF public._bodyshop_insurance_recon_post_do_gap(p_repair_card_id, 'GST', v_gap_gst, v_txn, v_ref, v_token) THEN
        v_lines_posted := v_lines_posted || jsonb_build_array(jsonb_build_object('component', 'GST', 'amount', v_gap_gst));
      END IF;
    END IF;
    IF v_gap_tds > 0.005 THEN
      v_token := public._bodyshop_recon_auto_import_token(v_match_key, 'TDS');
      IF public._bodyshop_insurance_recon_post_do_gap(p_repair_card_id, 'TDS', v_gap_tds, v_txn, v_ref, v_token) THEN
        v_lines_posted := v_lines_posted || jsonb_build_array(jsonb_build_object('component', 'TDS', 'amount', v_gap_tds));
      END IF;
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
    PERFORM public.refresh_insurance_recon_for_repair_card(p_repair_card_id);
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
  END IF;

  v_outcome := CASE
    WHEN v_do_captured OR jsonb_array_length(v_lines_posted) > 0 OR (v_gap_main + v_gap_gst + v_gap_tds) > 0.005 THEN
      CASE WHEN p_dry_run THEN 'eligible' ELSE 'processed' END
    ELSE 'skipped'
  END;

  PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);

  RETURN jsonb_build_object(
    'outcome', v_outcome,
    'repair_card_id', p_repair_card_id,
    'match_key', v_match_key,
    'do_source', v_do_source,
    'target_do', v_target_do,
    'do_captured', v_do_captured,
    'gaps', jsonb_build_object('main', v_gap_main, 'gst', v_gap_gst, 'tds', v_gap_tds),
    'targets', jsonb_build_object('main', v_main_tgt, 'gst', v_gst_tgt, 'tds', v_tds_tgt),
    'posted', jsonb_build_object('main', v_posted_main, 'gst', v_posted_gst, 'tds', v_posted_tds),
    'lines_posted', v_lines_posted,
    'dry_run', p_dry_run
  );
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_backfill(
  p_dry_run boolean DEFAULT true,
  p_limit integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card_id integer;
  v_result jsonb;
  v_processed integer := 0;
  v_eligible integer := 0;
  v_skipped integer := 0;
  v_flagged integer := 0;
  v_do_captured integer := 0;
  v_gap_main_total numeric := 0;
  v_gap_gst_total numeric := 0;
  v_gap_tds_total numeric := 0;
  v_details jsonb := '[]'::jsonb;
  v_lim integer;
  v_outcome text;
BEGIN
  v_lim := CASE WHEN p_limit IS NULL OR p_limit <= 0 THEN 2147483647 ELSE p_limit END;

  FOR v_card_id IN
    SELECT DISTINCT cs.repair_card_id
    FROM public.insurance_recon_claim_status cs
    INNER JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
    WHERE cs.repair_card_id IS NOT NULL
      AND coalesce(c.overall_status, 'active') <> 'cancelled'
      AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
    ORDER BY cs.repair_card_id
    LIMIT v_lim
  LOOP
    v_result := public.sync_bodyshop_insurance_recon_for_card(v_card_id, p_dry_run, true);
    v_details := v_details || jsonb_build_array(v_result);
    v_outcome := v_result ->> 'outcome';

    IF v_outcome IN ('processed', 'eligible') THEN
      v_eligible := v_eligible + 1;
      IF coalesce((v_result ->> 'do_captured')::boolean, false) THEN v_do_captured := v_do_captured + 1; END IF;
      IF NOT p_dry_run AND v_outcome = 'processed' THEN v_processed := v_processed + 1; END IF;
      IF p_dry_run THEN
        v_gap_main_total := v_gap_main_total + coalesce((v_result -> 'gaps' ->> 'main')::numeric, 0);
        v_gap_gst_total := v_gap_gst_total + coalesce((v_result -> 'gaps' ->> 'gst')::numeric, 0);
        v_gap_tds_total := v_gap_tds_total + coalesce((v_result -> 'gaps' ->> 'tds')::numeric, 0);
      ELSE
        SELECT v_gap_main_total + coalesce(sum((x ->> 'amount')::numeric), 0) INTO v_gap_main_total
          FROM jsonb_array_elements(coalesce(v_result -> 'lines_posted', '[]'::jsonb)) x
         WHERE x ->> 'component' = 'MAIN';
        SELECT v_gap_gst_total + coalesce(sum((x ->> 'amount')::numeric), 0) INTO v_gap_gst_total
          FROM jsonb_array_elements(coalesce(v_result -> 'lines_posted', '[]'::jsonb)) x
         WHERE x ->> 'component' = 'GST';
        SELECT v_gap_tds_total + coalesce(sum((x ->> 'amount')::numeric), 0) INTO v_gap_tds_total
          FROM jsonb_array_elements(coalesce(v_result -> 'lines_posted', '[]'::jsonb)) x
         WHERE x ->> 'component' = 'TDS';
      END IF;
    ELSIF v_outcome = 'flagged' THEN
      v_flagged := v_flagged + 1;
    ELSE
      v_skipped := v_skipped + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'cards_scanned', jsonb_array_length(v_details),
    'eligible', v_eligible,
    'processed', v_processed,
    'skipped', v_skipped,
    'flagged', v_flagged,
    'do_captured', v_do_captured,
    'gap_main_inr', round(v_gap_main_total, 2),
    'gap_gst_inr', round(v_gap_gst_total, 2),
    'gap_tds_inr', round(v_gap_tds_total, 2),
    'details', v_details
  );
END;
$$;

COMMENT ON FUNCTION public.sync_bodyshop_insurance_recon_for_card(integer, boolean, boolean) IS
  'Phase A/B mail recon auto-sync: DO capture + positive MAIN/GST/TDS gaps; flags conflicts.';

REVOKE ALL ON FUNCTION public.sync_bodyshop_insurance_recon_for_card(integer, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_bodyshop_insurance_recon_for_card(integer, boolean, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.sync_bodyshop_insurance_recon_backfill(boolean, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_bodyshop_insurance_recon_backfill(boolean, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_sync_bodyshop_insurance_recon_on_claim_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF lower(btrim(coalesce(NEW.overall_status, 'active'))) = 'cancelled' THEN
    RETURN NEW;
  END IF;
  IF lower(btrim(coalesce(NEW.customer_type, ''))) IN ('cash', 'foc') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND public.normalize_insurance_claim_no(NEW.claim_intimation_no)
       IS NOT DISTINCT FROM public.normalize_insurance_claim_no(OLD.claim_intimation_no) THEN
    RETURN NEW;
  END IF;
  IF nullif(btrim(NEW.claim_intimation_no), '') IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM public.refresh_insurance_recon_for_repair_card(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_bodyshop_insurance_recon_on_claim_link ON public.bodyshop_repair_cards;

CREATE TRIGGER trg_sync_bodyshop_insurance_recon_on_claim_link
  AFTER INSERT OR UPDATE OF claim_intimation_no
  ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_sync_bodyshop_insurance_recon_on_claim_link();

CREATE OR REPLACE FUNCTION public._insurance_recon_post_ingest_card_sync(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
BEGIN
  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '') = '1' THEN
    RETURN;
  END IF;
  IF nullif(btrim(p_match_key), '') IS NULL THEN
    RETURN;
  END IF;
  SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = btrim(p_match_key)
   ORDER BY cs.updated_at DESC
   LIMIT 1;
  IF v_card IS NOT NULL THEN
    PERFORM public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
  END IF;
END;
$$;-- Patched from DBL-0157 + post-ingest auto-sync (DBL-0169)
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
  PERFORM public._insurance_recon_post_ingest_card_sync(v_key);
END;
$$;
