-- DBL-0221: Applied Auto operations timestamps, independent DO-only sync path,
-- DO_CAPTURE_MISSING batch drain, operations summary RPC (5h/24h/48h).

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261214-dbl-0221';
$$;

ALTER TABLE public.bodyshop_auto_apply_event
  ADD COLUMN IF NOT EXISTS first_applied_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_activity_at timestamptz,
  ADD COLUMN IF NOT EXISTS previous_amount_inr numeric(14, 2);

UPDATE public.bodyshop_auto_apply_event
   SET first_applied_at = coalesce(first_applied_at, applied_at),
       last_activity_at = coalesce(last_activity_at, applied_at)
 WHERE first_applied_at IS NULL OR last_activity_at IS NULL;

COMMENT ON COLUMN public.bodyshop_auto_apply_event.first_applied_at IS
  'DBL-0221: Immutable first successful auto-apply per card+category (cumulative KPI).';
COMMENT ON COLUMN public.bodyshop_auto_apply_event.last_activity_at IS
  'DBL-0221: Last automatic financial activity (realign, DO revision, ledger post).';
COMMENT ON COLUMN public.bodyshop_auto_apply_event.previous_amount_inr IS
  'DBL-0221: Prior amount_inr when last revisable update changed the logged amount.';

CREATE OR REPLACE FUNCTION public.upsert_bodyshop_auto_apply_activity(
  p_repair_card_id integer,
  p_category text,
  p_amount_inr numeric,
  p_source_system text,
  p_detail text DEFAULT NULL,
  p_evidence jsonb DEFAULT '{}'::jsonb,
  p_revision_mode text DEFAULT 'revisable'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_amt numeric := CASE WHEN coalesce(p_amount_inr, 0) > 0 THEN round(p_amount_inr, 2) ELSE NULL END;
  v_now timestamptz := now();
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN;
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('do', 'invoice', 'advice') THEN
    RETURN;
  END IF;

  IF p_revision_mode = 'first_only' THEN
    INSERT INTO public.bodyshop_auto_apply_event (
      repair_card_id, apply_category, amount_inr, applied_at,
      first_applied_at, last_activity_at,
      source_system, detail, evidence
    ) VALUES (
      p_repair_card_id, p_category, v_amt, v_now, v_now, v_now,
      coalesce(nullif(btrim(p_source_system), ''), 'unknown'),
      nullif(btrim(p_detail), ''), coalesce(p_evidence, '{}'::jsonb)
    )
    ON CONFLICT (repair_card_id, apply_category) DO NOTHING;
    RETURN;
  END IF;

  INSERT INTO public.bodyshop_auto_apply_event (
    repair_card_id, apply_category, amount_inr, applied_at,
    first_applied_at, last_activity_at,
    source_system, detail, evidence
  ) VALUES (
    p_repair_card_id, p_category, v_amt, v_now, v_now, v_now,
    coalesce(nullif(btrim(p_source_system), ''), 'unknown'),
    nullif(btrim(p_detail), ''), coalesce(p_evidence, '{}'::jsonb)
  )
  ON CONFLICT (repair_card_id, apply_category) DO UPDATE SET
    amount_inr = EXCLUDED.amount_inr,
    previous_amount_inr = CASE
      WHEN bodyshop_auto_apply_event.amount_inr IS DISTINCT FROM EXCLUDED.amount_inr
        THEN bodyshop_auto_apply_event.amount_inr
      ELSE bodyshop_auto_apply_event.previous_amount_inr
    END,
    applied_at = EXCLUDED.applied_at,
    last_activity_at = EXCLUDED.last_activity_at,
    first_applied_at = coalesce(bodyshop_auto_apply_event.first_applied_at, EXCLUDED.first_applied_at),
    detail = coalesce(EXCLUDED.detail, bodyshop_auto_apply_event.detail),
    source_system = EXCLUDED.source_system,
    evidence = bodyshop_auto_apply_event.evidence || EXCLUDED.evidence;
END;
$$;

CREATE OR REPLACE FUNCTION public.log_bodyshop_auto_apply_success(
  p_repair_card_id integer,
  p_category text,
  p_amount_inr numeric,
  p_source_system text,
  p_detail text DEFAULT NULL,
  p_evidence jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  PERFORM public.upsert_bodyshop_auto_apply_activity(
    p_repair_card_id,
    p_category,
    p_amount_inr,
    p_source_system,
    p_detail,
    p_evidence,
    CASE WHEN p_category = 'invoice' THEN 'first_only' ELSE 'revisable' END
  );
END;
$$;

-- Ledger align advice log (DBL-0174 body; DBL-0221 upsert timestamps).
CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_align_ledger_to_mail(
  p_repair_card_id integer,
  p_match_key text,
  p_ref text,
  p_txn date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_main_tgt numeric;
  v_gst_tgt numeric;
  v_tds_tgt numeric;
  v_posted_main numeric;
  v_posted_gst numeric;
  v_posted_tds numeric;
  v_main_excess numeric;
  v_gst_short numeric;
  v_token_base text;
  v_changed boolean := false;
  v_any boolean;
  v_advice_total numeric;
BEGIN
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);

  v_main_tgt := public.bodyshop_recon_scoped_advice_target(p_match_key, 'MAIN');
  v_gst_tgt := public.bodyshop_recon_scoped_advice_target(p_match_key, 'GST');
  v_tds_tgt := public.bodyshop_recon_scoped_advice_target(p_match_key, 'TDS');

  v_posted_main := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'MAIN');
  v_posted_gst := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'GST');
  v_posted_tds := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'TDS');

  IF (v_main_tgt IS NULL OR abs(v_posted_main - v_main_tgt) <= 0.01)
     AND (v_gst_tgt IS NULL OR abs(v_posted_gst - v_gst_tgt) <= 0.01)
     AND (v_tds_tgt IS NULL OR abs(v_posted_tds - v_tds_tgt) <= 0.01) THEN
    RETURN jsonb_build_object('aligned', false, 'reason', 'already_matched');
  END IF;

  v_token_base := 'ins-recon-amt-fix:' || left(replace(btrim(p_match_key), '|', '_'), 80);

  IF v_main_tgt IS NOT NULL AND v_gst_tgt IS NOT NULL THEN
    v_main_excess := round(v_posted_main - v_main_tgt, 2);
    v_gst_short := round(v_gst_tgt - v_posted_gst, 2);
    IF v_main_excess > 0.005 AND v_gst_short > 0.005 AND abs(v_main_excess - v_gst_short) <= 0.05 THEN
      v_any := public._bodyshop_insurance_recon_rebook_component_to_target(
        p_repair_card_id, 'MAIN', round(v_posted_main - v_main_excess, 2), p_txn, p_ref, v_token_base || ':swap-main'
      );
      v_changed := v_changed OR coalesce(v_any, false);
      v_any := public._bodyshop_insurance_recon_rebook_component_to_target(
        p_repair_card_id, 'GST', v_gst_tgt, p_txn, p_ref, v_token_base || ':swap-gst'
      );
      v_changed := v_changed OR coalesce(v_any, false);
      v_posted_main := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'MAIN');
      v_posted_gst := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'GST');
      v_posted_tds := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'TDS');
    END IF;
  END IF;

  IF v_tds_tgt IS NOT NULL AND v_posted_tds > v_tds_tgt + 0.01 THEN
    v_any := public._bodyshop_insurance_recon_rebook_component_to_target(
      p_repair_card_id, 'TDS', v_tds_tgt, p_txn, p_ref, v_token_base || ':align-tds'
    );
    v_changed := v_changed OR coalesce(v_any, false);
    v_posted_tds := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'TDS');
  END IF;

  IF v_main_tgt IS NOT NULL AND abs(v_posted_main - v_main_tgt) > 0.01 THEN
    v_any := public._bodyshop_insurance_recon_rebook_component_to_target(
      p_repair_card_id, 'MAIN', v_main_tgt, p_txn, p_ref, v_token_base || ':align-main'
    );
    v_changed := v_changed OR coalesce(v_any, false);
    v_posted_main := public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'MAIN');
  END IF;

  IF v_gst_tgt IS NOT NULL AND abs(v_posted_gst - v_gst_tgt) > 0.01 THEN
    v_any := public._bodyshop_insurance_recon_rebook_component_to_target(
      p_repair_card_id, 'GST', v_gst_tgt, p_txn, p_ref, v_token_base || ':align-gst'
    );
    v_changed := v_changed OR coalesce(v_any, false);
  END IF;

  IF v_tds_tgt IS NOT NULL AND abs(v_posted_tds - v_tds_tgt) > 0.01 THEN
    v_any := public._bodyshop_insurance_recon_rebook_component_to_target(
      p_repair_card_id, 'TDS', v_tds_tgt, p_txn, p_ref, v_token_base || ':align-tds2'
    );
    v_changed := v_changed OR coalesce(v_any, false);
  END IF;

  IF (v_main_tgt IS NOT NULL
      AND abs(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'MAIN') - v_main_tgt) > 0.01)
     OR (v_gst_tgt IS NOT NULL
         AND abs(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'GST') - v_gst_tgt) > 0.01)
     OR (v_tds_tgt IS NOT NULL
         AND abs(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'TDS') - v_tds_tgt) > 0.01) THEN
    RETURN jsonb_build_object('aligned', false, 'reason', 'align_incomplete', 'changed', v_changed);
  END IF;

  SELECT coalesce(sum(l.amount), 0) INTO v_advice_total
    FROM public.bodyshop_settlement_lines l
   WHERE l.repair_card_id = p_repair_card_id
     AND l.party = 'insurance'
     AND l.line_type = 'do_component'
     AND NOT l.is_reversed;

  PERFORM public.upsert_bodyshop_auto_apply_activity(
    p_repair_card_id, 'advice', round(v_advice_total, 2),
    'insurance_recon_auto', 'mail_recon_ledger_align',
    jsonb_build_object('match_key', p_match_key), 'revisable'
  );

  RETURN jsonb_build_object('aligned', true, 'changed', v_changed, 'advice_total', round(v_advice_total, 2));
