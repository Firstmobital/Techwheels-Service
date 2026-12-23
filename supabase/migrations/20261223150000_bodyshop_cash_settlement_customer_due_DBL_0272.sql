-- DBL-0272 — Cash bodyshop: customer liability from invoice without insurance DO.
-- * Cash: treat unset DO as 0 → customer_diff = invoice_amount (kind due).
-- * FOC: customer_diff = 0 when invoiced (kind none); insurance/FOC behaviour unchanged elsewhere.
-- * Backfill cash settlements with missing or invoice-equals-DO rows; recalc only (no payment lines).
-- Rollback: supabase/sql_checks/rollback/bodyshop_cash_settlement_customer_due_rollback_DBL_0272.sql

CREATE OR REPLACE FUNCTION public.bodyshop_card_payment_type(p_repair_card_id integer)
RETURNS text
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN lower(btrim(coalesce(c.payment_type, ''))) IN ('cash', 'foc', 'insurance')
      THEN lower(btrim(c.payment_type))
    WHEN lower(btrim(coalesce(c.customer_type, ''))) IN ('cash', 'foc')
      THEN lower(btrim(c.customer_type))
    ELSE 'insurance'
  END
  FROM public.bodyshop_repair_cards c
  WHERE c.id = p_repair_card_id
$$;

COMMENT ON FUNCTION public.bodyshop_card_payment_type(integer) IS
  'DBL-0272: Resolve insurance/cash/foc from payment_type with legacy customer_type fallback.';

