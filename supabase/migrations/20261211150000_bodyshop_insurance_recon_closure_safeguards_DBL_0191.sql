-- DBL-0191: Closure safeguards — skip live auto-sync during workbook population refresh;
-- resolve advice UTR on auto gap post; block component gap-fill when ledger already structurally exceeds scoped targets.

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_workbook_mailbox_population()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE nullif(btrim(e.match_key), '') IS NOT NULL
      AND e.event_type = 'mailbox_evidence'
      AND e.effective_status = 'active'
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
      AND (
        jsonb_array_length(COALESCE(public.insurance_recon_normalize_extracted_payment(e.payload)->'rows', '[]'::jsonb)) > 0
        OR jsonb_array_length(
          COALESCE(public.insurance_recon_normalize_extracted_payment(e.payload)->'source_report_rows', '[]'::jsonb)
        ) > 0
      )
    ORDER BY 1
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
  END LOOP;
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
  RETURN jsonb_build_object('keys_refreshed', v_n, 'revision', '20261211-dbl-0191');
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
  v_should_capture boolean;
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
  v_flag_reason text;
  v_do_captured boolean := false;
  v_do_corrected boolean := false;
  v_lines_posted jsonb := '[]'::jsonb;
  v_match_count integer;
  v_ledger_mismatch boolean;
  v_has_payment_advice boolean;
  v_align jsonb;
  v_align_reason text;
  v_ledger_aligned boolean := false;
  v_structural_excess boolean := false;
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

  PERFORM pg_advisory_xact_lock(883421, p_repair_card_id);
  PERFORM set_config('bodyshop.insurance_recon_sync_depth', '1', true);

  IF p_refresh_first THEN
    PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(p_repair_card_id, NULL);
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
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'flagged', 'reason', 'multiple_match_keys', 'repair_card_id', p_repair_card_id, 'match_key_count', v_match_count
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
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'flagged', 'reason', 'duplicate_financial_evidence',
      'repair_card_id', p_repair_card_id, 'match_key', v_match_key
    );
  END IF;

  SELECT t.target_do, t.do_source, t.should_capture
    INTO v_target_do, v_do_source, v_should_capture
    FROM public.bodyshop_recon_do_liability(v_match_key, p_repair_card_id) t;

  v_internal_do := public._insurance_recon_internal_do_amount(p_repair_card_id);

  IF coalesce(v_target_do, 0) <= 0.01 THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'skipped', 'reason', 'unresolved_do_liability',
      'repair_card_id', p_repair_card_id, 'match_key', v_match_key,
      'internal_do', v_internal_do
    );
  END IF;

  IF v_should_capture THEN
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_capture_do(p_repair_card_id, v_target_do);
    END IF;
    v_do_captured := true;
    IF coalesce(v_internal_do, 0) > 0.01 AND abs(coalesce(v_internal_do, 0) - v_target_do) > 0.5 THEN
      v_do_corrected := true;
    END IF;
    v_internal_do := v_target_do;
  END IF;

  v_has_payment_advice := public.bodyshop_recon_has_validated_payment_advice(v_match_key);

  SELECT cs.suggested_reference INTO v_ref
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_match_key;

  IF coalesce(nullif(btrim(v_ref), ''), '') = '' THEN
    v_ref := public.insurance_recon_resolve_advice_utr(v_match_key);
  END IF;

  v_main_tgt := public.bodyshop_recon_scoped_advice_target(v_match_key, 'MAIN');
  v_gst_tgt := public.bodyshop_recon_scoped_advice_target(v_match_key, 'GST');
  v_tds_tgt := public.bodyshop_recon_scoped_advice_target(v_match_key, 'TDS');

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

  v_ledger_mismatch := v_has_payment_advice AND (
    (v_main_tgt IS NOT NULL AND abs(coalesce(v_posted_main, 0) - v_main_tgt) > 0.01)
    OR (v_gst_tgt IS NOT NULL AND abs(coalesce(v_posted_gst, 0) - v_gst_tgt) > 0.01)
    OR (v_tds_tgt IS NOT NULL AND abs(coalesce(v_posted_tds, 0) - v_tds_tgt) > 0.01)
  );

  SELECT coalesce(max(e.email_date_ist), max(e.payment_date), CURRENT_DATE)
    INTO v_txn
    FROM public.insurance_recon_events e
   WHERE e.match_key = v_match_key
     AND e.effective_status = 'active'
     AND NOT e.excluded_from_post;

  IF v_ledger_mismatch THEN
    IF public._bodyshop_insurance_recon_mail_claim_conflicts_card(v_match_key, p_repair_card_id) THEN
      IF NOT p_dry_run THEN
        PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
      END IF;
      PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
      RETURN jsonb_build_object(
        'outcome', 'flagged', 'reason', 'mail_claim_mismatch',
        'repair_card_id', p_repair_card_id, 'match_key', v_match_key,
        'do_captured', v_do_captured, 'do_source', v_do_source
      );
    END IF;

    IF p_dry_run THEN
      IF (v_main_tgt IS NOT NULL AND coalesce(v_posted_main, 0) > v_main_tgt + 0.01)
         OR (v_gst_tgt IS NOT NULL AND coalesce(v_posted_gst, 0) > v_gst_tgt + 0.01)
         OR (v_tds_tgt IS NOT NULL AND coalesce(v_posted_tds, 0) > v_tds_tgt + 0.01) THEN
        v_outcome := 'flagged';
        v_flag_reason := 'structural_component_excess';
      ELSE
        v_outcome := 'eligible';
      END IF;
    ELSE
      v_align := public._bodyshop_insurance_recon_align_ledger_to_mail(
        p_repair_card_id, v_match_key, v_ref, v_txn
      );
      v_align_reason := coalesce(v_align ->> 'reason', 'ledger_align_failed');
      IF coalesce((v_align ->> 'aligned')::boolean, false) THEN
        v_ledger_aligned := true;
        v_lines_posted := v_lines_posted || jsonb_build_array(
          jsonb_build_object('kind', 'ledger_align', 'detail', v_align)
        );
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
      ELSIF v_align_reason = 'exception' THEN
        PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
        PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
        RETURN jsonb_build_object(
          'outcome', 'flagged', 'reason', v_align_reason,
          'repair_card_id', p_repair_card_id, 'match_key', v_match_key,
          'align', v_align,
          'targets', jsonb_build_object('main', v_main_tgt, 'gst', v_gst_tgt, 'tds', v_tds_tgt),
          'posted', jsonb_build_object('main', v_posted_main, 'gst', v_posted_gst, 'tds', v_posted_tds),
          'do_captured', v_do_captured, 'do_source', v_do_source
        );
      ELSE
        IF coalesce((v_align ->> 'changed')::boolean, false) THEN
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
          v_lines_posted := v_lines_posted || jsonb_build_array(
            jsonb_build_object('kind', 'ledger_align_partial', 'detail', v_align)
          );
        END IF;
      END IF;
    END IF;
  END IF;

  v_gap_main := CASE
    WHEN v_main_tgt IS NOT NULL THEN round(greatest(coalesce(v_main_tgt, 0) - coalesce(v_posted_main, 0), 0), 2)
    ELSE 0
  END;
  v_gap_gst := CASE
    WHEN v_gst_tgt IS NOT NULL THEN round(greatest(coalesce(v_gst_tgt, 0) - coalesce(v_posted_gst, 0), 0), 2)
    ELSE 0
  END;
  v_gap_tds := CASE
    WHEN v_tds_tgt IS NOT NULL THEN round(greatest(coalesce(v_tds_tgt, 0) - coalesce(v_posted_tds, 0), 0), 2)
    ELSE 0
  END;

  v_structural_excess := (v_main_tgt IS NOT NULL AND coalesce(v_posted_main, 0) > v_main_tgt + 0.01)
    OR (v_gst_tgt IS NOT NULL AND coalesce(v_posted_gst, 0) > v_gst_tgt + 0.01)
    OR (v_tds_tgt IS NOT NULL AND coalesce(v_posted_tds, 0) > v_tds_tgt + 0.01);

  IF v_structural_excess THEN
    v_gap_main := 0;
    v_gap_gst := 0;
    v_gap_tds := 0;
    IF v_outcome IS DISTINCT FROM 'flagged' THEN
      v_outcome := 'flagged';
      v_flag_reason := 'structural_component_excess';
    END IF;
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
    END IF;
  END IF;

  IF v_has_payment_advice AND NOT p_dry_run AND v_outcome IS DISTINCT FROM 'flagged'
     AND (v_gap_main + v_gap_gst + v_gap_tds) > 0.005 THEN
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

    v_gap_main := CASE
      WHEN v_main_tgt IS NOT NULL THEN round(greatest(v_main_tgt - coalesce(v_posted_main, 0), 0), 2)
      ELSE 0
    END;
    v_gap_gst := CASE
      WHEN v_gst_tgt IS NOT NULL THEN round(greatest(v_gst_tgt - coalesce(v_posted_gst, 0), 0), 2)
      ELSE 0
    END;
    v_gap_tds := CASE
      WHEN v_tds_tgt IS NOT NULL THEN round(greatest(v_tds_tgt - coalesce(v_posted_tds, 0), 0), 2)
      ELSE 0
    END;

    IF (v_main_tgt IS NOT NULL AND coalesce(v_posted_main, 0) > v_main_tgt + 0.01)
       OR (v_gst_tgt IS NOT NULL AND coalesce(v_posted_gst, 0) > v_gst_tgt + 0.01)
       OR (v_tds_tgt IS NOT NULL AND coalesce(v_posted_tds, 0) > v_tds_tgt + 0.01) THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
      v_outcome := 'flagged';
      v_flag_reason := 'structural_component_excess';
    ELSIF (v_main_tgt IS NOT NULL AND coalesce(v_posted_main, 0) < v_main_tgt - 0.01)
       OR (v_gst_tgt IS NOT NULL AND coalesce(v_posted_gst, 0) < v_gst_tgt - 0.01)
       OR (v_tds_tgt IS NOT NULL AND coalesce(v_posted_tds, 0) < v_tds_tgt - 0.01) THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
      v_outcome := 'flagged';
      v_flag_reason := 'align_incomplete_remaining';
    END IF;
  END IF;

  IF NOT p_dry_run AND (v_do_captured OR v_ledger_aligned OR jsonb_array_length(v_lines_posted) > 0) THEN
    PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(p_repair_card_id, NULL);
  END IF;

  IF v_outcome IS DISTINCT FROM 'flagged' THEN
    v_outcome := CASE
      WHEN v_do_captured OR v_ledger_aligned OR jsonb_array_length(v_lines_posted) > 0
        OR (v_has_payment_advice AND (v_gap_main + v_gap_gst + v_gap_tds) > 0.005) THEN
        CASE WHEN p_dry_run THEN 'eligible' ELSE 'processed' END
      WHEN v_do_source IN ('email_explicit_do', 'repair_card_retained', 'advisory_main_gst') THEN
        CASE WHEN p_dry_run THEN 'eligible' ELSE 'processed' END
      ELSE 'skipped'
    END;
  END IF;

  PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);

  IF NOT p_dry_run AND v_outcome IN ('processed', 'skipped') THEN
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(p_repair_card_id);
  END IF;

  RETURN jsonb_build_object(
    'outcome', v_outcome,
    'reason', v_flag_reason,
    'repair_card_id', p_repair_card_id,
    'match_key', v_match_key,
    'do_source', v_do_source,
    'target_do', v_target_do,
    'internal_do', v_internal_do,
    'do_captured', v_do_captured,
    'do_corrected', v_do_corrected,
    'has_payment_advice', v_has_payment_advice,
    'ledger_aligned', v_ledger_aligned,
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

COMMENT ON FUNCTION public.sync_bodyshop_insurance_recon_for_card(integer, boolean, boolean) IS
  'DBL-0191: gap-fill only when not structurally over-scoped; UTR from insurance_recon_resolve_advice_utr when status ref empty.';

COMMENT ON FUNCTION public.refresh_insurance_recon_workbook_mailbox_population() IS
  'DBL-0191: matcher refresh for Bajaj workbook/bank rows with skip_auto_sync during batch.';