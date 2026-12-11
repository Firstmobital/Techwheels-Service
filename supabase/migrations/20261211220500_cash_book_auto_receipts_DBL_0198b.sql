-- DBL-0198b — Cash Book: automatic cash receipts from Accounts.
--
-- One reconciler, cash_book_sync_source(source_table, source_id), works out what the cash book
-- SHOULD hold for an Accounts payment line and makes the live entry match:
--   desired none,  live none  → nothing
--   desired none,  live entry → reversal entry (line deleted / mode no longer cash / bodyshop reversal)
--   desired entry, live none  → post receipt
--   both, amount/date/branch differ → reverse old + post new
--   both, same → only back-fill a voucher number Accounts assigned later
-- Triggers on accounts_mechanical_payment_lines and bodyshop_settlement_lines call it, and the
-- backfill RPC loops it, so every path is idempotent (unique live entry per source line).
--
-- Posting rules
--   Mechanical: payment_mode = 'cash'.
--   Bodyshop:   line_type = 'receipt', party = 'customer', payment_mode = 'cash', not reversed.
--   Both:       branch configured in cash_book_branches and receipt date >= auto_post_from.
--   UPI / card / bank / cheque / other / NULL mode never post.

BEGIN;

-- Reversal entry for p_entry_id (shared by auto sync and cash_book_reverse_entry).
CREATE OR REPLACE FUNCTION public.cash_book_make_reversal(
  p_entry_id bigint,
  p_date date,
  p_reason text,
  p_actor text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  o public.cash_book_entries%ROWTYPE;
  v_id bigint;
BEGIN
  SELECT * INTO o FROM public.cash_book_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book entry % not found', p_entry_id USING ERRCODE = 'P0002';
  END IF;
  IF o.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'entry % is itself a reversal', p_entry_id USING ERRCODE = '23514';
  END IF;
  IF o.status <> 'posted' THEN
    RAISE EXCEPTION 'entry % is already reversed', p_entry_id USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, head_id, account_name, party_name,
    party_mobile, vehicle_reg_no, vehicle_in_master, employee_code, staff_payment_type, salary_month,
    advance_recovered, payroll_advance_id, receipt_source_id, source_table, source_id, jc_number,
    invoice_number, bank_account, cash_in, cash_out, narration, reference, status, reverses_entry_id,
    reversal_reason, created_by, created_by_uid
  ) VALUES (
    o.branch, GREATEST(COALESCE(p_date, public.cash_book_today()), o.entry_date), o.voucher_type, o.voucher_no,
    o.entry_kind, o.head_id, o.account_name, o.party_name,
    o.party_mobile, o.vehicle_reg_no, o.vehicle_in_master, o.employee_code, o.staff_payment_type, o.salary_month,
    o.advance_recovered, o.payroll_advance_id, o.receipt_source_id, o.source_table, o.source_id, o.jc_number,
    o.invoice_number, o.bank_account, o.cash_out, o.cash_in,
    'Reversal of ' || COALESCE(o.voucher_no, '#' || o.id) || COALESCE(' · ' || NULLIF(btrim(p_reason), ''), ''),
    o.reference, 'posted', o.id,
    NULLIF(btrim(p_reason), ''), COALESCE(p_actor, public.cash_book_actor_label()), auth.uid()
  )
  RETURNING id INTO v_id;

  PERFORM public.cash_book_internal_mark_reversed(o.id);
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cash_book_make_reversal(bigint, date, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.cash_book_sync_source(p_table text, p_id bigint)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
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
  b            public.cash_book_branches%ROWTYPE;
  live         public.cash_book_entries%ROWTYPE;
  r            record;
BEGIN
  IF p_table = 'accounts_mechanical_payment_lines' THEN
    SELECT l.amount, l.payment_mode, l.payment_received_date, l.voucher_no, l.reference, l.posted_by,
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
      IF v_mode = 'cash' THEN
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

  -- Branch + cut-over gate.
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
$$;

REVOKE ALL ON FUNCTION public.cash_book_sync_source(text, bigint) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.cash_book_sync_source(text, bigint) IS
  'DBL-0198b: reconcile the cash book with one Accounts payment line (mechanical or bodyshop). Idempotent; called by triggers and by the backfill.';

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_trg_mechanical_line()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.cash_book_sync_source('accounts_mechanical_payment_lines', OLD.id);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.payment_mode IS NOT DISTINCT FROM OLD.payment_mode
     AND NEW.payment_received_date IS NOT DISTINCT FROM OLD.payment_received_date
     AND NEW.voucher_no IS NOT DISTINCT FROM OLD.voucher_no THEN
    RETURN NEW; -- remark / reference-only edits do not touch the cash book
  END IF;
  PERFORM public.cash_book_sync_source('accounts_mechanical_payment_lines', NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cash_book_mechanical_line ON public.accounts_mechanical_payment_lines;
CREATE TRIGGER trg_cash_book_mechanical_line
  AFTER INSERT OR UPDATE OR DELETE ON public.accounts_mechanical_payment_lines
  FOR EACH ROW EXECUTE FUNCTION public.cash_book_trg_mechanical_line();

CREATE OR REPLACE FUNCTION public.cash_book_trg_bodyshop_line()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NEW.party IS DISTINCT FROM 'customer' THEN
    RETURN NEW;
  END IF;
  IF NEW.line_type = 'reversal' THEN
    IF NEW.reverses_line_id IS NOT NULL THEN
      PERFORM public.cash_book_sync_source('bodyshop_settlement_lines', NEW.reverses_line_id);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.line_type <> 'receipt' THEN
    RETURN NEW;
  END IF;
  PERFORM public.cash_book_sync_source('bodyshop_settlement_lines', NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cash_book_bodyshop_line ON public.bodyshop_settlement_lines;
CREATE TRIGGER trg_cash_book_bodyshop_line
  AFTER INSERT OR UPDATE ON public.bodyshop_settlement_lines
  FOR EACH ROW EXECUTE FUNCTION public.cash_book_trg_bodyshop_line();

-- ---------------------------------------------------------------------------
-- One-time backfill (admin): dry run first.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_backfill_auto_receipts(
  p_branch text,
  p_from date DEFAULT NULL,
  p_dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_from date;
  v_result jsonb;
  c record;
  v_action text;
  v_counts jsonb := '{}'::jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: cash book backfill requires admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO b FROM public.cash_book_branches WHERE branch = p_branch;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book branch % not found', p_branch USING ERRCODE = 'P0002';
  END IF;
  v_from := COALESCE(p_from, b.auto_post_from);
  IF v_from < b.auto_post_from THEN
    RAISE EXCEPTION 'start date % is before the cut-over % (earlier months come from the Tally import)', v_from, b.auto_post_from
      USING ERRCODE = '23514';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _cb_backfill (src text, id bigint, amount numeric, posted boolean) ON COMMIT DROP;
  TRUNCATE _cb_backfill;

  INSERT INTO _cb_backfill
  SELECT 'accounts_mechanical_payment_lines', l.id, l.amount,
         EXISTS (SELECT 1 FROM public.cash_book_entries x
                  WHERE x.source_table = 'accounts_mechanical_payment_lines' AND x.source_id = l.id
                    AND x.status = 'posted' AND x.reverses_entry_id IS NULL)
    FROM public.accounts_mechanical_payment_lines l
    JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
   WHERE l.payment_mode = 'cash'
     AND l.payment_received_date >= v_from
     AND public.cash_book_branch_for(COALESCE(NULLIF(btrim(e.branch), ''), e.location)) = p_branch;

  INSERT INTO _cb_backfill
  SELECT 'bodyshop_settlement_lines', l.id, l.amount,
         EXISTS (SELECT 1 FROM public.cash_book_entries x
                  WHERE x.source_table = 'bodyshop_settlement_lines' AND x.source_id = l.id
                    AND x.status = 'posted' AND x.reverses_entry_id IS NULL)
    FROM public.bodyshop_settlement_lines l
    JOIN public.bodyshop_repair_cards rc ON rc.id = l.repair_card_id
   WHERE l.line_type = 'receipt' AND l.party = 'customer' AND l.payment_mode = 'cash'
     AND NOT l.is_reversed
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines x WHERE x.reverses_line_id = l.id)
     AND l.txn_date >= v_from
     AND public.cash_book_branch_for(rc.branch) = p_branch;

  SELECT jsonb_build_object(
    'branch', p_branch,
    'from', v_from,
    'dry_run', p_dry_run,
    'mechanical_count', count(*) FILTER (WHERE src = 'accounts_mechanical_payment_lines'),
    'mechanical_amount', COALESCE(sum(amount) FILTER (WHERE src = 'accounts_mechanical_payment_lines'), 0),
    'bodyshop_count', count(*) FILTER (WHERE src = 'bodyshop_settlement_lines'),
    'bodyshop_amount', COALESCE(sum(amount) FILTER (WHERE src = 'bodyshop_settlement_lines'), 0),
    'total_count', count(*),
    'total_amount', COALESCE(sum(amount), 0),
    'already_posted_count', count(*) FILTER (WHERE posted),
    'to_post_count', count(*) FILTER (WHERE NOT posted),
    'to_post_amount', COALESCE(sum(amount) FILTER (WHERE NOT posted), 0)
  ) INTO v_result
  FROM _cb_backfill;

  IF p_dry_run THEN
    RETURN v_result;
  END IF;

  FOR c IN SELECT src, id FROM _cb_backfill ORDER BY src, id LOOP
    v_action := public.cash_book_sync_source(c.src, c.id);
    v_counts := jsonb_set(v_counts, ARRAY[v_action], to_jsonb(COALESCE((v_counts ->> v_action)::int, 0) + 1));
  END LOOP;

  v_result := v_result || jsonb_build_object('actions', v_counts,
                                             'cash_in_hand', public.cash_book_cash_in_hand(p_branch));
  PERFORM public.cash_book_audit('cash_book_backfill', p_branch, v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.cash_book_backfill_auto_receipts(text, date, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cash_book_backfill_auto_receipts(text, date, boolean) TO authenticated;

COMMIT;
