-- DBL-0292 — Ajmer Road Accounts Desk: UPI and card payments are saved only when they are in the Payment Inbox.
--
--   * branch_desk_capture: a typed ID or approval code must be found in the inbox, free and for the same amount;
--     otherwise nothing is saved. The receipt then carries the inbox date, as a picked payment already did.
--     Cash, NEFT and cheque are unchanged. Receipts already saved are not touched.
--   * branch_desk_inbox_options: lists payments of the same amount from 10 days before the given date up to today
--     (was 10 days either side), nearest first, so a late entry of an old bill still shows its payment.
-- Rollback: supabase/sql_checks/rollback/branch_accounts_desk_ajmer_inbox_only_rollback_DBL_0292.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.branch_desk_inbox_options(p_branch text, p_mode text, p_amount numeric DEFAULT NULL, p_date date DEFAULT NULL, p_name text DEFAULT NULL, p_search text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions' SET row_security TO 'off' AS $$
DECLARE d public.branch_desks%ROWTYPE; v_q text := lower(NULLIF(btrim(p_search), '')); v jsonb;
BEGIN
  d := public._branch_desk_require(p_branch, false);
  IF v_q IS NOT NULL AND length(v_q) < 4 THEN RETURN '[]'::jsonb; END IF;
  SELECT COALESCE(jsonb_agg(q.o ORDER BY q.own DESC, q.am DESC, q.nm DESC, q.dd, q.received_at DESC), '[]'::jsonb) INTO v FROM (
    SELECT p.received_at, COALESCE(p.terminal_id = ANY (d.terminals), false) AS own, abs(l.v - COALESCE(p_amount, -1)) <= 1 AS am,
           COALESCE(p.payer_name ~ '[A-Za-z]{3}' AND similarity(lower(p.payer_name), lower(p_name)) >= 0.45, false) AS nm,
           abs((p.received_at AT TIME ZONE 'Asia/Kolkata')::date - COALESCE(p_date, public.accounts_today())) AS dd,
           jsonb_build_object('id', p.id, 'method', p.method, 'amount', p.amount, 'left', l.v, 'received_at', p.received_at, 'payer_name', p.payer_name,
             'masked_card', p.masked_card, 'terminal_id', p.terminal_id,
             'reference', CASE WHEN p.method = 'CARD' THEN COALESCE(NULLIF(btrim(p.auth_code), ''), p.reference_no) ELSE COALESCE(p.source_ref, p.reference_no, p.id::text) END) AS o
      FROM public.payment_inbox_payments p JOIN public._payment_inbox_payment_rows() r ON r.id = p.id
      CROSS JOIN LATERAL (SELECT p.amount - COALESCE((SELECT sum(b.amount) FROM public.branch_desk_receipts b WHERE b.payment_id = p.id AND b.voided_at IS NULL), 0) AS v) l
     WHERE (p.method = 'CARD') = (p_mode = 'card') AND (r.state = 'open' OR (r.used_kind = 'branch_desk' AND NOT r.conflict)) AND l.v > 0
       AND CASE WHEN v_q IS NOT NULL THEN position(v_q in lower(concat_ws(' ', p.reference_no, p.source_ref, p.payer_name, p.payer_vpa, p.payer_phone, p.masked_card, p.auth_code))) > 0
                ELSE abs(l.v - p_amount) <= 1 AND (p.received_at AT TIME ZONE 'Asia/Kolkata')::date >= COALESCE(p_date, public.accounts_today()) - 10 END
     ORDER BY own DESC, am DESC, nm DESC, dd, p.received_at DESC LIMIT 20) q;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.branch_desk_capture(p_branch text, p_request_id uuid, p_lines jsonb, p_bill_id bigint DEFAULT NULL, p_party jsonb DEFAULT NULL, p_excess_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  bl public.branch_desk_bills%ROWTYPE; p public.payment_inbox_payments%ROWTYPE; l jsonb; n integer := 0;
  v_mode text; v_amt numeric; v_ref text; v_date date; v_left numeric; v_pid uuid; v_sum numeric; v_total numeric := 0; v_got numeric := 0;
  v_reg text; v_jc text; v_name text; v_mob text; v_reason text := NULLIF(btrim(p_excess_reason), ''); v_id bigint; v_ids bigint[] := '{}'; v_other text;
  v_actor text := public.accounts_mechanical_actor_label();
BEGIN
  PERFORM public._branch_desk_require(p_branch, true);
  PERFORM public._branch_desk_lock(p_branch);
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'request id missing' USING ERRCODE = '22023'; END IF;
  SELECT array_agg(id ORDER BY request_line) INTO v_ids FROM public.branch_desk_receipts WHERE request_id = p_request_id AND branch = p_branch;
  IF v_ids IS NOT NULL THEN RETURN jsonb_build_object('receipt_ids', to_jsonb(v_ids), 'repeat', true); END IF;
  v_ids := '{}';
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN RAISE EXCEPTION 'Add a payment first' USING ERRCODE = '22023'; END IF;

  IF p_bill_id IS NOT NULL THEN
    SELECT * INTO bl FROM public.branch_desk_bills WHERE id = p_bill_id AND branch = p_branch FOR UPDATE;
    IF bl.id IS NULL THEN RAISE EXCEPTION 'Bill not found' USING ERRCODE = 'P0002'; END IF;
    IF bl.is_cancelled OR NOT bl.in_dms THEN RAISE EXCEPTION 'Bill % is cancelled or no longer in DMS', bl.invoice_number USING ERRCODE = '23514'; END IF;
    IF bl.amount <= 0 THEN RAISE EXCEPTION 'Bill % is ₹0: nothing to collect', bl.invoice_number USING ERRCODE = '23514'; END IF;
    v_reg := bl.reg_number; v_jc := bl.job_card_number; v_name := bl.customer_name; v_mob := bl.customer_mobile;
    SELECT COALESCE(sum(amount), 0) INTO v_got FROM public.branch_desk_receipts WHERE bill_id = bl.id AND voided_at IS NULL;
  ELSE
    v_reg := public.cash_book_normalize_reg(p_party ->> 'reg_number');
    v_jc := NULLIF(upper(btrim(p_party ->> 'job_card_number')), '');
    v_name := NULLIF(btrim(p_party ->> 'customer_name'), ''); v_mob := public.cash_book_normalize_mobile(p_party ->> 'customer_mobile');
    IF v_reg IS NULL AND v_jc IS NULL THEN RAISE EXCEPTION 'Enter the vehicle number or the job card number' USING ERRCODE = '23514'; END IF;
  END IF;

  SELECT COALESCE(sum(round((x ->> 'amount')::numeric, 2)), 0) INTO v_total FROM jsonb_array_elements(p_lines) x;
  IF bl.id IS NOT NULL AND v_got + v_total - bl.amount >= 1 AND v_reason IS NULL THEN
    RAISE EXCEPTION 'Received (₹%) is more than the bill (₹%). Write a reason to save it.', v_got + v_total, bl.amount USING ERRCODE = '23514';
  END IF;
  IF bl.id IS NULL OR v_got + v_total - bl.amount < 1 THEN v_reason := NULL; END IF;

  FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    n := n + 1;
    v_mode := lower(btrim(COALESCE(l ->> 'mode', ''))); v_amt := round((l ->> 'amount')::numeric, 2);
    v_ref := NULLIF(upper(regexp_replace(COALESCE(l ->> 'reference', ''), '\s', '', 'g')), '');
    v_date := COALESCE(NULLIF(l ->> 'received_date', '')::date, public.accounts_today());
    v_pid := NULLIF(l ->> 'payment_id', '')::uuid;
    IF v_mode NOT IN ('cash', 'upi', 'card', 'neft', 'cheque') THEN RAISE EXCEPTION 'Payment %: choose the mode', n USING ERRCODE = '23514'; END IF;
    IF v_amt IS NULL OR v_amt <= 0 THEN RAISE EXCEPTION 'Payment %: the amount must be more than 0', n USING ERRCODE = '23514'; END IF;
    -- A UPI ID or card code typed a second time is the same money.
    IF v_pid IS NULL AND v_mode IN ('upi', 'card') THEN
      IF v_ref IS NULL THEN RAISE EXCEPTION 'Payment %: pick the payment from the Payment Inbox', n USING ERRCODE = '23514'; END IF;
      SELECT x.voucher_no INTO v_other FROM public.branch_desk_receipts x
       WHERE x.payment_mode = v_mode AND x.reference = v_ref AND x.voided_at IS NULL AND (v_mode = 'upi' OR abs(x.received_date - v_date) <= 3) LIMIT 1;
      IF v_other IS NULL THEN
        SELECT 'the Sitapura Accounts desk' INTO v_other FROM public.accounts_mechanical_payment_lines x
         WHERE x.payment_mode = v_mode AND upper(regexp_replace(x.reference, '\s', '', 'g')) = v_ref AND x.voided_at IS NULL
           AND (v_mode = 'upi' OR (abs(x.payment_received_date - v_date) <= 3 AND x.amount = v_amt)) LIMIT 1;
      END IF;
      IF v_other IS NULL THEN
        SELECT 'a Bodyshop file' INTO v_other FROM public.bodyshop_settlement_lines x
         WHERE x.party = 'customer' AND x.line_type = 'receipt' AND NOT x.is_reversed AND x.payment_mode = v_mode AND upper(regexp_replace(x.reference, '\s', '', 'g')) = v_ref
           AND (v_mode = 'upi' OR (abs(x.txn_date - v_date) <= 3 AND x.amount = v_amt)) LIMIT 1;
      END IF;
      IF v_other IS NOT NULL THEN
        RAISE EXCEPTION 'Payment %: % is already used on %. To split one payment over two bills, pick it from the Payment Inbox list.', n, v_ref, v_other USING ERRCODE = '23505';
      END IF;
      -- DBL-0292: UPI and card are saved only against a payment that is in the Payment Inbox.
      v_pid := public._branch_desk_find_payment(v_mode, v_ref, v_date, v_amt);
      IF v_pid IS NULL THEN
        RAISE EXCEPTION 'Payment %: % is not in the Payment Inbox yet, so it cannot be saved. Pick the payment from the list, or save it after it arrives.', n, v_ref USING ERRCODE = '23514'; END IF;
      v_left := public._branch_desk_payment_left(v_pid);
      IF abs(v_left - v_amt) > 1 THEN
        RAISE EXCEPTION 'Payment %: % is a payment of ₹% in the Payment Inbox, not ₹%. Correct the amount, or pick it from the list to use a part of it.', n, v_ref, v_left, v_amt USING ERRCODE = '23514'; END IF;
    END IF;

    IF v_pid IS NOT NULL THEN
      SELECT * INTO p FROM public.payment_inbox_payments WHERE id = v_pid FOR UPDATE;
      IF p.id IS NULL OR v_mode NOT IN ('upi', 'card') OR (p.method = 'CARD') <> (v_mode = 'card') THEN
        RAISE EXCEPTION 'Payment %: this inbox payment does not fit the mode', n USING ERRCODE = '23514'; END IF;
      v_left := public._branch_desk_payment_left(v_pid);
      IF v_left IS NULL THEN RAISE EXCEPTION 'Payment %: this payment is already used elsewhere. Refresh the list.', n USING ERRCODE = '23514'; END IF;
      IF v_amt > v_left + 1 THEN RAISE EXCEPTION 'Payment %: only ₹% of this payment is left', n, v_left USING ERRCODE = '23514'; END IF;
      v_ref := upper(CASE WHEN v_mode = 'card' THEN COALESCE(NULLIF(btrim(p.auth_code), ''), p.reference_no) ELSE COALESCE(p.source_ref, p.reference_no) END);
      v_ref := COALESCE(v_ref, 'INBOX-' || left(p.id::text, 8));
      v_date := (p.received_at AT TIME ZONE 'Asia/Kolkata')::date;
    ELSE
      IF v_mode = 'cash' THEN v_ref := NULL; ELSIF v_ref IS NULL THEN RAISE EXCEPTION 'Payment %: enter the reference number', n USING ERRCODE = '23514'; END IF;
    END IF;
    IF v_date > public.accounts_today() THEN RAISE EXCEPTION 'Payment %: the date cannot be in the future', n USING ERRCODE = '23514'; END IF;

    INSERT INTO public.branch_desk_receipts (branch, bill_id, request_id, request_line, voucher_no, amount, payment_mode, reference, received_date, reg_number, job_card_number,
      customer_name, customer_mobile, remark, excess_reason, bill_amount_seen, payment_id, verified_at, verified_by, verified_how, captured_by, captured_by_name)
    VALUES (p_branch, bl.id, p_request_id, n, public._branch_desk_next_voucher(p_branch, v_mode, v_date), v_amt, v_mode, v_ref, v_date, v_reg, v_jc, v_name, v_mob,
      NULLIF(btrim(l ->> 'remark'), ''), v_reason, bl.amount, v_pid, CASE WHEN v_pid IS NOT NULL THEN now() END, CASE WHEN v_pid IS NOT NULL THEN v_actor END,
      CASE WHEN v_pid IS NOT NULL THEN 'picked' END, auth.uid(), v_actor) RETURNING id INTO v_id;
    v_ids := v_ids || v_id;
    PERFORM public._branch_desk_audit(v_id, 'capture', NULL, (SELECT to_jsonb(r) - 'request_id' FROM public.branch_desk_receipts r WHERE r.id = v_id));
  END LOOP;
  RETURN jsonb_build_object('receipt_ids', to_jsonb(v_ids), 'repeat', false);
END $$;

COMMIT;
