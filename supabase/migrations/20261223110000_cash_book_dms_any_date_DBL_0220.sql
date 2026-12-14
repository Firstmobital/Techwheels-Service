-- DBL-0220 — Cash Book DMS capture: show and capture DMS invoices of any date (up to 400 days back),
-- not only from the branch start date. Owner request 14 Dec 2026 (Shahpura: "show the whole month").
--
--   cash_book_dms_invoices   default period = current month (or the branch start, if earlier); p_from may go
--                            back up to 400 days. Captured invoices stay captured (one live capture per branch +
--                            invoice), so they never show as pending again.
--   cash_book_dms_capture    accepts any invoice in the last 400 days. The receipt is still dated the capture day.
--
-- Rollback: re-run the two function definitions from 20261223100000_cash_book_dms_capture_DBL_0219.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.cash_book_dms_invoices(
  p_branch text,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_from date;
  v_to date;
  v_q text;
  v jsonb;
BEGIN
  b := public.cash_book_require_view(p_branch);
  IF b.receipt_source <> 'dms_capture' THEN
    RAISE EXCEPTION 'branch % takes its receipts from Accounts, not from the DMS sheet', p_branch USING ERRCODE = '23514';
  END IF;
  -- Any invoice date up to a year back may be shown (DBL-0220); default = the current month, or the
  -- branch start if that is earlier. Captured invoices never come back as pending.
  v_from := GREATEST(COALESCE(p_from, LEAST(b.auto_post_from, date_trunc('month', public.cash_book_today())::date)),
                     public.cash_book_today() - 400);
  v_to := LEAST(COALESCE(p_to, public.cash_book_today()), public.cash_book_today());
  v_q := NULLIF(upper(regexp_replace(btrim(COALESCE(p_search, '')), '\s+', '', 'g')), '');

  WITH r AS (
    SELECT d.*, c.id AS capture_id, to_jsonb(c) AS capture,
           CASE
             WHEN c.id IS NOT NULL AND (d.is_cancelled OR d.invoice_amount <> c.invoice_amount) THEN 'flagged'
             WHEN c.id IS NOT NULL THEN 'captured'
             WHEN d.is_cancelled THEN 'cancelled'
             WHEN d.invoice_amount <= 0 THEN 'no_charge'
             ELSE 'pending'
           END AS state
      FROM public.cash_book_dms_rows(b.branch, v_from, v_to) d
      LEFT JOIN public.cash_book_dms_captures c
        ON c.branch = b.branch AND c.invoice_key = d.invoice_key AND c.status = 'captured'
  ), f AS (
    SELECT * FROM r
     WHERE (p_state IS NULL OR p_state = 'all' OR r.state = p_state)
       AND (v_q IS NULL
            OR r.invoice_key LIKE '%' || v_q || '%'
            OR COALESCE(r.vehicle_reg_no, '') LIKE '%' || v_q || '%'
            OR upper(COALESCE(r.job_card_number, '')) LIKE '%' || v_q || '%'
            OR upper(regexp_replace(COALESCE(r.customer_name, ''), '\s+', '', 'g')) LIKE '%' || v_q || '%')
  )
  SELECT jsonb_build_object(
    'branch', b.branch,
    'from', v_from,
    'to', v_to,
    'summary', (SELECT jsonb_build_object(
        'pending_count', count(*) FILTER (WHERE state = 'pending'),
        'pending_amount', COALESCE(sum(invoice_amount) FILTER (WHERE state = 'pending'), 0),
        'captured_count', count(*) FILTER (WHERE state = 'captured'),
        'flagged_count', count(*) FILTER (WHERE state = 'flagged'),
        'cancelled_count', count(*) FILTER (WHERE state = 'cancelled'),
        'no_charge_count', count(*) FILTER (WHERE state = 'no_charge'),
        'credit_amount', COALESCE(sum((capture ->> 'credit_amount')::numeric) FILTER (WHERE capture_id IS NOT NULL), 0),
        'invoice_count', count(*),
        'latest_invoice_date', max(invoice_date),
        'last_upload_at', max(uploaded_at)
      ) FROM r),
    'total', (SELECT count(*) FROM f),
    'rows', COALESCE((
      SELECT jsonb_agg(to_jsonb(x) - 'capture_id' ORDER BY x.invoice_date DESC, x.invoice_key DESC)
        FROM (SELECT * FROM f ORDER BY invoice_date DESC, invoice_key DESC
               LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500)) OFFSET GREATEST(COALESCE(p_offset, 0), 0)) x
    ), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_dms_capture(
  p_branch text,
  p_invoice_number text,
  p_cash numeric DEFAULT 0,
  p_upi numeric DEFAULT 0,
  p_card numeric DEFAULT 0,
  p_bank numeric DEFAULT 0,
  p_credit numeric DEFAULT 0,
  p_reference text DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  d record;
  v_key text;
  v_cash numeric(14,2) := round(COALESCE(p_cash, 0), 2);
  v_upi numeric(14,2) := round(COALESCE(p_upi, 0), 2);
  v_card numeric(14,2) := round(COALESCE(p_card, 0), 2);
  v_bank numeric(14,2) := round(COALESCE(p_bank, 0), 2);
  v_credit numeric(14,2) := round(COALESCE(p_credit, 0), 2);
  v_total numeric(14,2);
  v_ref text := NULLIF(btrim(COALESCE(p_reference, '')), '');
  v_voucher text;
  v_id bigint;
  v_entry bigint;
BEGIN
  b := public.cash_book_require_post(p_branch);
  IF b.receipt_source <> 'dms_capture' THEN
    RAISE EXCEPTION 'branch % takes its receipts from Accounts, not from the DMS sheet', p_branch USING ERRCODE = '23514';
  END IF;
  v_key := NULLIF(upper(btrim(COALESCE(p_invoice_number, ''))), '');
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'invoice number is required' USING ERRCODE = '23514';
  END IF;
  IF LEAST(v_cash, v_upi, v_card, v_bank, v_credit) < 0 THEN
    RAISE EXCEPTION 'amounts cannot be negative' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO d
    FROM public.cash_book_dms_rows(b.branch, public.cash_book_today() - 400, public.cash_book_today()) r
   WHERE r.invoice_key = v_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invoice % is not in the uploaded DMS sheet for % (last 400 days)', v_key, b.branch
      USING ERRCODE = 'P0002';
  END IF;
  IF d.is_cancelled THEN
    RAISE EXCEPTION 'invoice % is cancelled in DMS', d.invoice_number USING ERRCODE = '23514';
  END IF;
  IF d.invoice_amount <= 0 THEN
    RAISE EXCEPTION 'invoice % is a ₹0 invoice; nothing to capture', d.invoice_number USING ERRCODE = '23514';
  END IF;

  v_total := v_cash + v_upi + v_card + v_bank + v_credit;
  IF abs(v_total - d.invoice_amount) > 1 THEN
    RAISE EXCEPTION 'cash + UPI + card + bank + credit = %, but invoice % is % (difference allowed up to ₹1 for round-off)',
      v_total, d.invoice_number, d.invoice_amount USING ERRCODE = '23514';
  END IF;
  IF (v_upi + v_card + v_bank) > 0 AND v_ref IS NULL THEN
    RAISE EXCEPTION 'a reference (UPI transaction id, card approval code or UTR) is required for non-cash payments'
      USING ERRCODE = '23514';
  END IF;

  PERFORM public.cash_book_lock_branch(b.branch);
  IF EXISTS (SELECT 1 FROM public.cash_book_dms_captures
              WHERE branch = b.branch AND invoice_key = v_key AND status = 'captured') THEN
    RAISE EXCEPTION 'invoice % is already captured; void it first to capture again', d.invoice_number USING ERRCODE = '23505';
  END IF;

  IF v_cash > 0 THEN
    v_voucher := public.cash_book_next_voucher(b.branch, 'RCPT');
  END IF;

  INSERT INTO public.cash_book_dms_captures (
    branch, invoice_number, invoice_date, dms_row_id, job_card_number, customer_name, customer_mobile, vehicle_reg_no,
    invoice_amount, cash_amount, upi_amount, card_amount, bank_amount, credit_amount, reference, note,
    received_date, voucher_no, created_by, created_by_uid
  ) VALUES (
    b.branch, d.invoice_number, d.invoice_date, d.dms_row_id, d.job_card_number, d.customer_name, d.customer_mobile, d.vehicle_reg_no,
    d.invoice_amount, v_cash, v_upi, v_card, v_bank, v_credit, v_ref, NULLIF(btrim(COALESCE(p_note, '')), ''),
    public.cash_book_today(), v_voucher, public.cash_book_actor_label(), auth.uid()
  ) RETURNING id INTO v_id;

  PERFORM public.cash_book_sync_dms_capture(v_id);
  SELECT id INTO v_entry FROM public.cash_book_entries
   WHERE source_table = 'cash_book_dms_captures' AND source_id = v_id AND reverses_entry_id IS NULL;

  PERFORM public.cash_book_audit('cash_book_dms_captured', v_id::text,
    jsonb_build_object('branch', b.branch, 'invoice_number', d.invoice_number, 'invoice_amount', d.invoice_amount,
                       'cash', v_cash, 'upi', v_upi, 'card', v_card, 'bank', v_bank, 'credit', v_credit,
                       'voucher_no', v_voucher, 'entry_id', v_entry));

  RETURN (SELECT to_jsonb(c) || jsonb_build_object('entry_id', v_entry, 'cash_in_hand', public.cash_book_cash_in_hand(b.branch))
            FROM public.cash_book_dms_captures c WHERE c.id = v_id);
END;
$$;

REVOKE ALL ON FUNCTION public.cash_book_dms_invoices(text, date, date, text, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cash_book_dms_invoices(text, date, date, text, text, integer, integer) TO authenticated;
REVOKE ALL ON FUNCTION public.cash_book_dms_capture(text, text, numeric, numeric, numeric, numeric, numeric, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cash_book_dms_capture(text, text, numeric, numeric, numeric, numeric, numeric, text, text) TO authenticated;

COMMIT;
