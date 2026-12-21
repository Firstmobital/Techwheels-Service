-- DBL-0245: Authoritative insurer mail DO reconciliation (BODYSHOP-INS-RECON-001).
-- Business: validated email DO is financial truth; card DO reconciles to mail (up/down/rounding).
-- DO_AMOUNT_MISMATCH remains in exception_codes as a reconciliation trigger, not a sync rejection.

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_revision() RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path TO 'public'
AS $$
  SELECT '20261221-dbl-0245';
$$;

COMMENT ON FUNCTION public.insurance_recon_auto_apply_revision() IS
  'Bodyshop insurance recon auto-apply engine revision marker (sync, batches, ops).';

CREATE OR REPLACE FUNCTION public.bodyshop_recon_auto_sync_identity_eligible(
  p_repair_card_id integer,
  p_match_key text,
  p_confidence smallint,
  p_exception_codes text[]
) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  SELECT p_repair_card_id IS NOT NULL
    AND coalesce(p_confidence, 0) >= 70
    AND public.insurance_recon_repair_card_claim_compatible(
      p_repair_card_id, split_part(btrim(p_match_key), '|', 2)
    )
    AND NOT ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(p_exception_codes, '{}'::text[])));
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recon_mail_do_card_aligned(
  p_repair_card_id integer,
  p_match_key text
) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  SELECT
    coalesce(public._insurance_recon_effective_mail_do(p_match_key), 0) <= 0.01
    OR abs(
      coalesce(public._insurance_recon_internal_do_amount(p_repair_card_id), 0)
      - coalesce(public._insurance_recon_effective_mail_do(p_match_key), 0)
    ) <= 0.50;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recon_ops_identity_blocked(
  p_repair_card_id integer,
  p_match_key text,
  p_confidence smallint,
  p_exception_codes text[]
) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_repair_card_id IS NULL THEN false
    WHEN 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(p_exception_codes, '{}'::text[])) THEN false
    WHEN NOT public.insurance_recon_repair_card_claim_compatible(
      p_repair_card_id, split_part(btrim(p_match_key), '|', 2)
    )
    AND (
      coalesce(public._insurance_recon_effective_mail_do(p_match_key), 0) > 0.01
      OR public.bodyshop_recon_has_validated_payment_advice(p_match_key)
    ) THEN true
    WHEN coalesce(p_confidence, 0) < 70
    AND (
      coalesce(public._insurance_recon_effective_mail_do(p_match_key), 0) > 0.01
      OR public.bodyshop_recon_has_validated_payment_advice(p_match_key)
    ) THEN true
    ELSE false
  END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recon_ops_do_awaiting_reconcile(
  p_repair_card_id integer,
  p_match_key text,
  p_confidence smallint,
  p_exception_codes text[]
) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  SELECT public.bodyshop_recon_auto_sync_identity_eligible(
           p_repair_card_id, p_match_key, p_confidence, p_exception_codes
         )
    AND coalesce(public._insurance_recon_effective_mail_do(p_match_key), 0) > 0.01
    AND NOT public.bodyshop_recon_mail_do_card_aligned(p_repair_card_id, p_match_key);
$$;

