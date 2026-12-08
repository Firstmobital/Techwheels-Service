-- DBL-0173 — Approved DO liability priority + payment advice unity (DO ≠ payment advice).
-- Extends DBL-0169/0172: auto-correct card DO from email; retain card DO when no email DO;
-- derive DO as MAIN+GST (no TDS); continuous sync on recon events.

CREATE OR REPLACE FUNCTION public._insurance_recon_effective_mail_do(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT round(coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr), 2)
    FROM public.insurance_recon_events e
   WHERE e.match_key = btrim(p_match_key)
     AND e.event_type = 'insurance_do'
     AND e.effective_status = 'active'
     AND coalesce(e.excluded_from_post, false) = false
     AND coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr, 0) > 0.01
   ORDER BY coalesce(e.email_date_ist, e.payment_date) DESC NULLS LAST, e.ingested_at DESC, e.id DESC
   LIMIT 1;
$$;

COMMENT ON FUNCTION public._insurance_recon_effective_mail_do(text) IS
  'Validated explicit DO liability from insurance_do mailbox events (incl. net_inr Delivery order rows). Not payment advice.';

CREATE OR REPLACE FUNCTION public.bodyshop_recon_has_validated_payment_advice(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT
    coalesce(public.sum_insurance_recon_effective_component(btrim(p_match_key), 'MAIN'), 0) > 0.01
    OR coalesce(public.sum_insurance_recon_effective_component(btrim(p_match_key), 'GST'), 0) > 0.01
    OR coalesce(public.sum_insurance_recon_effective_component(btrim(p_match_key), 'TDS'), 0) > 0.01;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recon_do_liability(
  p_match_key text,
  p_repair_card_id integer,
  OUT target_do numeric,
  OUT do_source text,
  OUT should_capture boolean
)
RETURNS record
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_mail numeric;
  v_card numeric;
  v_main numeric;
  v_gst numeric;
BEGIN
  target_do := NULL;
  do_source := NULL;
  should_capture := false;

  v_mail := public._insurance_recon_effective_mail_do(p_match_key);
  v_card := public._insurance_recon_internal_do_amount(p_repair_card_id);

  IF coalesce(v_mail, 0) > 0.01 THEN
    target_do := round(v_mail, 2);
    do_source := 'email_explicit_do';
    should_capture := coalesce(v_card, 0) <= 0.01 OR abs(coalesce(v_card, 0) - target_do) > 0.5;
    RETURN;
  END IF;

  IF coalesce(v_card, 0) > 0.01 THEN
    target_do := round(v_card, 2);
    do_source := 'repair_card_retained';
    should_capture := false;
    RETURN;
  END IF;

  IF public.bodyshop_recon_has_validated_payment_advice(p_match_key) THEN
    v_main := coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'), 0);
    v_gst := coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'GST'), 0);
    target_do := round(v_main + v_gst, 2);
    IF target_do > 0.01 THEN
      do_source := 'advisory_main_gst';
      should_capture := true;
    END IF;
    RETURN;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_recon_derived_do_allowed(p_match_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF coalesce(public._insurance_recon_effective_mail_do(p_match_key), 0) > 0.01 THEN
    RETURN false;
  END IF;
  RETURN public.bodyshop_recon_has_validated_payment_advice(p_match_key);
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
  v_main numeric;
  v_gst numeric;
BEGIN
  target_do := NULL;
  do_source := NULL;

  IF coalesce(public._insurance_recon_effective_mail_do(p_match_key), 0) > 0.01 THEN
    target_do := round(public._insurance_recon_effective_mail_do(p_match_key), 2);
    do_source := 'email_explicit_do';
    RETURN;
  END IF;

  IF public.bodyshop_recon_has_validated_payment_advice(p_match_key) THEN
    v_main := coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'), 0);
    v_gst := coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'GST'), 0);
    target_do := round(v_main + v_gst, 2);
    IF target_do > 0.01 THEN
      do_source := 'advisory_main_gst';
    ELSE
      target_do := NULL;
      do_source := NULL;
    END IF;
  END IF;
END;
$$;

