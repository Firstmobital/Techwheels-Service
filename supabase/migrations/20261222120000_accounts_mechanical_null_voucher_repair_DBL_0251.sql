-- DBL-0251 — Mechanical: repair three production UPI lines with NULL voucher_no; block new cash/upi/card
-- captures when voucher eligibility date is unresolved on/after ACCOUNTS cutoff.
--
-- Root cause: accounts_capture_payment inserted NULL voucher_no when accounts_mechanical_effective_invoice_date
-- was NULL (no Accounts invoice_date and no unique live DMS labour invoice). BUSY pending UPI export for
-- 2026-09-02..2026-12-22 failed closed on those rows. Repair sets authoritative invoice_date (Accounts desk
-- or DMS evidence) then assigns persisted JApp via accounts_mechanical_assign_eligible_null_vouchers.
-- Rollback: supabase/sql_checks/rollback/accounts_mechanical_null_voucher_repair_rollback_DBL_0251.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.accounts_capture_payment(
  p_reception_entry_id bigint,
  p_lines jsonb,
  p_override_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_st record;
  v_line jsonb;
  v_mode text;
  v_amount numeric;
  v_ref text;
  v_date date;
  v_total numeric := 0;
  v_received numeric;
  v_round numeric;
  v_after numeric;
  v_override text := NULLIF(btrim(COALESCE(p_override_reason, '')), '');
  v_eff date;
  v_actor_email text;
  v_new public.accounts_mechanical_payment_lines%ROWTYPE;
  v_ids bigint[] := ARRAY[]::bigint[];
  v_last_date date;
  v_lim numeric;
  v_uncovered numeric;
  v_idx integer := 0;
  v_voucher text;
BEGIN
  PERFORM public.accounts_require_modify();

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'p_lines must be a JSON array' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_inv FROM public.accounts_mechanical_invoices
   WHERE reception_entry_id = p_reception_entry_id FOR UPDATE;
  IF NOT FOUND OR v_inv.billed_amount IS NULL THEN
    RAISE EXCEPTION 'capture invoice number and billed amount first' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_st FROM public.accounts_row_status_internal(p_reception_entry_id);
  IF v_st.status = 'no_charge' THEN
    RAISE EXCEPTION 'job card is No charge (%); nothing to collect', v_inv.no_charge_reason USING ERRCODE = '23514';
  END IF;
  IF v_inv.billed_amount = 0 THEN
    RAISE EXCEPTION 'billed amount is 0; the SA must set a No charge reason' USING ERRCODE = '23514';
  END IF;

  v_eff := public.accounts_mechanical_effective_invoice_date(p_reception_entry_id);

  -- Validate every line before writing any.
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_idx := v_idx + 1;
    v_mode := lower(btrim(COALESCE(v_line->>'mode', v_line->>'payment_mode', '')));
    IF v_mode NOT IN ('cash', 'upi', 'card', 'neft', 'cheque') THEN
      RAISE EXCEPTION 'line %: mode must be cash, upi, card, neft or cheque', v_idx USING ERRCODE = '23514';
    END IF;
    BEGIN
      v_amount := round((v_line->>'amount')::numeric, 2);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'line %: amount is not a number', v_idx USING ERRCODE = '22023';
    END;
    IF v_amount IS NULL OR v_amount <= 0 THEN
      RAISE EXCEPTION 'line %: amount must be greater than 0', v_idx USING ERRCODE = '23514';
    END IF;
    IF v_mode <> 'cash' AND NULLIF(btrim(COALESCE(v_line->>'reference', '')), '') IS NULL THEN
      RAISE EXCEPTION 'line %: reference number is required for %', v_idx, upper(v_mode) USING ERRCODE = '23514';
    END IF;
    v_date := COALESCE(NULLIF(v_line->>'payment_received_date', '')::date, public.accounts_today());
    IF v_date > public.accounts_today() THEN
      RAISE EXCEPTION 'line %: payment date cannot be in the future', v_idx USING ERRCODE = '23514';
    END IF;
  -- DBL-0251: RApp/JApp require a resolved eligibility date; do not persist NULL voucher_no for post-cutoff receipts.
    IF v_mode IN ('cash', 'upi', 'card')
       AND v_date >= DATE '2026-09-02'
       AND v_eff IS NULL THEN
      RAISE EXCEPTION 'line %: capture Accounts invoice date (or wait for a unique DMS labour invoice date) before % receipts on or after 2026-09-02', v_idx, upper(v_mode)
        USING ERRCODE = '23514';
    END IF;
    v_total := v_total + v_amount;
  END LOOP;

  v_received := v_st.received;
  v_after := v_received + v_total;
  IF v_total > 0 AND v_after > v_inv.billed_amount THEN
    IF v_override IS NULL THEN
      RAISE EXCEPTION 'total received ₹% exceeds billed ₹%; an override reason is required', v_after, v_inv.billed_amount
        USING ERRCODE = '23514';
    END IF;
  ELSE
    v_override := NULL;
  END IF;

  v_actor_email := COALESCE(NULLIF(auth.jwt() ->> 'email', ''), auth.uid()::text);

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_mode := lower(btrim(COALESCE(v_line->>'mode', v_line->>'payment_mode', '')));
    v_amount := round((v_line->>'amount')::numeric, 2);
    v_ref := CASE WHEN v_mode = 'cash' THEN NULL ELSE NULLIF(btrim(v_line->>'reference'), '') END;
    v_date := COALESCE(NULLIF(v_line->>'payment_received_date', '')::date, public.accounts_today());
    v_last_date := GREATEST(COALESCE(v_last_date, v_date), v_date);
    v_voucher := public.accounts_mechanical_next_voucher_no(v_mode, v_eff);

    INSERT INTO public.accounts_mechanical_payment_lines (
      reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference,
      posted_by, posted_at, payment_received_date, voucher_no, remark, captured_by, override_reason
    ) VALUES (
      p_reception_entry_id, v_inv.id, v_amount, v_mode, v_ref,
      v_actor_email, now(), v_date, v_voucher,
      NULLIF(btrim(COALESCE(v_line->>'remark', '')), ''), auth.uid(), v_override
    ) RETURNING * INTO v_new;
    v_ids := v_ids || v_new.id;

    PERFORM public.accounts_audit('payment_line', v_new.id::text, p_reception_entry_id,
      CASE WHEN v_override IS NULL THEN 'capture' ELSE 'capture_override' END,
      NULL, public.accounts_line_json(v_new));
  END LOOP;

  SELECT COALESCE(sum(amount) FILTER (WHERE payment_mode = 'round_off'), 0) INTO v_round
    FROM public.accounts_mechanical_payment_lines
   WHERE reception_entry_id = p_reception_entry_id AND voided_at IS NULL;
  v_lim := round(LEAST(v_inv.billed_amount * (SELECT round_off_pct FROM public.accounts_settings) / 100,
                       (SELECT round_off_cap FROM public.accounts_settings)), 2);
  v_uncovered := v_inv.billed_amount - v_after - v_round;

  IF v_inv.billed_amount - v_after > 0 AND v_inv.billed_amount - v_after <= v_lim AND v_uncovered > 0 THEN
    INSERT INTO public.accounts_mechanical_payment_lines (
      reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference,
      posted_by, posted_at, payment_received_date, remark, captured_by
    ) VALUES (
      p_reception_entry_id, v_inv.id, round(v_uncovered, 2), 'round_off', 'ROUND-OFF',
      v_actor_email, now(), COALESCE(v_last_date, public.accounts_today()),
      format('Auto round-off: gap ₹%s within limit ₹%s', round(v_uncovered, 2), v_lim), auth.uid()
    ) RETURNING * INTO v_new;
    v_ids := v_ids || v_new.id;
    PERFORM public.accounts_audit('payment_line', v_new.id::text, p_reception_entry_id, 'auto_round_off',
      NULL, public.accounts_line_json(v_new) || jsonb_build_object('round_off_limit', v_lim));
  ELSIF cardinality(v_ids) = 0 THEN
    RAISE EXCEPTION 'nothing to capture: add a payment line (the gap ₹% is not within the round-off limit ₹%)',
      v_inv.billed_amount - v_after, v_lim USING ERRCODE = '23514';
  END IF;

  RETURN jsonb_build_object('line_ids', to_jsonb(v_ids), 'status', public.accounts_status_json(p_reception_entry_id));
END;
$$;

COMMENT ON FUNCTION public.accounts_capture_payment(bigint, jsonb, text) IS
  'ACCOUNTS desk v2: capture mechanical payment lines. DBL-0240 extra-payment reason. DBL-0251: block cash/upi/card on/after 2026-09-02 when voucher eligibility date unresolved.';

-- One-time production repair (idempotent): three JCs from BUSY UPI pending export failure 2026-12-22.
UPDATE public.accounts_mechanical_invoices inv
   SET invoice_date = fix.invoice_date,
       invoice_number = COALESCE(NULLIF(btrim(inv.invoice_number), ''), fix.invoice_number),
       updated_at = now()
  FROM (
    VALUES
      (10863::bigint, DATE '2026-10-27', NULL::text), -- JC-MBTPLT-JP2-2627-007683 (Mark Done IST date)
      (12040::bigint, DATE '2026-11-02', 'EMBTAI2627008405'::text), -- JC-MBTPLT-JP2-2627-008510 (DMS labour invoice)
      (12390::bigint, DATE '2026-12-03', NULL::text)  -- JC-MBTPLT-JP2-2627-008708 (Mark Done IST date)
  ) AS fix(reception_entry_id, invoice_date, invoice_number)
 WHERE inv.reception_entry_id = fix.reception_entry_id
   AND inv.invoice_date IS NULL;

DO $assign$
BEGIN
  PERFORM public.accounts_mechanical_assign_eligible_null_vouchers(10863, NULL);
  PERFORM public.accounts_mechanical_assign_eligible_null_vouchers(12040, NULL);
  PERFORM public.accounts_mechanical_assign_eligible_null_vouchers(12390, NULL);
END;
$assign$;

COMMIT;