-- sync: allow DO-only path when DO_AMOUNT_MISMATCH is present
CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_for_card(p_repair_card_id integer, p_dry_run boolean DEFAULT false, p_refresh_first boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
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
  v_financial_idents integer;
  v_ledger_mismatch boolean;
  v_has_payment_advice boolean;
  v_align jsonb;
  v_align_reason text;
  v_ledger_aligned boolean := false;
  v_structural_excess boolean := false;
  v_mail_do numeric;
  v_claim text;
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

  SELECT public.insurance_recon_distinct_claim_identities_for_card(p_repair_card_id)
    INTO v_match_count;
  SELECT public.insurance_recon_distinct_financial_claim_identities_for_card(p_repair_card_id)
    INTO v_financial_idents;

  IF coalesce(v_match_count, 0) = 0 THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'no_recon_match', 'repair_card_id', p_repair_card_id);
  END IF;

  IF coalesce(v_financial_idents, 0) > 1 THEN
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
    END IF;
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object(
      'outcome', 'flagged', 'reason', 'multiple_financial_match_keys',
      'repair_card_id', p_repair_card_id,
      'financial_match_key_count', v_financial_idents,
      'total_match_key_count', v_match_count
    );
  END IF;

  SELECT pick.match_key, pick.match_confidence, pick.exception_codes
    INTO v_match_key, v_confidence, v_exceptions
    FROM public.bodyshop_recon_pick_sync_claim_row_for_card(p_repair_card_id) AS pick;

  IF v_match_key IS NULL THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'no_pick_sync_key', 'repair_card_id', p_repair_card_id);
  END IF;

  v_claim := split_part(v_match_key, '|', 2);
  v_mail_do := coalesce(public._insurance_recon_effective_mail_do(v_match_key), 0);

  IF v_confidence < 90
     AND NOT (
       v_confidence >= 70
       AND public.bodyshop_recon_has_validated_payment_advice(v_match_key)
       AND public.insurance_recon_repair_card_claim_compatible(p_repair_card_id, v_claim)
     )
     AND NOT (
       v_confidence >= 70
       AND v_mail_do > 0.01
       AND public.insurance_recon_repair_card_claim_compatible(p_repair_card_id, v_claim)
       AND NOT ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(v_exceptions, '{}')))
     ) THEN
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

  IF v_has_payment_advice
     AND (coalesce(v_gap_main, 0) + coalesce(v_gap_gst, 0) + coalesce(v_gap_tds, 0)) <= 0.005
     AND NOT coalesce(v_ledger_mismatch, false) THEN
    v_ledger_aligned := true;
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
    'dry_run', p_dry_run,
    'revision', public.insurance_recon_auto_apply_revision()
  );
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RAISE;
END;
$function$;

-- matcher: DO_AMOUNT_MISMATCH is exception-only when card is linked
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
    -- DBL-0245: mail/card DO delta is reconciliation trigger (exception_codes), not action rejection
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

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_do_capture_missing_batch(p_limit integer DEFAULT 12, p_after_repair_card_id integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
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
    WHERE cs.action_code = 'DO_CAPTURE_MISSING'
      AND cs.repair_card_id IS NOT NULL
      AND coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01
      AND NOT ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')))
      AND (p_after_repair_card_id IS NULL OR cs.repair_card_id > p_after_repair_card_id)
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
          'repair_card_id', v_card, 'match_key', v_key,
          'outcome', v_sync->>'outcome', 'reason', v_sync->>'reason'
        ));
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        IF jsonb_array_length(v_samples) < 12 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card, 'match_key', v_key,
            'outcome', 'error', 'reason', left(SQLERRM, 200)
          ));
        END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'attempted', v_n, 'processed_ok', v_ok, 'samples', v_samples
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_do_reconcile_batch(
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
      AND 'DO_AMOUNT_MISMATCH' = ANY (coalesce(cs.exception_codes, '{}'::text[]))
      AND public.bodyshop_recon_ops_do_awaiting_reconcile(
        cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
      )
      AND NOT ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'::text[])))
      AND (p_after_repair_card_id IS NULL OR cs.repair_card_id > p_after_repair_card_id)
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
          'repair_card_id', v_card, 'match_key', v_key,
          'outcome', v_sync->>'outcome', 'reason', v_sync->>'reason',
          'do_captured', v_sync->'do_captured', 'do_corrected', v_sync->'do_corrected'
        ));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF jsonb_array_length(v_samples) < 12 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card, 'match_key', v_key,
          'outcome', 'error', 'reason', left(SQLERRM, 200)
        ));
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'attempted', v_n, 'processed_ok', v_ok, 'samples', v_samples
  );
END;
$$;