-- Payment advice only (insurance_do excluded by sum_insurance_recon_effective_component); fallback to claim_status.
CREATE OR REPLACE FUNCTION public.bodyshop_recon_advised_components(p_match_key text)
RETURNS TABLE(main_inr numeric, gst_inr numeric, tds_inr numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_main numeric;
  v_gst numeric;
  v_tds numeric;
  v_s record;
  v_if jsonb;
BEGIN
  IF NOT public.bodyshop_recon_has_validated_payment_advice(p_match_key) THEN
    main_inr := NULL;
    gst_inr := NULL;
    tds_inr := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_main := nullif(round(coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'), 0), 2), 0);
  v_gst := nullif(round(coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'GST'), 0), 2), 0);
  v_tds := nullif(round(coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'TDS'), 0), 2), 0);

  IF v_main IS NOT NULL OR v_gst IS NOT NULL OR v_tds IS NOT NULL THEN
    main_inr := v_main;
    gst_inr := v_gst;
    tds_inr := v_tds;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT cs.integrity_flags, cs.suggested_main, cs.suggested_gst, cs.suggested_tds,
         cs.effective_main, cs.effective_gst, cs.effective_tds
    INTO v_s
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = btrim(p_match_key);

  IF NOT FOUND THEN
    main_inr := NULL;
    gst_inr := NULL;
    tds_inr := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_if := coalesce(v_s.integrity_flags, '{}'::jsonb);
  IF coalesce(v_if ->> 'financial_duplicate_dedup', 'false') = 'true'
     OR coalesce(v_if ->> 'p2_classification_active', 'false') = 'true' THEN
    main_inr := v_s.effective_main;
    gst_inr := v_s.effective_gst;
    tds_inr := v_s.effective_tds;
  ELSE
    main_inr := coalesce(v_s.suggested_main, v_s.effective_main);
    gst_inr := coalesce(v_s.suggested_gst, v_s.effective_gst);
    tds_inr := coalesce(v_s.suggested_tds, v_s.effective_tds);
  END IF;
  RETURN NEXT;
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
  v_do_captured boolean := false;
  v_do_corrected boolean := false;
  v_lines_posted jsonb := '[]'::jsonb;
  v_match_count integer;
  v_ledger_mismatch boolean;
  v_has_payment_advice boolean;
  v_align jsonb;
  v_ledger_aligned boolean := false;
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

  v_ledger_mismatch := v_has_payment_advice AND (
    abs(coalesce(v_posted_main, 0) - coalesce(v_main_tgt, 0)) > 0.01
    OR abs(coalesce(v_posted_gst, 0) - coalesce(v_gst_tgt, 0)) > 0.01
    OR abs(coalesce(v_posted_tds, 0) - coalesce(v_tds_tgt, 0)) > 0.01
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
      v_outcome := 'eligible';
    ELSE
      v_align := public._bodyshop_insurance_recon_align_ledger_to_mail(
        p_repair_card_id, v_match_key, v_ref, v_txn
      );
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
      ELSE
        IF NOT p_dry_run THEN
          PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
        END IF;
        PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
        RETURN jsonb_build_object(
          'outcome', 'flagged', 'reason', coalesce(v_align ->> 'reason', 'ledger_align_failed'),
          'repair_card_id', p_repair_card_id, 'match_key', v_match_key,
          'align', v_align,
          'targets', jsonb_build_object('main', v_main_tgt, 'gst', v_gst_tgt, 'tds', v_tds_tgt),
          'posted', jsonb_build_object('main', v_posted_main, 'gst', v_posted_gst, 'tds', v_posted_tds),
          'do_captured', v_do_captured, 'do_source', v_do_source
        );
      END IF;
    END IF;
  END IF;

  v_gap_main := round(greatest(coalesce(v_main_tgt, 0) - coalesce(v_posted_main, 0), 0), 2);
  v_gap_gst := round(greatest(coalesce(v_gst_tgt, 0) - coalesce(v_posted_gst, 0), 0), 2);
  v_gap_tds := round(greatest(coalesce(v_tds_tgt, 0) - coalesce(v_posted_tds, 0), 0), 2);

  IF v_has_payment_advice AND NOT v_ledger_aligned AND NOT p_dry_run THEN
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
  END IF;

  IF NOT p_dry_run AND (v_do_captured OR v_ledger_aligned OR jsonb_array_length(v_lines_posted) > 0) THEN
    PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(p_repair_card_id, NULL);
  END IF;

  v_outcome := CASE
    WHEN v_do_captured OR v_ledger_aligned OR jsonb_array_length(v_lines_posted) > 0
      OR (v_has_payment_advice AND (v_gap_main + v_gap_gst + v_gap_tds) > 0.005) THEN
      CASE WHEN p_dry_run THEN 'eligible' ELSE 'processed' END
    WHEN v_do_source IN ('email_explicit_do', 'repair_card_retained', 'advisory_main_gst') THEN
      CASE WHEN p_dry_run THEN 'eligible' ELSE 'processed' END
    ELSE 'skipped'
  END;

  PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);

  IF NOT p_dry_run AND v_outcome IN ('processed', 'skipped') THEN
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(p_repair_card_id);
  END IF;

  RETURN jsonb_build_object(
    'outcome', v_outcome,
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
  'DBL-0173 DO priority + payment-advice ledger align (0172). DO alone is not payment advice.';

CREATE OR REPLACE FUNCTION public.trg_insurance_recon_event_schedule_card_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_key text;
BEGIN
  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '') = '1' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.match_key IS NOT DISTINCT FROM OLD.match_key
     AND NEW.effective_status IS NOT DISTINCT FROM OLD.effective_status
     AND coalesce(NEW.excluded_from_post, false) IS NOT DISTINCT FROM coalesce(OLD.excluded_from_post, false)
     AND NEW.event_type IS NOT DISTINCT FROM OLD.event_type
     AND coalesce(NEW.net_inr, 0) IS NOT DISTINCT FROM coalesce(OLD.net_inr, 0)
     AND coalesce(NEW.do_amount_inr, 0) IS NOT DISTINCT FROM coalesce(OLD.do_amount_inr, 0) THEN
    RETURN NEW;
  END IF;

  v_key := nullif(btrim(NEW.match_key), '');
  IF v_key IS NULL OR NEW.effective_status IS DISTINCT FROM 'active' THEN
    RETURN NEW;
  END IF;

  SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = v_key
     AND cs.repair_card_id IS NOT NULL
   ORDER BY cs.updated_at DESC
   LIMIT 1;

  IF v_card IS NOT NULL THEN
    PERFORM public.bodyshop_insurance_recon_schedule_card_recon(v_card, NULL, true);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_insurance_recon_event_schedule_sync ON public.insurance_recon_events;
CREATE TRIGGER trg_insurance_recon_event_schedule_sync
  AFTER INSERT OR UPDATE OF match_key, effective_status, excluded_from_post, event_type, net_inr, do_amount_inr, gst_inr, tds_inr
  ON public.insurance_recon_events
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_insurance_recon_event_schedule_card_sync();