EXCEPTION
  WHEN OTHERS THEN
    RETURN jsonb_build_object('aligned', false, 'reason', 'exception', 'error', SQLERRM);
END;
$$;

-- DO capture: revisable amount on mail DO updates.
CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_capture_do(p_repair_card_id integer, p_do_amount numeric)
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
  PERFORM public.upsert_bodyshop_auto_apply_activity(
    p_repair_card_id, 'do', v_amt, 'insurance_recon_auto', 'mail_recon_do_capture', '{}'::jsonb, 'revisable'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_do_capture_missing_batch(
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
    WHERE cs.action_code = 'DO_CAPTURE_MISSING'
      AND cs.repair_card_id IS NOT NULL
      AND coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01
      AND NOT ('DO_AMOUNT_MISMATCH' = ANY (coalesce(cs.exception_codes, '{}')))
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
$$;

-- Confidence: allow DO-only auto path at 70+ without validated advice (safeguards preserved).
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
  v_has_payment_advice boolean;
  v_do_captured boolean := false;
  v_do_corrected boolean := false;
  v_ledger_aligned boolean := false;
  v_ledger_mismatch boolean;
  v_align jsonb;
  v_align_reason text;
  v_lines_posted jsonb := '[]'::jsonb;
  v_outcome text;
  v_flag_reason text;
  v_token text;
  v_structural_excess boolean;
  v_financial_idents integer;
  v_match_count integer;
  v_mail_do numeric;
  v_claim text;
  v_do_only_ok boolean;
  v_advice_conf_ok boolean;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_sync_depth', coalesce(
    NULLIF(current_setting('bodyshop.insurance_recon_sync_depth', true), ''), '0'
  )::integer + 1::text, true);

  IF current_setting('bodyshop.insurance_recon_sync_depth', true)::integer > 3 THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'sync_recursion_guard', 'repair_card_id', p_repair_card_id);
  END IF;

  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '0') = '1' THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'skip_auto_sync_flag', 'repair_card_id', p_repair_card_id);
  END IF;

  IF p_refresh_first THEN
    PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(p_repair_card_id, NULL);
  END IF;

  v_financial_idents := public.insurance_recon_distinct_financial_claim_identities_for_card(p_repair_card_id);
  SELECT count(*)::integer INTO v_match_count
    FROM public.insurance_recon_claim_status cs WHERE cs.repair_card_id = p_repair_card_id;

  IF v_financial_idents > 1 THEN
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

  v_advice_conf_ok := (
    v_confidence >= 70
    AND public.bodyshop_recon_has_validated_payment_advice(v_match_key)
    AND public.insurance_recon_repair_card_claim_compatible(p_repair_card_id, v_claim)
  );

  v_do_only_ok := (
    v_confidence >= 70
    AND v_mail_do > 0.01
    AND public.insurance_recon_repair_card_claim_compatible(p_repair_card_id, v_claim)
    AND NOT ('DO_AMOUNT_MISMATCH' = ANY (coalesce(v_exceptions, '{}')))
    AND NOT ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(v_exceptions, '{}')))
  );

  IF v_confidence < 90 AND NOT v_advice_conf_ok AND NOT v_do_only_ok THEN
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