CREATE OR REPLACE FUNCTION public.insurance_recon_drain_deferred_card_sync(p_limit integer DEFAULT 10, p_max_ms integer DEFAULT 150000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_card integer;
  v_sync jsonb;
  v_processed integer := 0;
  v_ok integer := 0;
  v_err integer := 0;
  v_pending bigint;
  v_got_lock boolean := false;
  v_samples jsonb := '[]'::jsonb;
  v_lock_key constant integer := 883422;
  v_lock_id constant integer := 7;
  v_post_missing jsonb;
  v_do_capture jsonb;
  v_do_reconcile jsonb;
BEGIN
  SELECT count(*) INTO v_pending
  FROM public.insurance_recon_deferred_card_sync_queue q
  WHERE q.completed_at IS NULL;

  IF coalesce(v_pending, 0) = 0 THEN
    v_post_missing := public.insurance_recon_auto_apply_post_missing_batch(6, NULL);
    v_do_capture := public.insurance_recon_auto_apply_do_capture_missing_batch(6, NULL);
    v_do_reconcile := public.insurance_recon_auto_apply_do_reconcile_batch(6, NULL);
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_auto_apply_revision(),
      'outcome', 'empty',
      'pending', 0,
      'processed', 0,
      'synced_ok', 0,
      'errors', 0,
      'remaining', 0,
      'post_missing_pass', v_post_missing,
      'do_capture_pass', v_do_capture,
      'do_reconcile_pass', v_do_reconcile
    );
  END IF;

  v_got_lock := pg_try_advisory_lock(v_lock_key, v_lock_id);
  IF NOT coalesce(v_got_lock, false) THEN
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_auto_apply_revision(),
      'outcome', 'overlap_skip',
      'pending', v_pending,
      'processed', 0,
      'synced_ok', 0,
      'errors', 0,
      'remaining', v_pending,
      'note', 'another drain invocation is running'
    );
  END IF;

  BEGIN
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
    PERFORM set_config('statement_timeout', '110s', true);

    FOR v_card IN
      SELECT q.repair_card_id
      FROM public.insurance_recon_deferred_card_sync_queue q
      WHERE q.completed_at IS NULL
      ORDER BY
        CASE WHEN q.reason = 'mailbox_ingest_live' THEN 0 ELSE 1 END,
        q.requested_at DESC
      LIMIT greatest(p_limit, 1)
    LOOP
      EXIT WHEN p_max_ms IS NOT NULL
        AND extract(epoch FROM (clock_timestamp() - v_started)) * 1000 >= p_max_ms;

      v_processed := v_processed + 1;
      BEGIN
        v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
        PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(v_card);
        DELETE FROM public.insurance_recon_deferred_card_sync_queue
        WHERE repair_card_id = v_card;

        v_ok := v_ok + 1;
        IF jsonb_array_length(v_samples) < 8 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card,
            'outcome', coalesce(v_sync->>'outcome', 'unknown')
          ));
        END IF;
      EXCEPTION
        WHEN OTHERS THEN
          v_err := v_err + 1;
          UPDATE public.insurance_recon_deferred_card_sync_queue
          SET attempt_count = attempt_count + 1,
              last_error = left(coalesce(SQLSTATE, '') || ' ' || coalesce(SQLERRM, 'unknown'), 500),
              requested_at = now()
          WHERE repair_card_id = v_card;
      END;
    END LOOP;

    IF v_processed < greatest(p_limit, 1) THEN
      v_post_missing := public.insurance_recon_auto_apply_post_missing_batch(
        greatest(greatest(p_limit, 1) - v_processed, 1) / 2 + 1, NULL
      );
      v_do_capture := public.insurance_recon_auto_apply_do_capture_missing_batch(
        greatest(greatest(p_limit, 1) - v_processed, 1) / 2 + 1, NULL
      );
      v_do_reconcile := public.insurance_recon_auto_apply_do_reconcile_batch(
        greatest(greatest(p_limit, 1) - v_processed, 1) / 2 + 1, NULL
      );
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      IF v_got_lock THEN
        PERFORM pg_advisory_unlock(v_lock_key, v_lock_id);
        v_got_lock := false;
      END IF;
      RAISE;
  END;

  IF v_got_lock THEN
    PERFORM pg_advisory_unlock(v_lock_key, v_lock_id);
  END IF;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'outcome', 'drained',
    'pending_at_start', v_pending,
    'processed', v_processed,
    'synced_ok', v_ok,
    'errors', v_err,
    'remaining', (
      SELECT count(*) FROM public.insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL
    ),
    'samples', v_samples,
    'post_missing_pass', coalesce(v_post_missing, '{}'::jsonb),
    'do_capture_pass', coalesce(v_do_capture, '{}'::jsonb),
    'do_reconcile_pass', coalesce(v_do_reconcile, '{}'::jsonb)
  );
END;
$function$;