REVOKE ALL ON FUNCTION public.bodyshop_card_payment_type(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_card_payment_type(integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.recalc_bodyshop_settlement(p_settlement_id bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_h public.bodyshop_settlements%ROWTYPE;
  v_released numeric(14,2);
  v_waived numeric(14,2);
  v_posted numeric(14,2);
  v_diff numeric(14,2);
  v_kind text;
  v_ins_due numeric(14,2);
  v_cust_rem numeric(14,2);
  v_do_pay text;
  v_cust_pay text;
  v_overall text;
  v_actor text;
  v_pay_type text;
  v_eff_do numeric(14,2);
BEGIN
  SELECT * INTO v_h FROM public.bodyshop_settlements WHERE id = p_settlement_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement % not found', p_settlement_id USING ERRCODE = 'P0002';
  END IF;

  v_pay_type := public.bodyshop_card_payment_type(v_h.repair_card_id);

  SELECT COALESCE(SUM(amount), 0)
    INTO v_released
    FROM public.bodyshop_settlement_lines
   WHERE settlement_id = p_settlement_id
     AND is_reversed = false
     AND party = 'insurance'
     AND line_type = 'do_component'
     AND component IN ('MAIN', 'GST', 'TDS');

  SELECT COALESCE(SUM(amount), 0)
    INTO v_waived
    FROM public.bodyshop_settlement_lines
   WHERE settlement_id = p_settlement_id
     AND is_reversed = false
     AND party = 'insurance'
     AND line_type = 'waiver'
     AND component = 'WAIVER';

  v_eff_do := v_h.do_amount;
  IF v_pay_type = 'cash' AND v_h.invoice_amount IS NOT NULL AND v_eff_do IS NULL THEN
    v_eff_do := 0;
  END IF;

  v_diff := CASE
    WHEN v_pay_type = 'foc' AND v_h.invoice_amount IS NOT NULL THEN 0
    WHEN v_h.invoice_amount IS NOT NULL AND v_eff_do IS NOT NULL
      THEN round(v_h.invoice_amount - v_eff_do, 2)
    ELSE v_h.customer_diff_amount
  END;

  v_kind := CASE
    WHEN v_diff IS NULL THEN NULL
    WHEN v_diff > 0 THEN 'due'
    WHEN v_diff < 0 THEN 'refund'
    ELSE 'none'
  END;

  IF v_kind = 'due' THEN
    SELECT COALESCE(SUM(amount), 0)
      INTO v_posted
      FROM public.bodyshop_settlement_lines
     WHERE settlement_id = p_settlement_id
       AND is_reversed = false
       AND party = 'customer'
       AND line_type = 'receipt'
       AND component = 'CUSTOMER';
  ELSIF v_kind = 'refund' THEN
    SELECT COALESCE(SUM(amount), 0)
      INTO v_posted
      FROM public.bodyshop_settlement_lines
     WHERE settlement_id = p_settlement_id
       AND is_reversed = false
       AND party = 'customer'
       AND line_type = 'refund'
       AND component = 'CUSTOMER_REFUND';
  ELSE
    v_posted := 0;
  END IF;

  v_ins_due := CASE
    WHEN v_h.do_amount IS NULL THEN NULL
    ELSE GREATEST(round(v_h.do_amount - v_released - v_waived, 2), 0)
  END;
  v_cust_rem := CASE
    WHEN v_diff IS NULL THEN NULL
    WHEN v_kind = 'none' THEN 0
    ELSE abs(v_diff) - v_posted
  END;

  IF v_pay_type = 'cash' AND COALESCE(v_h.do_amount, 0) = 0 AND v_released = 0 AND v_waived = 0 THEN
    v_do_pay := 'received';
  ELSIF v_h.do_amount IS NULL THEN
    v_do_pay := 'pending';
  ELSIF v_h.do_not_received AND v_released = 0 THEN
    v_do_pay := 'not_received';
  ELSIF v_ins_due = v_h.do_amount THEN
    v_do_pay := 'pending';
  ELSIF v_ins_due > 0 THEN
    v_do_pay := 'partial';
  ELSE
    v_do_pay := 'received';
  END IF;

  IF v_kind IS NULL THEN
    v_cust_pay := 'pending';
  ELSIF v_kind = 'none' THEN
    v_cust_pay := 'received';
  ELSIF v_h.customer_not_received AND v_posted = 0 THEN
    v_cust_pay := 'not_received';
  ELSIF v_cust_rem = abs(v_diff) THEN
    v_cust_pay := 'pending';
  ELSIF v_cust_rem > 0 THEN
    v_cust_pay := 'partial';
  ELSE
    v_cust_pay := 'received';
  END IF;

  IF v_do_pay = 'not_received' AND v_cust_pay = 'not_received' THEN
    v_overall := 'not_received';
  ELSIF v_do_pay = 'received' AND v_cust_pay = 'received' THEN
    v_overall := 'received';
  ELSIF v_do_pay IN ('partial', 'received', 'not_received')
     OR v_cust_pay IN ('partial', 'received', 'not_received') THEN
    IF (v_do_pay IN ('partial', 'received') OR v_cust_pay IN ('partial', 'received'))
       AND NOT (v_do_pay = 'received' AND v_cust_pay = 'received') THEN
      v_overall := 'partial';
    ELSIF v_do_pay = 'pending' AND v_cust_pay = 'pending' THEN
      v_overall := 'pending';
    ELSE
      v_overall := 'partial';
    END IF;
  ELSE
    v_overall := 'pending';
  END IF;

  v_actor := COALESCE(v_h.updated_by, v_h.created_by);

  UPDATE public.bodyshop_settlements
     SET customer_diff_amount = v_diff,
         customer_settlement_kind = v_kind,
         do_released_amount = v_released,
         insurance_due_amount = v_ins_due,
         customer_posted_amount = v_posted,
         customer_remaining_amount = v_cust_rem,
         outstanding_amount = COALESCE(v_ins_due, 0) + COALESCE(v_cust_rem, 0),
         do_payment_status = v_do_pay,
         customer_payment_status = v_cust_pay,
         derived_payment_status = v_overall,
         updated_at = now()
   WHERE id = p_settlement_id;

  UPDATE public.bodyshop_repair_cards
     SET billed_amount = v_h.invoice_amount,
         do_amount = v_h.do_amount,
         do_status = COALESCE(v_h.do_status, do_status),
         customer_diff_amount = v_diff,
         do_payment_status = v_do_pay,
         customer_payment_status = v_cust_pay,
         customer_settlement_kind = v_kind,
         payment_status = v_overall,
         updated_at = now()
   WHERE id = v_h.repair_card_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_bodyshop_settlement_header(
  p_repair_card_id integer,
  p_parts_entry_status text DEFAULT NULL::text,
  p_invoice_number text DEFAULT NULL::text,
  p_invoice_date date DEFAULT NULL::date,
  p_invoice_amount numeric DEFAULT NULL::numeric,
  p_invoice_labour_amount numeric DEFAULT NULL::numeric,
  p_invoice_spares_amount numeric DEFAULT NULL::numeric,
  p_invoice_account text DEFAULT NULL::text,
  p_invoice_source text DEFAULT NULL::text,
  p_do_amount numeric DEFAULT NULL::numeric,
  p_do_status text DEFAULT NULL::text,
  p_do_reference text DEFAULT NULL::text,
  p_invoice_amount_reason text DEFAULT NULL::text
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
AS $$
DECLARE
  v_id bigint;
  v_actor text;
  v_job text;
  v_stored numeric;
  v_dms numeric;
  v_reason text := nullif(btrim(COALESCE(p_invoice_amount_reason, '')), '');
  v_check boolean := false;
  v_differs boolean := false;
  v_existing_do_amt numeric;
  v_existing_do_st text;
  v_existing_inv_amt numeric;
  v_existing_parts_st text;
  v_do_amt numeric;
  v_do_st text;
  v_inv_amt numeric;
  v_parts_st text;
  v_pay_type text;
BEGIN
  IF NOT public.bodyshop_settlement_can_capture_billing(p_repair_card_id) THEN
    RAISE EXCEPTION 'permission denied: requires bodyshop_repair modify or EDP role'
      USING ERRCODE = '42501';
  END IF;

  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  v_id := public._bodyshop_ensure_settlement(p_repair_card_id);
  v_pay_type := public.bodyshop_card_payment_type(p_repair_card_id);

  SELECT s.do_amount, s.do_status, s.invoice_amount, c.parts_entry_status
    INTO v_existing_do_amt, v_existing_do_st, v_existing_inv_amt, v_existing_parts_st
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE s.id = v_id;

  v_inv_amt := COALESCE(p_invoice_amount, v_existing_inv_amt);
  v_parts_st := COALESCE(p_parts_entry_status, v_existing_parts_st, 'pending');
  IF v_inv_amt IS NOT NULL AND v_inv_amt >= 0 THEN
    v_parts_st := 'billed';
  END IF;

  v_do_amt := COALESCE(p_do_amount, v_existing_do_amt);
  v_do_st := COALESCE(p_do_status, v_existing_do_st, 'pending');

  -- Cash: insurer DO not used; default DO ₹0 when invoicing so customer_diff = invoice.
  IF v_pay_type = 'cash'
     AND v_inv_amt IS NOT NULL AND v_inv_amt > 0
     AND p_do_amount IS NULL AND v_existing_do_amt IS NULL THEN
    v_do_amt := 0;
    v_do_st := 'received';
  END IF;

  IF v_do_amt IS NOT NULL AND v_do_amt >= 0 THEN
    v_do_st := 'received';
  END IF;

  IF lower(btrim(v_do_st)) = 'received' AND v_do_amt IS NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.bodyshop_repair_cards c
      WHERE c.id = p_repair_card_id AND c.do_amount IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'DO Amount is required when DO Status is Received'
        USING ERRCODE = '23514';
    END IF;
    SELECT c.do_amount INTO v_do_amt
      FROM public.bodyshop_repair_cards c
     WHERE c.id = p_repair_card_id;
    IF v_do_amt IS NOT NULL AND v_do_amt >= 0 THEN
      v_do_st := 'received';
    END IF;
  END IF;

  IF p_invoice_amount IS NOT NULL THEN
    SELECT s.invoice_amount INTO v_stored FROM public.bodyshop_settlements s WHERE s.id = v_id;
    v_check := (v_stored IS DISTINCT FROM p_invoice_amount);
    IF v_check THEN
      SELECT c.job_card_no INTO v_job FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id;
      SELECT d.total_invoice_amount INTO v_dms
        FROM public.bodyshop_latest_live_dms_invoice(v_job) d;
      v_differs := (v_dms IS NOT NULL AND abs(p_invoice_amount - v_dms) > 0.5);
      IF v_differs AND v_reason IS NULL THEN
        RAISE EXCEPTION 'Invoice amount % differs from the DMS invoice amount %. Enter the reason for the difference to save.',
          to_char(p_invoice_amount, 'FM999G999G990D00'), to_char(v_dms, 'FM999G999G990D00')
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  UPDATE public.bodyshop_settlements
     SET invoice_number = COALESCE(p_invoice_number, invoice_number),
         invoice_date = COALESCE(p_invoice_date, invoice_date),
         invoice_amount = COALESCE(p_invoice_amount, invoice_amount),
         invoice_labour_amount = COALESCE(p_invoice_labour_amount, invoice_labour_amount),
         invoice_spares_amount = COALESCE(p_invoice_spares_amount, invoice_spares_amount),
         invoice_account = COALESCE(p_invoice_account, invoice_account),
         invoice_source = COALESCE(p_invoice_source, invoice_source),
         invoice_amount_variance_reason = CASE
           WHEN v_check AND v_differs THEN v_reason
           WHEN v_check THEN NULL
           ELSE invoice_amount_variance_reason END,
         invoice_dms_amount_at_save = CASE
           WHEN v_check THEN v_dms
           ELSE invoice_dms_amount_at_save END,
         do_amount = CASE
           WHEN p_do_amount IS NOT NULL THEN p_do_amount
           WHEN v_pay_type = 'cash' AND v_do_amt IS NOT NULL AND do_amount IS NULL THEN v_do_amt
           ELSE do_amount
         END,
         do_status = v_do_st,
         do_reference = COALESCE(p_do_reference, do_reference),
         updated_by = v_actor,
         updated_at = now()
   WHERE id = v_id;

  UPDATE public.bodyshop_repair_cards
     SET parts_entry_status = v_parts_st,
         updated_at = now()
   WHERE id = p_repair_card_id;

  PERFORM public.recalc_bodyshop_settlement(v_id);
  RETURN public.get_bodyshop_settlement(p_repair_card_id);
END;
$$;

COMMENT ON FUNCTION public.recalc_bodyshop_settlement(bigint) IS
  'DBL-0272: Cash uses DO 0 when unset for customer_diff; FOC customer_diff 0 when invoiced.';

CREATE OR REPLACE FUNCTION public.bodyshop_backfill_cash_customer_liability()
RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
AS $$
DECLARE
  v_set_do_zero int := 0;
  v_recalc int := 0;
  r record;
BEGIN
  UPDATE public.bodyshop_settlements s
     SET do_amount = 0,
         do_status = 'received',
         updated_by = coalesce(s.updated_by, 'dbl-0272-cash-backfill@system'),
         updated_at = now()
    FROM public.bodyshop_repair_cards c
   WHERE c.id = s.repair_card_id
     AND public.bodyshop_card_payment_type(c.id) = 'cash'
     AND s.invoice_amount IS NOT NULL
     AND s.invoice_amount > 0
     AND (
       s.do_amount IS NULL
       OR (
         s.do_amount IS NOT NULL
         AND abs(s.do_amount - s.invoice_amount) <= 0.5
         AND coalesce(s.customer_posted_amount, 0) = 0
         AND coalesce(s.customer_settlement_kind, '') IN ('none', '')
       )
     );
  GET DIAGNOSTICS v_set_do_zero = ROW_COUNT;

  FOR r IN
    SELECT s.id
      FROM public.bodyshop_settlements s
      JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
     WHERE public.bodyshop_card_payment_type(c.id) = 'cash'
       AND s.invoice_amount IS NOT NULL
       AND s.invoice_amount > 0
  LOOP
    PERFORM public.recalc_bodyshop_settlement(r.id);
    v_recalc := v_recalc + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'settlements_do_zeroed', v_set_do_zero,
    'settlements_recalced', v_recalc
  );
END;
$$;

COMMENT ON FUNCTION public.bodyshop_backfill_cash_customer_liability() IS
  'DBL-0272 one-shot: normalize cash DO rows and recalc customer liability. No payment lines.';

REVOKE ALL ON FUNCTION public.bodyshop_backfill_cash_customer_liability() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_backfill_cash_customer_liability() TO service_role;

SELECT public.bodyshop_backfill_cash_customer_liability();