-- Deferred drain: POST_MISSING + DO_CAPTURE_MISSING when queue empty / spare capacity (DBL-0204a + 0221).
CREATE OR REPLACE FUNCTION public.insurance_recon_drain_deferred_card_sync(
  p_limit integer DEFAULT 10,
  p_max_ms integer DEFAULT 150000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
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
BEGIN
  SELECT count(*) INTO v_pending
  FROM public.insurance_recon_deferred_card_sync_queue q
  WHERE q.completed_at IS NULL;

  IF coalesce(v_pending, 0) = 0 THEN
    v_post_missing := public.insurance_recon_auto_apply_post_missing_batch(6, NULL);
    v_do_capture := public.insurance_recon_auto_apply_do_capture_missing_batch(6, NULL);
    RETURN jsonb_build_object(
      'revision', public.insurance_recon_auto_apply_revision(),
      'outcome', 'empty',
      'pending', 0,
      'processed', 0,
      'synced_ok', 0,
      'errors', 0,
      'remaining', 0,
      'post_missing_pass', v_post_missing,
      'do_capture_pass', v_do_capture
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
    'do_capture_pass', coalesce(v_do_capture, '{}'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_bodyshop_applied_auto_operations(p_hours integer DEFAULT 48)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_hours integer := greatest(least(coalesce(p_hours, 48), 168), 1);
  v_from timestamptz := now() - make_interval(hours => v_hours);
  v_result jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'hours', v_hours,
    'window_from', v_from,
    'window_from_ist', v_from AT TIME ZONE 'Asia/Kolkata',
    'audited_at_ist', now() AT TIME ZONE 'Asia/Kolkata',
    'cumulative_kpi', (
      SELECT jsonb_build_object(
        'do_cards', count(*) FILTER (WHERE apply_category = 'do'),
        'advice_cards', count(*) FILTER (WHERE apply_category = 'advice'),
        'invoice_cards', count(*) FILTER (WHERE apply_category = 'invoice')
      )
      FROM public.bodyshop_auto_apply_event
    ),
    'ingest', jsonb_build_object(
      'operational_events', (
        SELECT count(*) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
      ),
      'distinct_emails', (
        SELECT count(DISTINCT e.source_event_id) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
      ),
      'null_match_keys', (
        SELECT count(*) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
          AND nullif(btrim(e.match_key), '') IS NULL
      )
    ),
    'do', jsonb_build_object(
      'evidence_received', jsonb_build_object(
        'count', (SELECT count(*) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id)
            AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
            AND (coalesce(e.do_amount_inr, 0) > 0 OR e.evidence_type ILIKE '%liability%'
              OR e.evidence_type ILIKE '%do%')),
        'amount_inr', (SELECT coalesce(sum(coalesce(e.do_amount_inr, 0)), 0) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id)
            AND coalesce(e.do_amount_inr, 0) > 0)
      ),
      'newly_applied_first_kpi', (
        SELECT jsonb_build_object(
          'count', count(*)::int,
          'amount_inr', coalesce(sum(amount_inr), 0)
        )
        FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'do'
          AND a.first_applied_at >= v_from
      ),
      'revised_activity', (
        SELECT jsonb_build_object(
          'count', count(*)::int,
          'amount_inr', coalesce(sum(abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, 0))), 0)
        )
        FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'do'
          AND a.last_activity_at >= v_from
          AND a.first_applied_at < v_from
          AND a.previous_amount_inr IS NOT NULL
      ),
      'financial_settlement_do_updates', (
        SELECT jsonb_build_object(
          'count', count(DISTINCT s.repair_card_id)::int,
          'amount_inr', coalesce(sum(s.do_amount), 0)
        )
        FROM public.bodyshop_settlements s
        WHERE s.updated_at >= v_from AND s.updated_by = 'insurance-recon-auto@system'
          AND coalesce(s.do_amount, 0) > 0
      ),
      'log_activity_in_window', (
        SELECT jsonb_build_object(
          'count', count(*)::int,
          'amount_inr', coalesce(sum(amount_inr), 0)
        )
        FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'do' AND a.last_activity_at >= v_from
      )
    ),
    'advice', jsonb_build_object(
      'evidence_received', jsonb_build_object(
        'count', (SELECT count(*) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id)
            AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
            AND (coalesce(e.net_inr, 0) > 0 OR e.evidence_type ILIKE '%payment%'
              OR e.evidence_type ILIKE '%advice%')),
        'amount_inr', 0
      ),
      'newly_applied_first_kpi', (
        SELECT jsonb_build_object(
          'count', count(*)::int,
          'amount_inr', coalesce(sum(amount_inr), 0)
        )
        FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice'
          AND a.first_applied_at >= v_from
      ),
      'revised_activity', (
        SELECT jsonb_build_object(
          'count', count(*)::int,
          'amount_inr', coalesce(sum(abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, 0))), 0)
        )
        FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice'
          AND a.last_activity_at >= v_from
          AND a.first_applied_at < v_from
      ),
      'ledger_main_posted', (
        SELECT jsonb_build_object(
          'count', count(DISTINCT l.repair_card_id)::int,
          'amount_inr', coalesce(sum(l.amount), 0)
        )
        FROM public.bodyshop_settlement_lines l
        WHERE l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
          AND l.line_type = 'do_component' AND l.created_at >= v_from
      ),
      'log_activity_in_window', (
        SELECT jsonb_build_object(
          'count', count(*)::int,
          'amount_inr', coalesce(sum(amount_inr), 0)
        )
        FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.last_activity_at >= v_from
      )
    ),
    'blocked_eligible', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'match_key', cs.match_key,
        'repair_card_id', cs.repair_card_id,
        'action_code', cs.action_code,
        'eff_main', public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'),
        'mail_do', public._insurance_recon_effective_mail_do(cs.match_key),
        'confidence', cs.match_confidence,
        'exception_codes', cs.exception_codes
      ) ORDER BY cs.match_key), '[]'::jsonb)
      FROM public.insurance_recon_claim_status cs
      WHERE cs.action_code IN ('NO_CARD', 'POST_MISSING', 'DO_CAPTURE_MISSING', 'DO_AMOUNT_MISMATCH')
        OR 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
        OR (cs.repair_card_id IS NOT NULL AND cs.match_confidence < 80
          AND (
            public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
            OR coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0
          ))
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_auto_apply_do_capture_missing_batch(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_auto_apply_do_capture_missing_batch(integer, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_bodyshop_applied_auto_operations(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_applied_auto_operations(integer) TO authenticated, service_role;