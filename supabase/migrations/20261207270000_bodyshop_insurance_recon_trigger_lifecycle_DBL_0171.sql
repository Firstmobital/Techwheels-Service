-- DBL-0171 — Reconciliation trigger coverage + P8 managed exception lifecycle +
-- reconciliation-owned needs_accounts_review clear. Reuses refresh_insurance_recon_match
-- and sync_bodyshop_insurance_recon_for_card (DBL-0169); no formula/threshold changes.

ALTER TABLE public.bodyshop_settlements
  ADD COLUMN IF NOT EXISTS accounts_review_flagged_by text;

COMMENT ON COLUMN public.bodyshop_settlements.accounts_review_flagged_by IS
  'When needs_accounts_review was set by insurance recon auto-sync, value insurance_recon_auto; manual/DMS flags leave NULL.';

CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN;
  END IF;
  PERFORM public._bodyshop_ensure_settlement(p_repair_card_id);
  UPDATE public.bodyshop_settlements s
     SET needs_accounts_review = true,
         accounts_review_flagged_by = 'insurance_recon_auto',
         updated_at = now()
   WHERE s.repair_card_id = p_repair_card_id;
END;
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_try_clear_accounts_review(p_repair_card_id integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_dry jsonb;
  v_outcome text;
  v_ok boolean := false;
  v_depth text;
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id = p_repair_card_id
      AND cs.action_code = 'OK'
      AND coalesce(cardinality(cs.exception_codes), 0) = 0
  ) INTO v_ok;

  IF NOT v_ok THEN
    RETURN false;
  END IF;

  v_depth := coalesce(current_setting('bodyshop.insurance_recon_sync_depth', true), '');
  PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
  v_dry := public.sync_bodyshop_insurance_recon_for_card(p_repair_card_id, true, false);
  PERFORM set_config(
    'bodyshop.insurance_recon_sync_depth',
    CASE WHEN v_depth = '1' THEN '1' ELSE '0' END,
    true
  );
  v_outcome := coalesce(v_dry ->> 'outcome', '');
  IF v_outcome = 'flagged' THEN
    RETURN false;
  END IF;

  UPDATE public.bodyshop_settlements s
     SET needs_accounts_review = false,
         accounts_review_flagged_by = NULL,
         updated_at = now()
   WHERE s.repair_card_id = p_repair_card_id
     AND s.needs_accounts_review = true
     AND s.accounts_review_flagged_by = 'insurance_recon_auto';

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_insurance_recon_match_keys_for_card(
  p_repair_card_id integer,
  p_prior_claim_intimation_no text DEFAULT NULL
)
RETURNS SETOF text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_claim text;
  v_prior text;
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN;
  END IF;

  SELECT nullif(btrim(public.normalize_insurance_claim_no(c.claim_intimation_no)), '')
    INTO v_claim
    FROM public.bodyshop_repair_cards c
   WHERE c.id = p_repair_card_id;

  v_prior := nullif(btrim(public.normalize_insurance_claim_no(p_prior_claim_intimation_no)), '');

  RETURN QUERY
  SELECT DISTINCT k.match_key
    FROM (
      SELECT cs.match_key
        FROM public.insurance_recon_claim_status cs
       WHERE cs.repair_card_id = p_repair_card_id
         AND nullif(btrim(cs.match_key), '') IS NOT NULL
      UNION
      SELECT e.match_key
        FROM public.insurance_recon_events e
       WHERE v_claim IS NOT NULL
         AND e.claim_norm = v_claim
         AND nullif(btrim(e.match_key), '') IS NOT NULL
      UNION
      SELECT e.match_key
        FROM public.insurance_recon_events e
       WHERE v_prior IS NOT NULL
         AND e.claim_norm = v_prior
         AND nullif(btrim(e.match_key), '') IS NOT NULL
    ) k;