-- Operations lane KPIs aligned with engine gates
CREATE OR REPLACE FUNCTION public._bodyshop_applied_auto_ops_lane(p_lane text, p_from timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_ingest_cards integer[];
BEGIN
  SELECT coalesce(array_agg(DISTINCT cs.repair_card_id), '{}')
    INTO v_ingest_cards
    FROM public.insurance_recon_events e
    JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND cs.repair_card_id IS NOT NULL;

  IF p_lane = 'do' THEN
    RETURN jsonb_build_object(
      'evidence_received', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id)
            AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
            AND (coalesce(e.do_amount_inr, 0) > 0 OR e.evidence_type ILIKE '%liability%' OR e.evidence_type ILIKE '%do%')),
        (SELECT coalesce(sum(coalesce(e.do_amount_inr, 0)), 0) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id) AND coalesce(e.do_amount_inr, 0) > 0)
      ),
      'newly_applied', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at >= p_from
            AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'),
        (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at >= p_from
            AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated')
      ),
      'previously_applied', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at < p_from
            AND a.last_activity_at >= p_from),
        (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at < p_from AND a.last_activity_at >= p_from)
      ),
      'revised', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
            AND a.first_applied_at < p_from AND a.previous_amount_inr IS NOT NULL),
        (SELECT coalesce(sum(abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, 0))), 0)
         FROM public.bodyshop_auto_apply_event a
         WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
           AND a.previous_amount_inr IS NOT NULL)
      ),
      'historical_backlog', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
            AND NOT (a.repair_card_id = ANY (v_ingest_cards))),
        (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
            AND NOT (a.repair_card_id = ANY (v_ingest_cards)))
      ),
      'duplicate', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_claim_status cs
          WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
            AND cs.match_key IN (
              SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
              WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)),
        0
      ),
      'unmatched', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id)
            AND nullif(btrim(e.match_key), '') IS NULL
            AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')),
        0
      ),
      'blocked', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_claim_status cs
          WHERE cs.match_key IN (
              SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
              WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
            AND public.bodyshop_recon_ops_identity_blocked(
              cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
            )),
        (SELECT coalesce(sum(public._insurance_recon_effective_mail_do(cs.match_key)), 0)
         FROM public.insurance_recon_claim_status cs
         WHERE cs.match_key IN (
           SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
           WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
           AND public.bodyshop_recon_ops_identity_blocked(
             cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
           ))
      ),
      'eligible_unapplied', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_claim_status cs
          WHERE cs.match_key IN (
              SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
              WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
            AND (
              public.bodyshop_recon_ops_do_awaiting_reconcile(
                cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
              )
              OR (
                cs.repair_card_id IS NOT NULL
                AND cs.action_code = 'POST_MISSING'
                AND public.bodyshop_recon_auto_sync_identity_eligible(
                  cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
                )
                AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
              )
            )),
        (SELECT coalesce(sum(greatest(
          coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
          coalesce(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0))), 0)
         FROM public.insurance_recon_claim_status cs
         WHERE cs.match_key IN (
           SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
           WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
           AND (
             public.bodyshop_recon_ops_do_awaiting_reconcile(
               cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
             )
             OR (
               cs.repair_card_id IS NOT NULL AND cs.action_code = 'POST_MISSING'
               AND public.bodyshop_recon_auto_sync_identity_eligible(
                 cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
               )
               AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
             )
           ))
      ),
      'financial_update', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(DISTINCT s.repair_card_id) FROM public.bodyshop_settlements s
          WHERE s.updated_at >= p_from AND s.updated_by = 'insurance-recon-auto@system' AND coalesce(s.do_amount, 0) > 0),
        (SELECT coalesce(sum(s.do_amount), 0) FROM public.bodyshop_settlements s
          WHERE s.updated_at >= p_from AND s.updated_by = 'insurance-recon-auto@system' AND coalesce(s.do_amount, 0) > 0)
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'evidence_received', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
          AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
          AND (e.evidence_type ILIKE '%payment%' OR e.evidence_type ILIKE '%advice%' OR e.evidence_type ILIKE '%settlement%')),
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(e.match_key, 'MAIN')), 0)
       FROM (SELECT DISTINCT match_key FROM public.insurance_recon_events e
         WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
           AND public.insurance_recon_event_is_operational(e.source_event_id)
           AND nullif(btrim(e.match_key), '') IS NOT NULL) e)
    ),
    'newly_applied', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at >= p_from
          AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'),
      (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at >= p_from
          AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated')
    ),
    'previously_applied', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at < p_from AND a.last_activity_at >= p_from),
      (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at < p_from AND a.last_activity_at >= p_from)
    ),
    'revised', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from
          AND a.first_applied_at < p_from),
      (SELECT coalesce(sum(abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, coalesce(a.amount_inr, 0)))), 0)
       FROM public.bodyshop_auto_apply_event a
       WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from AND a.first_applied_at < p_from)
    ),
    'historical_backlog', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from
          AND NOT (a.repair_card_id = ANY (v_ingest_cards))),
      (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from
          AND NOT (a.repair_card_id = ANY (v_ingest_cards)))
    ),
    'duplicate', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
          AND cs.match_key IN (
            SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
            WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)),
      0
    ),
    'unmatched', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
          AND nullif(btrim(e.match_key), '') IS NULL
          AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')),
      0
    ),
    'blocked', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE cs.match_key IN (
            SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
            WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
          AND ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
            OR (cs.repair_card_id IS NOT NULL AND cs.match_confidence < 80
              AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)))),
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0)
       FROM public.insurance_recon_claim_status cs
       WHERE cs.match_key IN (
         SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
         WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
         AND 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')))
    ),
    'eligible_unapplied', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE cs.action_code = 'NO_CARD'
          AND cs.match_key IN (
            SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
            WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
          AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01),
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0)
       FROM public.insurance_recon_claim_status cs
       WHERE cs.action_code = 'NO_CARD'
         AND cs.match_key IN (
           SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
           WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL))
    ),
    'financial_update', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(DISTINCT l.repair_card_id) FROM public.bodyshop_settlement_lines l
        WHERE l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
          AND l.line_type = 'do_component' AND l.created_at >= p_from),
      (SELECT coalesce(sum(l.amount), 0) FROM public.bodyshop_settlement_lines l
        WHERE l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
          AND l.line_type = 'do_component' AND l.created_at >= p_from)
    )
  );
