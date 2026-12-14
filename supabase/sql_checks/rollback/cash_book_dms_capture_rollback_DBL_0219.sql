-- DBL-0219 rollback: remove DMS capture from the cash book.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
--
-- Refuses to run once any DMS capture exists: captures and their cash book receipts are accounting
-- history (the cash book is append-only). In that case keep DBL-0219 and set the branch back with
-- cash_book_set_receipt_source only if it has no automatic receipts.
--
-- Restores cash_book_sync_source (accounts desk v2 body) and cash_book_context (DBL-0200 body).

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.cash_book_dms_captures) THEN
    RAISE EXCEPTION 'DBL-0219 rollback refused: DMS captures exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_book_entries WHERE source_table = 'cash_book_dms_captures') THEN
    RAISE EXCEPTION 'DBL-0219 rollback refused: cash book entries from DMS captures exist';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.cash_book_dms_invoices(text, date, date, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.cash_book_dms_capture(text, text, numeric, numeric, numeric, numeric, numeric, text, text);
DROP FUNCTION IF EXISTS public.cash_book_dms_void_capture(bigint, text);
DROP FUNCTION IF EXISTS public.cash_book_set_receipt_source(text, text);
DROP FUNCTION IF EXISTS public.cash_book_sync_dms_capture(bigint);
DROP FUNCTION IF EXISTS public.cash_book_dms_rows(text, date, date);
DROP TABLE IF EXISTS public.cash_book_dms_captures;
DROP FUNCTION IF EXISTS public.cash_book_dms_captures_guard();

ALTER TABLE public.cash_book_entries DROP CONSTRAINT IF EXISTS cash_book_entries_source_table_check;
ALTER TABLE public.cash_book_entries ADD CONSTRAINT cash_book_entries_source_table_check CHECK (
  source_table IS NULL OR source_table IN ('accounts_mechanical_payment_lines', 'bodyshop_settlement_lines')
);

CREATE OR REPLACE FUNCTION public.cash_book_sync_source(p_table text, p_id bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  d_found      boolean := false;
  d_branch     text;
  d_date       date;
  d_amount     numeric(14,2);
  d_voucher    text;
  d_party      text;
  d_reg        text;
  d_jc         text;
  d_invoice    text;
  d_reference  text;
  d_narration  text;
  d_actor      text;
  v_rev_date   date;
  v_mode       text;
  v_loc        text;
  v_voided     boolean := false;
  b            public.cash_book_branches%ROWTYPE;
  live         public.cash_book_entries%ROWTYPE;
  r            record;
BEGIN
  IF p_table = 'accounts_mechanical_payment_lines' THEN
    SELECT l.amount, l.payment_mode, l.payment_received_date, l.voucher_no, l.reference, l.posted_by, l.voided_at,
           NULLIF(btrim(inv.jc_number), '') AS inv_jc, NULLIF(btrim(inv.invoice_number), '') AS inv_no,
           e.owner_name, e.reg_number, e.branch, e.location, e.jc_number AS sre_jc
      INTO r
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.accounts_mechanical_invoices inv ON inv.id = l.mechanical_invoice_id
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
     WHERE l.id = p_id;
    IF FOUND THEN
      v_mode := lower(btrim(COALESCE(r.payment_mode, '')));
      v_loc := COALESCE(NULLIF(btrim(r.branch), ''), r.location);
      v_voided := r.voided_at IS NOT NULL;
      IF v_mode = 'cash' AND NOT v_voided THEN
        d_found := true;
        d_date := r.payment_received_date;
        d_amount := r.amount;
        d_voucher := r.voucher_no;
        d_party := NULLIF(btrim(r.owner_name), '');
        d_reg := public.cash_book_normalize_reg(r.reg_number);
        d_jc := COALESCE(r.inv_jc, NULLIF(btrim(r.sre_jc), ''));
        d_invoice := r.inv_no;
        d_reference := NULLIF(btrim(r.reference), '');
        d_actor := r.posted_by;
        d_narration := 'Mechanical invoice ' || COALESCE(d_invoice, '—') || ' · ' || COALESCE(d_jc, '—');
      END IF;
    END IF;

  ELSIF p_table = 'bodyshop_settlement_lines' THEN
    SELECT l.amount, l.payment_mode, l.txn_date, l.voucher_no, l.reference, l.actor_email,
           l.line_type, l.party, l.is_reversed,
           (SELECT min(x.txn_date) FROM public.bodyshop_settlement_lines x WHERE x.reverses_line_id = l.id) AS reversal_date,
           rc.job_card_no, rc.customer_name, rc.reg_number, rc.branch,
           NULLIF(btrim(s.invoice_number), '') AS inv_no
      INTO r
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards rc ON rc.id = l.repair_card_id
      LEFT JOIN public.bodyshop_settlements s ON s.id = l.settlement_id
     WHERE l.id = p_id;
    IF FOUND THEN
      v_mode := lower(btrim(COALESCE(r.payment_mode, '')));
      v_loc := r.branch;
      v_rev_date := r.reversal_date;
      IF r.line_type = 'receipt' AND r.party = 'customer' AND v_mode = 'cash'
         AND NOT r.is_reversed AND r.reversal_date IS NULL THEN
        d_found := true;
        d_date := r.txn_date;
        d_amount := r.amount;
        d_voucher := r.voucher_no;
        d_party := NULLIF(btrim(r.customer_name), '');
        d_reg := public.cash_book_normalize_reg(r.reg_number);
        d_jc := NULLIF(btrim(r.job_card_no), '');
        d_invoice := r.inv_no;
        d_reference := NULLIF(btrim(r.reference), '');
        d_actor := r.actor_email;
        d_narration := 'Bodyshop invoice ' || COALESCE(d_invoice, '—') || ' · ' || COALESCE(d_jc, '—');
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported cash book source %', p_table USING ERRCODE = '22023';
  END IF;

  IF d_found THEN
    d_branch := public.cash_book_branch_for(v_loc);
    IF d_branch IS NULL THEN
      d_found := false;
    ELSE
      SELECT * INTO b FROM public.cash_book_branches WHERE branch = d_branch;
      IF d_date IS NULL OR d_date < b.auto_post_from THEN
        d_found := false;
      END IF;
    END IF;
  END IF;

  IF d_reg IS NOT NULL AND d_reg !~ '^[A-Z0-9]{6,12}$' THEN
    d_reg := NULL;
  END IF;

  SELECT * INTO live
    FROM public.cash_book_entries
   WHERE source_table = p_table AND source_id = p_id
     AND status = 'posted' AND reverses_entry_id IS NULL
   FOR UPDATE;

  IF NOT d_found AND live.id IS NULL THEN
    RETURN 'noop';
  END IF;

  IF NOT d_found THEN
    PERFORM public.cash_book_make_reversal(
      live.id,
      COALESCE(v_rev_date, public.cash_book_today()),
      CASE WHEN v_rev_date IS NOT NULL THEN 'reversed in Accounts'
           WHEN v_voided THEN 'receipt voided in Accounts'
           WHEN v_mode IS NULL THEN 'receipt deleted in Accounts'
           ELSE 'receipt changed in Accounts' END,
      'system'
    );
    RETURN 'reversed';
  END IF;

  IF live.id IS NOT NULL THEN
    IF live.cash_in = d_amount AND live.entry_date = d_date AND live.branch = d_branch THEN
      IF live.voucher_no IS NULL AND d_voucher IS NOT NULL THEN
        PERFORM public.cash_book_internal_fill_voucher(live.id, d_voucher);
        RETURN 'voucher_filled';
      END IF;
      RETURN 'noop';
    END IF;
    PERFORM public.cash_book_make_reversal(live.id, public.cash_book_today(), 'receipt edited in Accounts', 'system');
  END IF;

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, account_name, party_name,
    vehicle_reg_no, vehicle_in_master, source_table, source_id, jc_number, invoice_number,
    cash_in, cash_out, narration, reference, created_by, created_by_uid
  ) VALUES (
    d_branch, d_date, 'RCPT', d_voucher, 'auto', COALESCE(d_party, 'Customer'), d_party,
    d_reg, (d_reg IS NOT NULL AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.reg_number = d_reg)),
    p_table, p_id, d_jc, d_invoice,
    d_amount, 0, d_narration, d_reference, COALESCE(NULLIF(btrim(d_actor), ''), 'system'), auth.uid()
  );

  RETURN CASE WHEN live.id IS NULL THEN 'posted' ELSE 'reposted' END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cash_book_context()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT jsonb_build_object(
    'today', public.cash_book_today(),
    'is_admin', public.is_admin(),
    'can_view', public.has_module_view('cash_book'),
    'branches', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'branch', b.branch,
               'opening_balance', b.opening_balance,
               'opening_date', b.opening_date,
               'auto_post_from', b.auto_post_from,
               'holding_limit', b.holding_limit,
               'default_bank_account', b.default_bank_account,
               'is_active', b.is_active,
               'cash_in_hand', public.cash_book_cash_in_hand(b.branch),
               'can_post', public.cash_book_can_post(b.branch),
               'entry_count', (SELECT count(*) FROM public.cash_book_entries e WHERE e.branch = b.branch)
                              + (SELECT count(*) FROM public.cash_book_import_batches ib WHERE ib.branch = b.branch),
               'voucher_series', (
                 SELECT jsonb_agg(jsonb_build_object(
                          'voucher_type', s.voucher_type, 'prefix', s.prefix, 'next_no', s.next_no,
                          'pad_width', s.pad_width,
                          'next_voucher', public.cash_book_format_voucher(s.prefix, s.next_no, s.pad_width),
                          'max_used', public.cash_book_max_used_voucher_no(s.branch, s.prefix))
                          ORDER BY s.voucher_type)
                   FROM public.cash_book_voucher_series s WHERE s.branch = b.branch)
             ) ORDER BY b.branch)
        FROM public.cash_book_branches b
       WHERE public.has_module_view('cash_book')
         AND (b.branch IN (SELECT public.cash_book_user_branches())
              OR (public.is_admin()))
    ), '[]'::jsonb),
    'heads', COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.sort_order, h.name) FROM public.cash_book_heads h
                        WHERE public.has_module_view('cash_book')), '[]'::jsonb),
    'sources', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.sort_order, s.name) FROM public.cash_receipt_sources s
                          WHERE public.has_module_view('cash_book')), '[]'::jsonb)
  )
$$;

ALTER TABLE public.cash_book_branches DROP CONSTRAINT IF EXISTS cash_book_branches_receipt_source_check;
ALTER TABLE public.cash_book_branches DROP COLUMN IF EXISTS receipt_source;

COMMIT;