END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_insurance_recon_refresh_match_keys_for_card(
  p_repair_card_id integer,
  p_prior_claim_intimation_no text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
  v_prev_skip text;
BEGIN
  v_prev_skip := coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '');
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT public.bodyshop_insurance_recon_match_keys_for_card(p_repair_card_id, p_prior_claim_intimation_no)
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
  END LOOP;

  PERFORM set_config(
    'bodyshop.insurance_recon_skip_auto_sync',
    CASE WHEN v_prev_skip = '1' THEN '1' ELSE '0' END,
    true
  );
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_insurance_recon_schedule_card_recon(
  p_repair_card_id integer,
  p_prior_claim_intimation_no text DEFAULT NULL,
  p_run_auto_sync boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_refreshed integer;
  v_sync jsonb;
  v_cleared boolean;
  v_skip text;
  v_depth text;
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'invalid_card_id');
  END IF;

  IF public.bodyshop_recon_card_is_cash_or_foc(p_repair_card_id) THEN
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'cash_or_foc');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bodyshop_repair_cards c
    WHERE c.id = p_repair_card_id
      AND lower(btrim(coalesce(c.overall_status, 'active'))) = 'cancelled'
  ) THEN
    RETURN jsonb_build_object('outcome', 'skipped', 'reason', 'cancelled_card');
  END IF;

  PERFORM pg_advisory_xact_lock(883421, p_repair_card_id);

  v_depth := coalesce(current_setting('bodyshop.insurance_recon_sync_depth', true), '');
  v_refreshed := public.bodyshop_insurance_recon_refresh_match_keys_for_card(
    p_repair_card_id, p_prior_claim_intimation_no
  );

  IF v_depth = '1' THEN
    RETURN jsonb_build_object(
      'outcome', 'matcher_only',
      'repair_card_id', p_repair_card_id,
      'match_keys_refreshed', v_refreshed
    );
  END IF;

  v_skip := coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '');

  v_sync := NULL;
  IF p_run_auto_sync AND v_skip <> '1' THEN
    v_sync := public.sync_bodyshop_insurance_recon_for_card(p_repair_card_id, false, false);
  END IF;

  v_cleared := public._bodyshop_insurance_recon_try_clear_accounts_review(p_repair_card_id);

  RETURN jsonb_build_object(
    'outcome', 'scheduled',
    'repair_card_id', p_repair_card_id,
    'match_keys_refreshed', v_refreshed,
    'auto_sync', v_sync,
    'accounts_review_cleared', v_cleared
  );
END;
$$;

COMMENT ON FUNCTION public.bodyshop_insurance_recon_schedule_card_recon(integer, text, boolean) IS
  'Matcher refresh for card + old/new claim event keys, then optional auto-sync (DBL-0169). Transaction lock per card.';