END;
$$;


CREATE OR REPLACE FUNCTION public._bodyshop_applied_auto_ops_details(
  p_from timestamptz,
  p_limit integer DEFAULT 800
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH ingest_keys AS (
    SELECT DISTINCT nullif(btrim(e.match_key), '') AS match_key
    FROM public.insurance_recon_events e
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND nullif(btrim(e.match_key), '') IS NOT NULL
  ),
  ingest_cards AS (
    SELECT coalesce(array_agg(DISTINCT cs.repair_card_id), '{}'::bigint[]) AS ids
    FROM public.insurance_recon_events e
    JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND cs.repair_card_id IS NOT NULL
  ),
  rows AS (
    SELECT 'evidence_received'::text AS bucket,
      'do'::text AS lane,
      e.match_key,
      cs.repair_card_id,
      coalesce(
        nullif(split_part(e.match_key, '|', 2), ''),
        nullif(btrim(e.claim_norm), ''),
        nullif(btrim(e.claim_raw), '')
      ) AS claim_norm,
      coalesce(nullif(split_part(e.match_key, '|', 1), ''), nullif(btrim(e.insurer), '')) AS insurer,
      coalesce(e.do_amount_inr, 0) AS amount_inr,
      coalesce(e.event_type, '') || coalesce('/' || nullif(e.evidence_type, ''), '') AS status,
      cs.match_confidence AS confidence,
      rc.job_card_no,
      coalesce(nullif(btrim(rc.reg_number), ''), nullif(btrim(e.vehicle), '')) AS reg_number,
      e.source_event_id,
      left(nullif(btrim(e.email_subject), ''), 160) AS email_subject,
      e.gmail_references
    FROM public.insurance_recon_events e
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
      AND (
        coalesce(e.do_amount_inr, 0) > 0
        OR e.evidence_type ILIKE '%liability%'
        OR e.evidence_type ILIKE '%do%'
      )

    UNION ALL

    SELECT 'evidence_received',
      'advice',
      e.match_key,
      cs.repair_card_id,
      coalesce(
        nullif(split_part(e.match_key, '|', 2), ''),
        nullif(btrim(e.claim_norm), ''),
        nullif(btrim(e.claim_raw), '')
      ),
      coalesce(nullif(split_part(e.match_key, '|', 1), ''), nullif(btrim(e.insurer), '')),
      coalesce(
        public.sum_insurance_recon_effective_component(e.match_key, 'MAIN'),
        e.net_advised_inr,
        e.net_inr,
        e.gross_inr,
        0
      ),
      coalesce(e.event_type, '') || coalesce('/' || nullif(e.evidence_type, ''), ''),
      cs.match_confidence,
      rc.job_card_no,
      coalesce(nullif(btrim(rc.reg_number), ''), nullif(btrim(e.vehicle), '')),
      e.source_event_id,
      left(nullif(btrim(e.email_subject), ''), 160),
      e.gmail_references
    FROM public.insurance_recon_events e
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
      AND (
        e.evidence_type ILIKE '%payment%'
        OR e.evidence_type ILIKE '%advice%'
        OR e.evidence_type ILIKE '%settlement%'
      )

    UNION ALL

    SELECT 'newly_applied',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      a.amount_inr,
      coalesce(a.detail, a.first_applied_provenance),
      null::smallint,
      rc.job_card_no,
      rc.reg_number,
      null::text,
      null::text,
      null::text
    FROM public.bodyshop_auto_apply_event a
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.first_applied_at >= p_from
      AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'

    UNION ALL

    SELECT 'previously_applied',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      a.amount_inr,
      a.detail,
      null::smallint,
      rc.job_card_no,
      rc.reg_number,
      null::text,
      null::text,
      null::text
    FROM public.bodyshop_auto_apply_event a
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.first_applied_at < p_from
      AND a.last_activity_at >= p_from

    UNION ALL

    SELECT 'revised',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, coalesce(a.amount_inr, 0))),
      coalesce(a.detail, 'amount_revised'),
      null::smallint,
      rc.job_card_no,
      rc.reg_number,
      null::text,
      null::text,
      null::text
    FROM public.bodyshop_auto_apply_event a
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.last_activity_at >= p_from
      AND a.first_applied_at < p_from
      AND (
        a.previous_amount_inr IS NOT NULL
        OR a.apply_category = 'advice'
      )

    UNION ALL

    SELECT 'historical_backlog',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      a.amount_inr,
      a.detail,
      null::smallint,
      rc.job_card_no,
      rc.reg_number,
      null::text,
      null::text,
      null::text
    FROM public.bodyshop_auto_apply_event a
    CROSS JOIN ingest_cards ic
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.last_activity_at >= p_from
      AND NOT (a.repair_card_id = ANY (ic.ids))

    UNION ALL

    SELECT 'duplicate',
      CASE
        WHEN coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0 THEN 'do'
        ELSE 'advice'
      END,
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      0,
      'DUPLICATE_FINANCIAL_EVIDENCE',
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key
        AND e2.ingested_at >= p_from
        AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC
      LIMIT 1
    ) ev ON true
    WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))

    UNION ALL

    SELECT 'unmatched',
      CASE
        WHEN lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
          AND (
            coalesce(e.do_amount_inr, 0) > 0
            OR e.evidence_type ILIKE '%liability%'
            OR e.evidence_type ILIKE '%do%'
          ) THEN 'do'
        ELSE 'advice'
      END,
      CASE
        WHEN nullif(btrim(e.insurer), '') IS NOT NULL
          AND nullif(btrim(coalesce(e.claim_norm, e.claim_raw)), '') IS NOT NULL
          THEN btrim(e.insurer) || '|' || btrim(coalesce(e.claim_norm, e.claim_raw))
        WHEN nullif(btrim(e.insurer), '') IS NOT NULL THEN btrim(e.insurer)
        WHEN nullif(btrim(coalesce(e.claim_norm, e.claim_raw)), '') IS NOT NULL
          THEN btrim(coalesce(e.claim_norm, e.claim_raw))
        ELSE null::text
      END,
      null::bigint,
      coalesce(nullif(btrim(e.claim_norm), ''), nullif(btrim(e.claim_raw), '')),
      nullif(btrim(e.insurer), ''),
      CASE
        WHEN lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
          AND (
            coalesce(e.do_amount_inr, 0) > 0
            OR e.evidence_type ILIKE '%liability%'
            OR e.evidence_type ILIKE '%do%'
          ) THEN coalesce(e.do_amount_inr, e.liability_amount_inr, 0)
        ELSE coalesce(e.net_advised_inr, e.net_inr, e.gross_inr, e.gross_advised_inr, 0)
      END,
      coalesce(e.event_type, '') || '/' || coalesce(nullif(btrim(e.evidence_type), ''), 'unspecified') || '/null_match_key',
      null::smallint,
      null::text,
      nullif(btrim(e.vehicle), ''),
      e.source_event_id,
      left(nullif(btrim(e.email_subject), ''), 160),
      e.gmail_references
    FROM public.insurance_recon_events e
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND nullif(btrim(e.match_key), '') IS NULL
      AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence', 'payment_advisory')

    UNION ALL

    SELECT 'blocked',
      'do',
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
      cs.action_code,
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key AND e2.ingested_at >= p_from AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC LIMIT 1
    ) ev ON true
    WHERE public.bodyshop_recon_ops_identity_blocked(
         cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
       )

    UNION ALL

    SELECT 'blocked',
      'advice',
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      coalesce(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0),
      CASE
        WHEN 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')) THEN 'DUPLICATE_FINANCIAL_EVIDENCE'
        ELSE 'low_confidence_advice'
      END,
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key AND e2.ingested_at >= p_from AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC LIMIT 1
    ) ev ON true
    WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
       OR (
         cs.repair_card_id IS NOT NULL
         AND cs.match_confidence < 80
         AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
       )

    UNION ALL

    SELECT 'eligible_unapplied',
      CASE
        WHEN coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01 THEN 'do'
        ELSE 'advice'
      END,
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      greatest(
        coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
        coalesce(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0)
      ),
      cs.action_code,
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key AND e2.ingested_at >= p_from AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC LIMIT 1
    ) ev ON true
    WHERE (
        public.bodyshop_recon_ops_do_awaiting_reconcile(
          cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
        )
        OR (
          cs.repair_card_id IS NOT NULL
          AND cs.action_code IN ('DO_CAPTURE_MISSING', 'POST_MISSING')
          AND public.bodyshop_recon_auto_sync_identity_eligible(
            cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
          )
          AND (
            coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01
            OR public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
          )
        )
        OR (
          cs.action_code = 'NO_CARD'
          AND (
            coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01
            OR public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
          )
        )
      )

    
    UNION ALL

    SELECT 'already_aligned',
      'do',
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
      'mail_do_aligned',
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key AND e2.ingested_at >= p_from AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC LIMIT 1
    ) ev ON true
    WHERE public.bodyshop_recon_auto_sync_identity_eligible(
            cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
          )
      AND coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01
      AND public.bodyshop_recon_mail_do_card_aligned(cs.repair_card_id, cs.match_key)

    UNION ALL

    SELECT 'financial_update',
      'do',
      null::text,
      s.repair_card_id,
      null,
      null,
      coalesce(s.do_amount, 0),
      'settlement_do',
      null::smallint,
      rc.job_card_no,
      rc.reg_number,
      null::text,
      null::text,
      null::text
    FROM public.bodyshop_settlements s
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = s.repair_card_id
    WHERE s.updated_at >= p_from
      AND s.updated_by = 'insurance-recon-auto@system'
      AND coalesce(s.do_amount, 0) > 0

    UNION ALL

    SELECT 'financial_update',
      'advice',
      cs.match_key,
      l.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      l.amount,
      'ledger_main',
      null::smallint,
      rc.job_card_no,
      rc.reg_number,
      null::text,
      null::text,
      null::text
    FROM public.bodyshop_settlement_lines l
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = l.repair_card_id
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = l.repair_card_id
    WHERE l.party = 'insurance'
      AND l.component = 'MAIN'
      AND NOT l.is_reversed
      AND l.line_type = 'do_component'
      AND l.created_at >= p_from
  )
  SELECT coalesce(
    jsonb_agg(to_jsonb(t) ORDER BY t.bucket, t.lane, t.match_key, t.source_event_id, t.repair_card_id),
    '[]'::jsonb
  )
  FROM (SELECT * FROM rows LIMIT greatest(p_limit, 1)) t;
$$;