-- P8: resolve managed exceptions when matcher no longer reports the code.
CREATE OR REPLACE FUNCTION public.insurance_recon_p8_sync_match_exceptions(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  cs public.insurance_recon_claim_status%ROWTYPE;
  c text;
  v_codes text[];
BEGIN
  SELECT * INTO cs FROM public.insurance_recon_claim_status WHERE match_key = p_match_key;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_codes := coalesce(cs.exception_codes, '{}'::text[]);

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

  UPDATE public.insurance_recon_managed_exceptions me
     SET status = 'resolved', resolved_at = now(), updated_at = now()
   WHERE me.match_key = p_match_key
     AND me.status = 'open'
     AND me.exception_code <> 'GST_DOUBLE_COUNT_RISK'
     AND NOT (me.exception_code = ANY (v_codes));

  IF v_codes IS NOT NULL THEN
    FOREACH c IN ARRAY v_codes LOOP
      PERFORM public.insurance_recon_p8_upsert_exception(
        p_match_key, c, p_match_key || ':' || c,
        jsonb_build_object('action_code', cs.action_code), 'review'
      );
    END LOOP;
  END IF;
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
    v_outcome := 'flagged';
    v_reason := 'multiple_match_keys';
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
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
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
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
    IF NOT p_dry_run THEN
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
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
      PERFORM public._bodyshop_insurance_recon_flag_accounts_review(p_repair_card_id);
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
    PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(p_repair_card_id, NULL);
  END IF;

  v_outcome := CASE
    WHEN v_do_captured OR jsonb_array_length(v_lines_posted) > 0 OR (v_gap_main + v_gap_gst + v_gap_tds) > 0.005 THEN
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

CREATE OR REPLACE FUNCTION public._insurance_recon_trg_settlement_line_refresh()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
BEGIN
  v_card := CASE WHEN TG_OP = 'DELETE' THEN OLD.repair_card_id ELSE NEW.repair_card_id END;
  PERFORM public.bodyshop_insurance_recon_schedule_card_recon(v_card, NULL, true);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_trg_settlement_do_refresh()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.do_amount IS NOT DISTINCT FROM OLD.do_amount
     AND NEW.do_status IS NOT DISTINCT FROM OLD.do_status THEN
    RETURN NEW;
  END IF;
  PERFORM public.bodyshop_insurance_recon_schedule_card_recon(NEW.repair_card_id, NULL, true);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_trg_settlement_invoice_refresh()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.invoice_number IS NOT DISTINCT FROM OLD.invoice_number
     AND NEW.invoice_date IS NOT DISTINCT FROM OLD.invoice_date
     AND NEW.invoice_amount IS NOT DISTINCT FROM OLD.invoice_amount
     AND NEW.invoice_account IS NOT DISTINCT FROM OLD.invoice_account THEN
    RETURN NEW;
  END IF;
  PERFORM public.bodyshop_insurance_recon_schedule_card_recon(NEW.repair_card_id, NULL, true);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_insurance_recon_refresh_settlement_invoice ON public.bodyshop_settlements;
CREATE TRIGGER trg_insurance_recon_refresh_settlement_invoice
  AFTER INSERT OR UPDATE OF invoice_number, invoice_date, invoice_amount, invoice_account
  ON public.bodyshop_settlements
  FOR EACH ROW
  EXECUTE FUNCTION public._insurance_recon_trg_settlement_invoice_refresh();

CREATE OR REPLACE FUNCTION public.trg_sync_bodyshop_insurance_recon_on_claim_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_prior text;
BEGIN
  IF lower(btrim(coalesce(NEW.overall_status, 'active'))) = 'cancelled' THEN
    RETURN NEW;
  END IF;
  IF lower(btrim(coalesce(NEW.customer_type, ''))) IN ('cash', 'foc') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.claim_intimation_no IS NOT DISTINCT FROM OLD.claim_intimation_no
       AND NEW.insurance_company IS NOT DISTINCT FROM OLD.insurance_company
       AND NEW.reg_number IS NOT DISTINCT FROM OLD.reg_number
       AND NEW.do_amount IS NOT DISTINCT FROM OLD.do_amount
       AND lower(btrim(coalesce(NEW.do_status, ''))) IS NOT DISTINCT FROM lower(btrim(coalesce(OLD.do_status, '')))
       AND NEW.job_card_no IS NOT DISTINCT FROM OLD.job_card_no THEN
      RETURN NEW;
    END IF;
    v_prior := OLD.claim_intimation_no;
  END IF;

  PERFORM public.bodyshop_insurance_recon_schedule_card_recon(NEW.id, v_prior, true);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_bodyshop_insurance_recon_on_claim_link ON public.bodyshop_repair_cards;

CREATE TRIGGER trg_sync_bodyshop_insurance_recon_on_claim_link
  AFTER INSERT OR UPDATE OF claim_intimation_no, insurance_company, reg_number, do_amount, do_status, job_card_no
  ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_sync_bodyshop_insurance_recon_on_claim_link();

CREATE OR REPLACE FUNCTION public.trg_reconcile_bodyshop_invoice_on_repair_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_jc text;
BEGIN
  v_jc := NULLIF(btrim(NEW.job_card_no), '');
  IF v_jc IS NULL THEN
    RETURN NEW;
  END IF;
  IF lower(btrim(COALESCE(NEW.overall_status, 'active'))) = 'cancelled' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT'
     OR NEW.job_card_no IS DISTINCT FROM OLD.job_card_no
     OR COALESCE(NEW.overall_status, 'active') IS DISTINCT FROM COALESCE(OLD.overall_status, 'active') THEN
    PERFORM public.reconcile_bodyshop_invoice_from_dms(ARRAY[v_jc]);
    PERFORM public.bodyshop_insurance_recon_schedule_card_recon(NEW.id, NULL, true);
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_bodyshop_invoice_from_dms_for_card(p_repair_card_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_jc text;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT (
       public.bodyshop_settlement_can_modify(p_repair_card_id)
       OR public.bodyshop_settlement_can_capture_billing(p_repair_card_id)
     ) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT NULLIF(btrim(c.job_card_no), '')
    INTO v_jc
    FROM public.bodyshop_repair_cards c
   WHERE c.id = p_repair_card_id;

  IF v_jc IS NULL THEN
    RETURN jsonb_build_object('applied', 0, 'replaced', 0, 'revised_amount', 0, 'flagged', 0, 'skipped', 1);
  END IF;

  v_result := public.reconcile_bodyshop_invoice_from_dms(ARRAY[v_jc]);
  PERFORM public.bodyshop_insurance_recon_schedule_card_recon(p_repair_card_id, NULL, true);
  RETURN v_result;
END;
$$;

-- reconcile_bodyshop_invoice_from_dms (DBL-0168 body): schedule recon after successful DMS apply paths.
CREATE OR REPLACE FUNCTION public.reconcile_bodyshop_invoice_from_dms(p_job_card_nos text[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_jc text;
  v_card_id integer;
  v_lock boolean;
  v_dms record;
  v_inv_no text;
  v_inv_amt numeric;
  v_source text;
  v_dms_sourced boolean;
  v_live_count integer;
  v_applied integer := 0;
  v_flagged integer := 0;
  v_skipped integer := 0;
  v_replaced integer := 0;
  v_revised integer := 0;
  v_mutated boolean;
BEGIN
  FOR v_card_id, v_jc IN
    SELECT c.id, upper(btrim(c.job_card_no))
      FROM public.bodyshop_repair_cards c
     WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
       AND NULLIF(btrim(c.job_card_no), '') IS NOT NULL
       AND (
         p_job_card_nos IS NULL
         OR upper(btrim(c.job_card_no)) = ANY (
           SELECT upper(btrim(x)) FROM unnest(p_job_card_nos) AS t(x) WHERE NULLIF(btrim(x), '') IS NOT NULL
         )
       )
  LOOP
    v_mutated := false;
    SELECT d.invoice_number,
           d.invoice_date,
           d.total_invoice_amount,
           d.account
      INTO v_dms
      FROM public.bodyshop_latest_live_dms_invoice(v_jc) d;

    IF NOT FOUND THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    PERFORM public._bodyshop_ensure_settlement(v_card_id);
    v_lock := public.bodyshop_settlement_financial_lock(v_card_id);

    SELECT nullif(btrim(s.invoice_number), ''),
           s.invoice_amount,
           nullif(btrim(s.invoice_source), '')
      INTO v_inv_no, v_inv_amt, v_source
      FROM public.bodyshop_settlements s
     WHERE s.repair_card_id = v_card_id;

    v_dms_sourced := lower(coalesce(v_source, '')) = 'psf_revenue_dms';

    IF v_inv_no IS NOT NULL
       AND upper(btrim(v_inv_no)) = upper(btrim(v_dms.invoice_number))
       AND v_inv_amt IS NOT NULL
       AND abs(v_inv_amt - v_dms.total_invoice_amount) <= 0.5 THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    IF v_inv_no IS NULL AND (v_inv_amt IS NULL OR v_inv_amt = 0) THEN
      IF v_lock THEN
        UPDATE public.bodyshop_settlements s
           SET needs_accounts_review = true,
               invoice_dms_amount_at_save = COALESCE(v_dms.total_invoice_amount, s.invoice_dms_amount_at_save),
               updated_at = now()
         WHERE s.repair_card_id = v_card_id;
        v_flagged := v_flagged + 1;
        CONTINUE;
      END IF;

      PERFORM public._bodyshop_apply_live_dms_invoice(
        v_card_id, v_dms.invoice_number, v_dms.invoice_date, v_dms.total_invoice_amount, v_dms.account
      );
      v_applied := v_applied + 1;
      v_mutated := true;
    END IF;

    IF NOT v_mutated AND (v_lock OR NOT v_dms_sourced) THEN
      UPDATE public.bodyshop_settlements s
         SET needs_accounts_review = true,
             invoice_dms_amount_at_save = COALESCE(v_dms.total_invoice_amount, s.invoice_dms_amount_at_save),
             updated_at = now()
       WHERE s.repair_card_id = v_card_id;
      v_flagged := v_flagged + 1;
      CONTINUE;
    END IF;

    IF NOT v_mutated
       AND upper(btrim(v_inv_no)) = upper(btrim(v_dms.invoice_number))
       AND v_inv_amt IS NOT NULL
       AND abs(v_inv_amt - v_dms.total_invoice_amount) > 0.5 THEN
      PERFORM public._bodyshop_apply_live_dms_invoice(
        v_card_id, v_dms.invoice_number, v_dms.invoice_date, v_dms.total_invoice_amount, v_dms.account
      );
      v_revised := v_revised + 1;
      v_mutated := true;
    END IF;

    IF NOT v_mutated
       AND upper(btrim(v_inv_no)) IS DISTINCT FROM upper(btrim(v_dms.invoice_number)) THEN
      v_live_count := public.bodyshop_count_live_dms_invoices(v_jc);
      IF v_live_count = 1
         AND (
           public.bodyshop_dms_invoice_is_cancelled_only(v_jc, v_inv_no)
           OR NOT public.bodyshop_dms_invoice_is_live(v_jc, v_inv_no)
         ) THEN
        PERFORM public._bodyshop_apply_live_dms_invoice(
          v_card_id, v_dms.invoice_number, v_dms.invoice_date, v_dms.total_invoice_amount, v_dms.account
        );
        v_replaced := v_replaced + 1;
        v_mutated := true;
      ELSE
        UPDATE public.bodyshop_settlements s
           SET needs_accounts_review = true,
               invoice_dms_amount_at_save = COALESCE(v_dms.total_invoice_amount, s.invoice_dms_amount_at_save),
               updated_at = now()
         WHERE s.repair_card_id = v_card_id;
        v_flagged := v_flagged + 1;
        CONTINUE;
      END IF;
    END IF;

    IF NOT v_mutated THEN
      v_skipped := v_skipped + 1;
    END IF;

    IF v_mutated AND p_job_card_nos IS NOT NULL THEN
      PERFORM public.bodyshop_insurance_recon_schedule_card_recon(v_card_id, NULL, true);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'applied', v_applied,
    'replaced', v_replaced,
    'revised_amount', v_revised,
    'flagged', v_flagged,
    'skipped', v_skipped
  );
END;
$$;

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
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(v_card);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.bodyshop_insurance_recon_schedule_card_recon(integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_insurance_recon_schedule_card_recon(integer, text, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.bodyshop_insurance_recon_refresh_match_keys_for_card(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_insurance_recon_refresh_match_keys_for_card(integer, text) TO authenticated, service_role;

-- One-time hygiene (idempotent): close managed exceptions the matcher already cleared.
UPDATE public.insurance_recon_managed_exceptions me
   SET status = 'resolved', resolved_at = now(), updated_at = now()
  FROM public.insurance_recon_claim_status cs
 WHERE me.match_key = cs.match_key
   AND me.status = 'open'
   AND cs.action_code = 'OK'
   AND coalesce(cardinality(cs.exception_codes), 0) = 0
   AND NOT (me.exception_code = ANY (coalesce(cs.exception_codes, '{}'::text[])));