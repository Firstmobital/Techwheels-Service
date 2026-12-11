-- DBL-0197d — Cash Book RPCs (web /cash-book).
--
-- Write RPCs validate everything server-side, take a per-branch advisory lock, number vouchers from
-- cash_book_voucher_series under a row lock and write audit_logs:
--   cash_book_post_receipt        other cash receipt (RCPT); staff advance return reduces advances
--   cash_book_post_payment        expense / vendor payment (PYMT), today only, ≤ cash in hand
--   cash_book_post_staff_payment  salary / advance / allowance (PYMT), today only, ≤ cash in hand
--   cash_book_post_deposit        bank deposit (CNTR), today only, ≤ cash in hand
--   cash_book_reverse_entry       admin only; append a reversal
--   cash_book_import_tally        admin only; load a Tally cash ledger period (dry run first)
--   cash_book_save_*              admin masters / branch settings / voucher series
-- Read RPCs back the home, ledger, day book, heads, staff and vehicle screens.

BEGIN;

-- ---------------------------------------------------------------------------
-- Small shared validators
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_require_post(p_branch text)
RETURNS public.cash_book_branches
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO b FROM public.cash_book_branches WHERE branch = p_branch AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book branch % not found', p_branch USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.cash_book_can_post(p_branch) THEN
    RAISE EXCEPTION 'permission denied: cash book modify for %', p_branch USING ERRCODE = '42501';
  END IF;
  RETURN b;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_require_view(p_branch text)
RETURNS public.cash_book_branches
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
BEGIN
  SELECT * INTO b FROM public.cash_book_branches WHERE branch = p_branch;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book branch % not found', p_branch USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.cash_book_can_view(p_branch) THEN
    RAISE EXCEPTION 'permission denied: cash book view for %', p_branch USING ERRCODE = '42501';
  END IF;
  RETURN b;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_require_amount(p_amount numeric)
RETURNS numeric
LANGUAGE plpgsql IMMUTABLE
AS $$
BEGIN
  IF p_amount IS NULL OR round(p_amount, 2) <= 0 THEN
    RAISE EXCEPTION 'amount must be greater than 0' USING ERRCODE = '23514';
  END IF;
  IF round(p_amount, 2) > 10000000 THEN
    RAISE EXCEPTION 'amount is too large' USING ERRCODE = '23514';
  END IF;
  RETURN round(p_amount, 2);
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_require_text(p_value text, p_label text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE
AS $$
BEGIN
  IF NULLIF(btrim(COALESCE(p_value, '')), '') IS NULL THEN
    RAISE EXCEPTION '% is required', p_label USING ERRCODE = '23514';
  END IF;
  RETURN btrim(p_value);
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_require_reg(p_reg text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
  v text := public.cash_book_normalize_reg(p_reg);
BEGIN
  IF v IS NULL THEN
    RAISE EXCEPTION 'vehicle registration number is required' USING ERRCODE = '23514';
  END IF;
  IF NOT public.cash_book_reg_is_valid(v) THEN
    RAISE EXCEPTION 'invalid vehicle registration number % (e.g. RJ60CD2307 or 26BH6041F)', v USING ERRCODE = '23514';
  END IF;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_check_cash(p_branch text, p_amount numeric)
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_cash numeric;
BEGIN
  PERFORM public.cash_book_lock_branch(p_branch);
  v_cash := public.cash_book_cash_in_hand(p_branch);
  IF p_amount > v_cash THEN
    RAISE EXCEPTION 'amount % is more than cash in hand % at %', p_amount, v_cash, p_branch USING ERRCODE = '23514';
  END IF;
  RETURN v_cash;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_entry_json(p_id bigint)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT to_jsonb(e) || jsonb_build_object(
           'head_name', h.name,
           'receipt_source_name', rs.name,
           'employee_name', em.employee_name,
           'cash_in_hand', public.cash_book_cash_in_hand(e.branch)
         )
    FROM public.cash_book_entries e
    LEFT JOIN public.cash_book_heads h ON h.id = e.head_id
    LEFT JOIN public.cash_receipt_sources rs ON rs.id = e.receipt_source_id
    LEFT JOIN public.employee_master em ON em.employee_code = e.employee_code
   WHERE e.id = p_id
$$;

REVOKE ALL ON FUNCTION public.cash_book_require_post(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_book_require_view(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_book_check_cash(text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cash_book_entry_json(bigint) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Other cash receipt
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_post_receipt(
  p_branch text,
  p_source_id bigint,
  p_received_from text,
  p_mobile text,
  p_purpose text,
  p_amount numeric,
  p_entry_date date,
  p_vehicle_reg text DEFAULT NULL,
  p_employee_code text DEFAULT NULL,
  p_reference text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  src public.cash_receipt_sources%ROWTYPE;
  v_amount numeric;
  v_from text;
  v_mobile text;
  v_purpose text;
  v_reg text;
  v_emp public.employee_master%ROWTYPE;
  v_voucher text;
  v_id bigint;
BEGIN
  b := public.cash_book_require_post(p_branch);

  SELECT * INTO src FROM public.cash_receipt_sources WHERE id = p_source_id AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source of cash is required' USING ERRCODE = '23514';
  END IF;

  v_amount := public.cash_book_require_amount(p_amount);
  v_from := public.cash_book_require_text(p_received_from, 'received from');
  v_purpose := public.cash_book_require_text(p_purpose, 'purpose / details');
  v_mobile := public.cash_book_normalize_mobile(p_mobile);
  IF v_mobile IS NULL THEN
    RAISE EXCEPTION 'a valid 10-digit mobile number is required' USING ERRCODE = '23514';
  END IF;

  IF p_entry_date IS NULL THEN
    RAISE EXCEPTION 'date is required' USING ERRCODE = '23514';
  END IF;
  IF p_entry_date > public.cash_book_today() THEN
    RAISE EXCEPTION 'date cannot be in the future' USING ERRCODE = '23514';
  END IF;
  IF p_entry_date < b.auto_post_from THEN
    RAISE EXCEPTION 'date is before the cash book start (%)', b.auto_post_from USING ERRCODE = '23514';
  END IF;

  IF src.needs_vehicle THEN
    v_reg := public.cash_book_require_reg(p_vehicle_reg);
  ELSIF NULLIF(btrim(COALESCE(p_vehicle_reg, '')), '') IS NOT NULL THEN
    v_reg := public.cash_book_require_reg(p_vehicle_reg);
  END IF;

  IF src.needs_staff THEN
    SELECT * INTO v_emp FROM public.employee_master
     WHERE upper(btrim(employee_code)) = upper(btrim(COALESCE(p_employee_code, '')));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'staff member is required for %', src.name USING ERRCODE = '23514';
    END IF;
    IF v_amount > public.cash_book_employee_outstanding(v_emp.employee_code) THEN
      RAISE EXCEPTION 'amount % exceeds % outstanding advance %', v_amount, v_emp.employee_name,
        public.cash_book_employee_outstanding(v_emp.employee_code) USING ERRCODE = '23514';
    END IF;
  END IF;

  PERFORM public.cash_book_lock_branch(p_branch);
  v_voucher := public.cash_book_next_voucher(p_branch, 'RCPT');

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, account_name, party_name, party_mobile,
    vehicle_reg_no, vehicle_in_master, employee_code, staff_payment_type, receipt_source_id,
    cash_in, cash_out, narration, reference, created_by, created_by_uid
  ) VALUES (
    p_branch, p_entry_date, 'RCPT', v_voucher, 'manual', src.name, v_from, v_mobile,
    v_reg, (v_reg IS NOT NULL AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.reg_number = v_reg)),
    v_emp.employee_code, CASE WHEN src.needs_staff THEN 'advance_return' END, src.id,
    v_amount, 0, v_purpose, NULLIF(btrim(COALESCE(p_reference, '')), ''), public.cash_book_actor_label(), auth.uid()
  ) RETURNING id INTO v_id;

  IF src.needs_staff THEN
    PERFORM public.cash_book_apply_cash_return(v_id, v_emp.employee_code, v_amount);
  END IF;

  PERFORM public.cash_book_audit('cash_book_receipt_posted', v_id::text,
    jsonb_build_object('branch', p_branch, 'voucher_no', v_voucher, 'amount', v_amount, 'source', src.name,
                       'employee_code', v_emp.employee_code, 'vehicle', v_reg));
  RETURN public.cash_book_entry_json(v_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- Expense / payment (today only, ≤ cash in hand)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_post_payment(
  p_branch text,
  p_head_id bigint,
  p_paid_to text,
  p_narration text,
  p_amount numeric,
  p_for_vehicle boolean DEFAULT false,
  p_vehicle_reg text DEFAULT NULL,
  p_reference text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  h public.cash_book_heads%ROWTYPE;
  v_amount numeric;
  v_paid_to text;
  v_narr text;
  v_reg text;
  v_voucher text;
  v_id bigint;
BEGIN
  b := public.cash_book_require_post(p_branch);
  SELECT * INTO h FROM public.cash_book_heads WHERE id = p_head_id AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'expense head is required' USING ERRCODE = '23514';
  END IF;
  IF h.kind = 'salary' THEN
    RAISE EXCEPTION 'use Salary / staff advance for payments to staff' USING ERRCODE = '23514';
  END IF;

  v_amount := public.cash_book_require_amount(p_amount);
  v_paid_to := public.cash_book_require_text(p_paid_to, 'paid to');
  v_narr := public.cash_book_require_text(p_narration, 'narration');

  IF h.is_vehicle_related OR COALESCE(p_for_vehicle, false) THEN
    v_reg := public.cash_book_require_reg(p_vehicle_reg);
  ELSIF NULLIF(btrim(COALESCE(p_vehicle_reg, '')), '') IS NOT NULL THEN
    v_reg := public.cash_book_require_reg(p_vehicle_reg);
  END IF;

  PERFORM public.cash_book_check_cash(p_branch, v_amount);
  v_voucher := public.cash_book_next_voucher(p_branch, 'PYMT');

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, head_id, account_name, party_name,
    vehicle_reg_no, vehicle_in_master, cash_in, cash_out, narration, reference, created_by, created_by_uid
  ) VALUES (
    p_branch, public.cash_book_today(), 'PYMT', v_voucher, 'manual', h.id, h.name, v_paid_to,
    v_reg, (v_reg IS NOT NULL AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.reg_number = v_reg)),
    0, v_amount, v_narr, NULLIF(btrim(COALESCE(p_reference, '')), ''), public.cash_book_actor_label(), auth.uid()
  ) RETURNING id INTO v_id;

  PERFORM public.cash_book_audit('cash_book_payment_posted', v_id::text,
    jsonb_build_object('branch', p_branch, 'voucher_no', v_voucher, 'amount', v_amount, 'head', h.name, 'vehicle', v_reg));
  RETURN public.cash_book_entry_json(v_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- Salary / staff advance / allowance (today only, ≤ cash in hand)
-- p_schedule (advance only): [{"month":"2027-01-01","amount":5000}, ...] summing to p_amount.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_post_staff_payment(
  p_branch text,
  p_employee_code text,
  p_payment_type text,
  p_amount numeric,
  p_narration text DEFAULT NULL,
  p_salary_month date DEFAULT NULL,
  p_recover_amount numeric DEFAULT 0,
  p_schedule jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  h public.cash_book_heads%ROWTYPE;
  emp public.employee_master%ROWTYPE;
  v_type text := lower(btrim(COALESCE(p_payment_type, '')));
  v_amount numeric;
  v_recover numeric := round(COALESCE(p_recover_amount, 0), 2);
  v_month date;
  v_today date := public.cash_book_today();
  v_narr text;
  v_voucher text;
  v_id bigint;
  v_adv bigint;
  v_sched_total numeric := 0;
  v_sched_count integer := 0;
  s record;
BEGIN
  b := public.cash_book_require_post(p_branch);
  SELECT * INTO h FROM public.cash_book_heads WHERE kind = 'salary' AND is_active LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SALARY & STAFF ADVANCE head is missing or inactive' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO emp FROM public.employee_master
   WHERE upper(btrim(employee_code)) = upper(btrim(COALESCE(p_employee_code, '')));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'staff member is required' USING ERRCODE = '23514';
  END IF;
  IF v_type NOT IN ('advance', 'salary', 'allowance') THEN
    RAISE EXCEPTION 'payment type must be advance, salary or allowance' USING ERRCODE = '23514';
  END IF;

  v_amount := public.cash_book_require_amount(p_amount);
  v_narr := NULLIF(btrim(COALESCE(p_narration, '')), '');

  IF v_type = 'salary' THEN
    IF p_salary_month IS NULL THEN
      RAISE EXCEPTION 'salary month is required' USING ERRCODE = '23514';
    END IF;
    v_month := date_trunc('month', p_salary_month)::date;
    IF v_month > date_trunc('month', v_today)::date THEN
      RAISE EXCEPTION 'salary month cannot be in the future' USING ERRCODE = '23514';
    END IF;
    IF v_recover < 0 THEN
      RAISE EXCEPTION 'recovery cannot be negative' USING ERRCODE = '23514';
    END IF;
    IF v_recover > public.cash_book_employee_outstanding(emp.employee_code) THEN
      RAISE EXCEPTION 'recovery % exceeds outstanding advance %', v_recover,
        public.cash_book_employee_outstanding(emp.employee_code) USING ERRCODE = '23514';
    END IF;
    IF v_recover > 0 AND public.payroll_is_month_finalized(v_month) THEN
      RAISE EXCEPTION 'payroll for % is finalized; its advance deduction is already applied by payroll', to_char(v_month, 'Mon YYYY')
        USING ERRCODE = '23514';
    END IF;
  ELSE
    v_recover := 0;
  END IF;

  IF v_type = 'allowance' AND v_narr IS NULL THEN
    RAISE EXCEPTION 'narration is required for an allowance (e.g. night shift date)' USING ERRCODE = '23514';
  END IF;

  IF v_type = 'advance' THEN
    IF p_schedule IS NULL OR jsonb_typeof(p_schedule) <> 'array' OR jsonb_array_length(p_schedule) = 0 THEN
      RAISE EXCEPTION 'recovery plan is required for an advance' USING ERRCODE = '23514';
    END IF;
    FOR s IN
      SELECT date_trunc('month', (x ->> 'month')::date)::date AS m, round((x ->> 'amount')::numeric, 2) AS amt
        FROM jsonb_array_elements(p_schedule) x
    LOOP
      IF s.m IS NULL OR s.amt IS NULL OR s.amt <= 0 THEN
        RAISE EXCEPTION 'each recovery month needs a month and an amount > 0' USING ERRCODE = '23514';
      END IF;
      IF s.m < date_trunc('month', v_today)::date THEN
        RAISE EXCEPTION 'recovery month % is in the past', to_char(s.m, 'Mon YYYY') USING ERRCODE = '23514';
      END IF;
      IF public.payroll_is_month_finalized(s.m) THEN
        RAISE EXCEPTION 'payroll month % is finalized', to_char(s.m, 'Mon YYYY') USING ERRCODE = '23514';
      END IF;
      v_sched_total := v_sched_total + s.amt;
      v_sched_count := v_sched_count + 1;
    END LOOP;
    IF (SELECT count(DISTINCT date_trunc('month', (x ->> 'month')::date)) FROM jsonb_array_elements(p_schedule) x) <> v_sched_count THEN
      RAISE EXCEPTION 'recovery months must be different' USING ERRCODE = '23514';
    END IF;
    IF v_sched_total <> v_amount THEN
      RAISE EXCEPTION 'recovery plan totals % but the advance is %', v_sched_total, v_amount USING ERRCODE = '23514';
    END IF;
  END IF;

  PERFORM public.cash_book_check_cash(p_branch, v_amount);
  v_voucher := public.cash_book_next_voucher(p_branch, 'PYMT');

  IF v_type = 'advance' THEN
    INSERT INTO public.payroll_advances (employee_code, issue_date, original_amount, recovered_amount,
                                         deduction_type, status, notes, created_by)
    VALUES (emp.employee_code, v_today, v_amount, 0,
            CASE WHEN v_sched_count = 1 THEN 'lump_sum' ELSE 'emi' END, 'active',
            'Cash book ' || v_voucher || ' (' || p_branch || ')' || COALESCE(' · ' || v_narr, ''),
            public.cash_book_actor_label())
    RETURNING id INTO v_adv;

    INSERT INTO public.payroll_advance_schedules (advance_id, payroll_month, scheduled_amount, applied_amount, status)
    SELECT v_adv, date_trunc('month', (x ->> 'month')::date)::date, round((x ->> 'amount')::numeric, 2), 0, 'pending'
      FROM jsonb_array_elements(p_schedule) x;
  END IF;

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, head_id, account_name, party_name,
    employee_code, staff_payment_type, salary_month, advance_recovered, payroll_advance_id,
    cash_in, cash_out, narration, created_by, created_by_uid
  ) VALUES (
    p_branch, v_today, 'PYMT', v_voucher, 'manual', h.id, h.name, emp.employee_name,
    emp.employee_code, v_type, v_month, v_recover, v_adv,
    0, v_amount,
    COALESCE(v_narr,
      CASE v_type
        WHEN 'advance' THEN 'Advance against salary'
        WHEN 'salary' THEN 'Salary ' || to_char(v_month, 'Mon YYYY')
      END),
    public.cash_book_actor_label(), auth.uid()
  ) RETURNING id INTO v_id;

  IF v_type = 'advance' THEN
    UPDATE public.payroll_advances SET notes = notes || ' · entry #' || v_id WHERE id = v_adv;
  END IF;

  IF v_recover > 0 THEN
    PERFORM public.cash_book_apply_salary_recovery(v_id, emp.employee_code, v_month, v_recover);
  END IF;

  PERFORM public.cash_book_audit('cash_book_staff_payment_posted', v_id::text,
    jsonb_build_object('branch', p_branch, 'voucher_no', v_voucher, 'amount', v_amount, 'type', v_type,
                       'employee_code', emp.employee_code, 'salary_month', v_month, 'recovered', v_recover,
                       'payroll_advance_id', v_adv));
  RETURN public.cash_book_entry_json(v_id)
      || jsonb_build_object('advance_outstanding', public.cash_book_employee_outstanding(emp.employee_code));
END;
$$;

-- ---------------------------------------------------------------------------
-- Bank deposit (contra), today only, ≤ cash in hand
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_post_deposit(
  p_branch text,
  p_amount numeric,
  p_bank_account text DEFAULT NULL,
  p_reference text DEFAULT NULL,
  p_narration text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_amount numeric;
  v_bank text;
  v_voucher text;
  v_id bigint;
BEGIN
  b := public.cash_book_require_post(p_branch);
  v_amount := public.cash_book_require_amount(p_amount);
  v_bank := COALESCE(NULLIF(btrim(COALESCE(p_bank_account, '')), ''), b.default_bank_account);

  PERFORM public.cash_book_check_cash(p_branch, v_amount);
  v_voucher := public.cash_book_next_voucher(p_branch, 'CNTR');

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, account_name, bank_account,
    cash_in, cash_out, narration, reference, created_by, created_by_uid
  ) VALUES (
    p_branch, public.cash_book_today(), 'CNTR', v_voucher, 'manual', v_bank, v_bank,
    0, v_amount, COALESCE(NULLIF(btrim(COALESCE(p_narration, '')), ''), 'Cash deposit'),
    NULLIF(btrim(COALESCE(p_reference, '')), ''), public.cash_book_actor_label(), auth.uid()
  ) RETURNING id INTO v_id;

  PERFORM public.cash_book_audit('cash_book_deposit_posted', v_id::text,
    jsonb_build_object('branch', p_branch, 'voucher_no', v_voucher, 'amount', v_amount, 'bank', v_bank));
  RETURN public.cash_book_entry_json(v_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- Reversal (admin only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_reverse_entry(p_entry_id bigint, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  e public.cash_book_entries%ROWTYPE;
  pa public.payroll_advances%ROWTYPE;
  v_reason text;
  v_rev bigint;
  v_cash numeric;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: only Admin / Super Admin can reverse cash book entries' USING ERRCODE = '42501';
  END IF;
  v_reason := public.cash_book_require_text(p_reason, 'reason');

  SELECT * INTO e FROM public.cash_book_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book entry % not found', p_entry_id USING ERRCODE = 'P0002';
  END IF;
  IF e.entry_kind = 'auto' THEN
    RAISE EXCEPTION 'this receipt comes from Accounts; edit, delete or reverse it there and the cash book follows'
      USING ERRCODE = '23514';
  END IF;
  IF e.reverses_entry_id IS NOT NULL OR e.status <> 'posted' THEN
    RAISE EXCEPTION 'entry is already a reversal or already reversed' USING ERRCODE = '23514';
  END IF;

  PERFORM public.cash_book_lock_branch(e.branch);
  -- Reversing a receipt takes cash out: it may not push cash in hand below zero.
  IF e.cash_in > 0 THEN
    v_cash := public.cash_book_cash_in_hand(e.branch);
    IF e.cash_in > v_cash THEN
      RAISE EXCEPTION 'reversal of % would leave cash in hand below zero (cash in hand %)', e.cash_in, v_cash
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF e.staff_payment_type = 'advance' AND e.payroll_advance_id IS NOT NULL THEN
    SELECT * INTO pa FROM public.payroll_advances WHERE id = e.payroll_advance_id FOR UPDATE;
    IF pa.recovered_amount > 0 OR EXISTS (
         SELECT 1 FROM public.payroll_advance_schedules
          WHERE advance_id = pa.id AND status = 'applied') THEN
      RAISE EXCEPTION 'advance has recoveries; it cannot be reversed' USING ERRCODE = '23514';
    END IF;
    UPDATE public.payroll_advances
       SET status = 'cancelled', notes = COALESCE(notes, '') || ' · cancelled: ' || v_reason, updated_at = now()
     WHERE id = pa.id;
    UPDATE public.payroll_advance_schedules SET status = 'skipped', updated_at = now()
     WHERE advance_id = pa.id AND status = 'pending';
  END IF;

  v_rev := public.cash_book_make_reversal(e.id, public.cash_book_today(), v_reason);

  IF e.staff_payment_type IN ('salary', 'advance_return') THEN
    PERFORM public.cash_book_undo_allocations(e.id, v_rev);
  END IF;

  PERFORM public.cash_book_audit('cash_book_entry_reversed', e.id::text,
    jsonb_build_object('branch', e.branch, 'voucher_no', e.voucher_no, 'reversal_entry_id', v_rev,
                       'cash_in', e.cash_in, 'cash_out', e.cash_out, 'reason', v_reason));
  RETURN public.cash_book_entry_json(v_rev);
END;
$$;

-- ---------------------------------------------------------------------------
-- Tally cash ledger import (admin). p_rows: [{date, type, voucher_no, account, debit, credit, narration}]
-- Debit = cash in, Credit = cash out. Dates must fall in [opening_date, auto_post_from).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_import_norm(p_text text, p_branch text)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT regexp_replace(replace(upper(COALESCE(p_text, '')), upper(COALESCE(p_branch, '')), ''), '[^A-Z0-9&]', '', 'g')
$$;

CREATE OR REPLACE FUNCTION public.cash_book_import_tally(
  p_branch text,
  p_file_name text,
  p_rows jsonb,
  p_expected_closing numeric DEFAULT NULL,
  p_dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_errors jsonb := '[]'::jsonb;
  v_unmatched jsonb;
  v_summary jsonb;
  v_batch bigint;
  v_from date;
  v_to date;
  v_in numeric;
  v_out numeric;
  v_dupes integer;
  v_opening numeric;
  v_closing numeric;
  v_salary bigint;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: Tally import requires admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO b FROM public.cash_book_branches WHERE branch = p_branch;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book branch % not found', p_branch USING ERRCODE = 'P0002';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'no rows to import' USING ERRCODE = '23514';
  END IF;
  SELECT id INTO v_salary FROM public.cash_book_heads WHERE kind = 'salary' LIMIT 1;

  CREATE TEMP TABLE IF NOT EXISTS _cb_import (
    rn integer, entry_date date, vtype text, voucher_no text, account text, cash_in numeric, cash_out numeric,
    narration text, head_id bigint, staff_name text, reg text, error text
  ) ON COMMIT DROP;
  TRUNCATE _cb_import;

  INSERT INTO _cb_import (rn, entry_date, vtype, voucher_no, account, cash_in, cash_out, narration)
  SELECT x.rn::integer,
         NULLIF(x.r ->> 'date', '')::date,
         CASE upper(left(btrim(COALESCE(x.r ->> 'type', '')), 4))
           WHEN 'RCPT' THEN 'RCPT' WHEN 'RECE' THEN 'RCPT'
           WHEN 'PYMT' THEN 'PYMT' WHEN 'PAYM' THEN 'PYMT'
           WHEN 'CNTR' THEN 'CNTR' WHEN 'CONT' THEN 'CNTR'
           ELSE NULL END,
         NULLIF(btrim(COALESCE(x.r ->> 'voucher_no', '')), ''),
         NULLIF(btrim(COALESCE(x.r ->> 'account', '')), ''),
         round(COALESCE(NULLIF(x.r ->> 'debit', '')::numeric, 0), 2),
         round(COALESCE(NULLIF(x.r ->> 'credit', '')::numeric, 0), 2),
         NULLIF(btrim(COALESCE(x.r ->> 'narration', '')), '')
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS x(r, rn);

  UPDATE _cb_import SET error = CASE
      WHEN entry_date IS NULL THEN 'missing date'
      WHEN vtype IS NULL THEN 'unsupported voucher type'
      WHEN account IS NULL THEN 'missing account'
      WHEN voucher_no IS NULL THEN 'missing voucher number'
      WHEN (cash_in > 0) = (cash_out > 0) THEN 'needs exactly one of debit / credit'
      WHEN vtype = 'RCPT' AND cash_in = 0 THEN 'receipt must be a debit (cash in)'
      WHEN vtype IN ('PYMT', 'CNTR') AND cash_out = 0 THEN 'payment / contra must be a credit (cash out)'
      WHEN entry_date < b.opening_date THEN 'before the branch opening date ' || b.opening_date
      WHEN entry_date >= b.auto_post_from THEN 'on/after the cut-over ' || b.auto_post_from || ' (receipts post automatically from Accounts)'
      ELSE NULL END;

  -- Head match (payments): exact normalised name, ignoring the branch suffix (e.g. "FUEL EXPENSES -SITAPURA").
  UPDATE _cb_import i
     SET head_id = h.id
    FROM public.cash_book_heads h
   WHERE i.vtype = 'PYMT'
     AND public.cash_book_import_norm(i.account, p_branch) = public.cash_book_import_norm(h.name, p_branch);

  -- "STAFF <name>" ledger accounts → SALARY & STAFF ADVANCE (history only, no payroll effect).
  UPDATE _cb_import
     SET head_id = v_salary,
         staff_name = initcap(btrim(substr(account, 7)))
   WHERE vtype = 'PYMT' AND head_id IS NULL AND upper(account) LIKE 'STAFF %'
     AND upper(account) NOT LIKE 'STAFF WELFARE%';

  UPDATE _cb_import
     SET reg = (SELECT m[1] FROM regexp_matches(
                  upper(COALESCE(narration, '') || ' ' || account),
                  '([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})') AS m LIMIT 1);

  SELECT count(*) INTO v_dupes
    FROM _cb_import i
   WHERE i.error IS NULL AND EXISTS (
     SELECT 1 FROM public.cash_book_entries e
      WHERE e.entry_kind = 'import' AND e.branch = p_branch AND e.voucher_type = i.vtype
        AND e.voucher_no = i.voucher_no AND e.entry_date = i.entry_date);
  UPDATE _cb_import i SET error = 'already imported'
   WHERE i.error IS NULL AND EXISTS (
     SELECT 1 FROM public.cash_book_entries e
      WHERE e.entry_kind = 'import' AND e.branch = p_branch AND e.voucher_type = i.vtype
        AND e.voucher_no = i.voucher_no AND e.entry_date = i.entry_date);

  UPDATE _cb_import i SET error = 'duplicate voucher in file'
   WHERE i.error IS NULL AND EXISTS (
     SELECT 1 FROM _cb_import j
      WHERE j.rn <> i.rn AND j.vtype = i.vtype AND j.voucher_no = i.voucher_no AND j.entry_date = i.entry_date);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('row', rn, 'voucher_no', voucher_no, 'error', error) ORDER BY rn), '[]'::jsonb)
    INTO v_errors FROM _cb_import WHERE error IS NOT NULL;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('account', account, 'count', n, 'amount', amt) ORDER BY amt DESC), '[]'::jsonb)
    INTO v_unmatched
    FROM (SELECT account, count(*) AS n, sum(cash_out) AS amt FROM _cb_import
           WHERE error IS NULL AND vtype = 'PYMT' AND head_id IS NULL GROUP BY account) u;

  SELECT min(entry_date), max(entry_date), COALESCE(sum(cash_in), 0), COALESCE(sum(cash_out), 0)
    INTO v_from, v_to, v_in, v_out
    FROM _cb_import WHERE error IS NULL;

  v_opening := public.cash_book_cash_in_hand(p_branch, v_from - 1);
  v_closing := public.cash_book_cash_in_hand(p_branch, v_to) + v_in - v_out;

  v_summary := jsonb_build_object(
    'branch', p_branch, 'dry_run', p_dry_run,
    'rows', jsonb_array_length(p_rows),
    'valid_rows', (SELECT count(*) FROM _cb_import WHERE error IS NULL),
    'already_imported', v_dupes,
    'from', v_from, 'to', v_to,
    'receipts', (SELECT COALESCE(sum(cash_in), 0) FROM _cb_import WHERE error IS NULL AND vtype = 'RCPT'),
    'payments', (SELECT COALESCE(sum(cash_out), 0) FROM _cb_import WHERE error IS NULL AND vtype = 'PYMT'),
    'deposits', (SELECT COALESCE(sum(cash_out), 0) FROM _cb_import WHERE error IS NULL AND vtype = 'CNTR'),
    'opening_before', v_opening,
    'closing_after', v_closing,
    'expected_closing', p_expected_closing,
    'closing_matches', CASE WHEN p_expected_closing IS NULL THEN NULL ELSE round(v_closing, 2) = round(p_expected_closing, 2) END,
    'errors', v_errors,
    'unmatched_payment_accounts', v_unmatched
  );

  IF p_dry_run THEN
    RETURN v_summary;
  END IF;

  IF jsonb_array_length(v_errors) > (SELECT count(*) FROM _cb_import WHERE error = 'already imported') THEN
    RAISE EXCEPTION 'import has % row error(s); fix the file and run the check again', jsonb_array_length(v_errors) - v_dupes
      USING ERRCODE = '23514';
  END IF;
  IF p_expected_closing IS NOT NULL AND round(v_closing, 2) <> round(p_expected_closing, 2) THEN
    RAISE EXCEPTION 'closing after import % does not match the Tally closing %', v_closing, p_expected_closing
      USING ERRCODE = '23514';
  END IF;
  IF v_from IS NULL THEN
    RETURN v_summary || jsonb_build_object('imported', 0);
  END IF;

  INSERT INTO public.cash_book_import_batches (branch, file_name, from_date, to_date, row_count, total_in, total_out,
                                               closing_balance, expected_closing, created_by, created_by_uid)
  VALUES (p_branch, p_file_name, v_from, v_to, (SELECT count(*) FROM _cb_import WHERE error IS NULL), v_in, v_out,
          v_closing, p_expected_closing, public.cash_book_actor_label(), auth.uid())
  RETURNING id INTO v_batch;

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, head_id, account_name, party_name,
    vehicle_reg_no, vehicle_in_master, bank_account, cash_in, cash_out, narration, import_batch_id,
    created_by, created_by_uid
  )
  SELECT p_branch, i.entry_date, i.vtype, i.voucher_no, 'import', i.head_id,
         COALESCE(h.name, i.account), COALESCE(i.staff_name, CASE WHEN i.vtype = 'RCPT' THEN i.account END),
         i.reg, (i.reg IS NOT NULL AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.reg_number = i.reg)),
         CASE WHEN i.vtype = 'CNTR' THEN i.account END,
         i.cash_in, i.cash_out,
         CASE WHEN h.id IS NOT NULL AND h.kind <> 'salary' AND upper(i.account) <> upper(h.name)
              THEN concat_ws(' · ', i.narration, 'Tally: ' || i.account) ELSE i.narration END,
         v_batch, public.cash_book_actor_label(), auth.uid()
    FROM _cb_import i
    LEFT JOIN public.cash_book_heads h ON h.id = i.head_id
   WHERE i.error IS NULL
   ORDER BY i.entry_date, i.rn;

  v_summary := v_summary || jsonb_build_object('imported', (SELECT count(*) FROM _cb_import WHERE error IS NULL),
                                               'batch_id', v_batch,
                                               'closing_after', public.cash_book_cash_in_hand(p_branch, v_to));
  PERFORM public.cash_book_audit('cash_book_tally_imported', v_batch::text, v_summary - 'errors');
  RETURN v_summary;
END;
$$;

-- ---------------------------------------------------------------------------
-- Masters & settings (admin)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_save_head(
  p_id bigint, p_name text, p_kind text, p_is_vehicle_related boolean, p_is_active boolean DEFAULT true, p_sort_order integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_id bigint;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: admin only' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('expense', 'vendor') AND (p_id IS NULL OR p_kind <> 'salary') THEN
    RAISE EXCEPTION 'kind must be expense or vendor' USING ERRCODE = '23514';
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.cash_book_heads (name, kind, is_vehicle_related, is_active, sort_order)
    VALUES (public.cash_book_require_text(p_name, 'name'), p_kind, COALESCE(p_is_vehicle_related, false),
            COALESCE(p_is_active, true), COALESCE(p_sort_order, (SELECT COALESCE(max(sort_order), 0) + 10 FROM public.cash_book_heads)))
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cash_book_heads
       SET name = public.cash_book_require_text(p_name, 'name'),
           kind = CASE WHEN kind = 'salary' THEN kind ELSE p_kind END,
           is_vehicle_related = COALESCE(p_is_vehicle_related, false),
           is_active = CASE WHEN kind = 'salary' THEN true ELSE COALESCE(p_is_active, true) END,
           sort_order = COALESCE(p_sort_order, sort_order),
           updated_at = now()
     WHERE id = p_id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'head % not found', p_id USING ERRCODE = 'P0002';
    END IF;
  END IF;
  PERFORM public.cash_book_audit('cash_book_head_saved', v_id::text,
    jsonb_build_object('name', p_name, 'kind', p_kind, 'is_vehicle_related', p_is_vehicle_related, 'is_active', p_is_active));
  RETURN (SELECT to_jsonb(h) FROM public.cash_book_heads h WHERE h.id = v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_save_source(
  p_id bigint, p_name text, p_needs_vehicle boolean, p_needs_staff boolean, p_is_active boolean DEFAULT true, p_sort_order integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_id bigint;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: admin only' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.cash_receipt_sources (name, needs_vehicle, needs_staff, is_active, sort_order)
    VALUES (public.cash_book_require_text(p_name, 'name'), COALESCE(p_needs_vehicle, false), COALESCE(p_needs_staff, false),
            COALESCE(p_is_active, true), COALESCE(p_sort_order, (SELECT COALESCE(max(sort_order), 0) + 10 FROM public.cash_receipt_sources)))
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cash_receipt_sources
       SET name = public.cash_book_require_text(p_name, 'name'),
           needs_vehicle = COALESCE(p_needs_vehicle, false),
           needs_staff = COALESCE(p_needs_staff, false),
           is_active = COALESCE(p_is_active, true),
           sort_order = COALESCE(p_sort_order, sort_order),
           updated_at = now()
     WHERE id = p_id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'source % not found', p_id USING ERRCODE = 'P0002';
    END IF;
  END IF;
  PERFORM public.cash_book_audit('cash_book_source_saved', v_id::text,
    jsonb_build_object('name', p_name, 'needs_vehicle', p_needs_vehicle, 'needs_staff', p_needs_staff, 'is_active', p_is_active));
  RETURN (SELECT to_jsonb(s) FROM public.cash_receipt_sources s WHERE s.id = v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_save_branch(
  p_branch text,
  p_opening_balance numeric,
  p_opening_date date,
  p_auto_post_from date,
  p_holding_limit numeric,
  p_default_bank_account text,
  p_is_active boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  old public.cash_book_branches%ROWTYPE;
  v_branch text := public.cash_book_require_text(p_branch, 'branch');
  v_code text;
  v_has_entries boolean;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: admin only' USING ERRCODE = '42501';
  END IF;
  IF p_opening_balance IS NULL OR p_opening_date IS NULL OR p_auto_post_from IS NULL THEN
    RAISE EXCEPTION 'opening balance, opening date and auto-post start are required' USING ERRCODE = '23514';
  END IF;
  IF p_holding_limit IS NULL OR p_holding_limit < 0 THEN
    RAISE EXCEPTION 'holding limit must be 0 or more' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO old FROM public.cash_book_branches WHERE branch = v_branch FOR UPDATE;
  IF FOUND THEN
    v_has_entries := EXISTS (SELECT 1 FROM public.cash_book_entries WHERE branch = v_branch);
    IF v_has_entries AND (old.opening_date <> p_opening_date OR old.auto_post_from <> p_auto_post_from
                          OR old.opening_balance <> round(p_opening_balance, 2)) THEN
      RAISE EXCEPTION 'opening balance and dates cannot change once the branch has entries' USING ERRCODE = '23514';
    END IF;
    UPDATE public.cash_book_branches
       SET opening_balance = round(p_opening_balance, 2), opening_date = p_opening_date, auto_post_from = p_auto_post_from,
           holding_limit = round(p_holding_limit, 2),
           default_bank_account = COALESCE(NULLIF(btrim(COALESCE(p_default_bank_account, '')), ''), default_bank_account),
           is_active = COALESCE(p_is_active, true), updated_at = now()
     WHERE branch = v_branch;
  ELSE
    IF public.normalize_employee_location_key(v_branch) IS NULL THEN
      RAISE EXCEPTION 'invalid branch name' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public.cash_book_branches (branch, opening_balance, opening_date, auto_post_from, holding_limit,
                                           default_bank_account, is_active)
    VALUES (v_branch, round(p_opening_balance, 2), p_opening_date, p_auto_post_from, round(p_holding_limit, 2),
            COALESCE(NULLIF(btrim(COALESCE(p_default_bank_account, '')), ''), 'STATE BANK OF INDIA-760445'),
            COALESCE(p_is_active, true));
    v_code := upper(left(regexp_replace(v_branch, '[^A-Za-z]', '', 'g'), 3));
    INSERT INTO public.cash_book_voucher_series (branch, voucher_type, prefix, next_no, pad_width, updated_by)
    SELECT v_branch, t, t || '/26-27/' || v_code || '/', 1, 0, public.cash_book_actor_label()
      FROM unnest(ARRAY['RCPT', 'PYMT', 'CNTR']) t;
  END IF;

  PERFORM public.cash_book_audit('cash_book_branch_saved', v_branch,
    jsonb_build_object('opening_balance', p_opening_balance, 'opening_date', p_opening_date,
                       'auto_post_from', p_auto_post_from, 'holding_limit', p_holding_limit,
                       'default_bank_account', p_default_bank_account, 'is_active', p_is_active));
  RETURN (SELECT to_jsonb(b) FROM public.cash_book_branches b WHERE b.branch = v_branch);
END;
$$;

-- Highest number already used under a prefix in a branch (manual vouchers).
CREATE OR REPLACE FUNCTION public.cash_book_max_used_voucher_no(p_branch text, p_prefix text)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT COALESCE(max(substr(e.voucher_no, length(p_prefix) + 1)::bigint), 0)
    FROM public.cash_book_entries e
   WHERE e.branch = p_branch
     AND e.entry_kind = 'manual'
     AND left(e.voucher_no, length(p_prefix)) = p_prefix
     AND substr(e.voucher_no, length(p_prefix) + 1) ~ '^[0-9]{1,15}$'
$$;

CREATE OR REPLACE FUNCTION public.cash_book_save_voucher_series(
  p_branch text, p_voucher_type text, p_prefix text, p_next_no bigint, p_pad_width integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_prefix text := public.cash_book_require_text(p_prefix, 'prefix');
  v_used bigint;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: admin only' USING ERRCODE = '42501';
  END IF;
  IF p_voucher_type NOT IN ('RCPT', 'PYMT', 'CNTR') THEN
    RAISE EXCEPTION 'voucher type must be RCPT, PYMT or CNTR' USING ERRCODE = '23514';
  END IF;
  IF p_next_no IS NULL OR p_next_no < 1 THEN
    RAISE EXCEPTION 'next number must be 1 or more' USING ERRCODE = '23514';
  END IF;
  IF COALESCE(p_pad_width, 0) NOT BETWEEN 0 AND 8 THEN
    RAISE EXCEPTION 'zero padding must be 0–8 digits' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_book_voucher_series
              WHERE prefix = v_prefix AND NOT (branch = p_branch AND voucher_type = p_voucher_type)) THEN
    RAISE EXCEPTION 'prefix % is already used by another branch or voucher type', v_prefix USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM public.cash_book_voucher_series WHERE branch = p_branch AND voucher_type = p_voucher_type FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'voucher series % for % not found', p_voucher_type, p_branch USING ERRCODE = 'P0002';
  END IF;
  v_used := public.cash_book_max_used_voucher_no(p_branch, v_prefix);
  IF p_next_no <= v_used THEN
    RAISE EXCEPTION 'next number must be above % (already used under %)', v_used, v_prefix USING ERRCODE = '23514';
  END IF;

  UPDATE public.cash_book_voucher_series
     SET prefix = v_prefix, next_no = p_next_no, pad_width = COALESCE(p_pad_width, 0),
         updated_at = now(), updated_by = public.cash_book_actor_label()
   WHERE branch = p_branch AND voucher_type = p_voucher_type;

  PERFORM public.cash_book_audit('cash_book_voucher_series_saved', p_branch || ':' || p_voucher_type,
    jsonb_build_object('prefix', v_prefix, 'next_no', p_next_no, 'pad_width', p_pad_width));
  RETURN (SELECT to_jsonb(s) || jsonb_build_object('max_used', v_used,
                   'next_voucher', public.cash_book_format_voucher(s.prefix, s.next_no, s.pad_width))
            FROM public.cash_book_voucher_series s WHERE s.branch = p_branch AND s.voucher_type = p_voucher_type);
END;
$$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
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

CREATE OR REPLACE FUNCTION public.cash_book_summary(p_branch text, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_from date;
  v_to date;
  v jsonb;
BEGIN
  b := public.cash_book_require_view(p_branch);
  v_from := GREATEST(COALESCE(p_from, b.opening_date), b.opening_date);
  v_to := COALESCE(p_to, public.cash_book_today());

  SELECT jsonb_build_object(
    'branch', b.branch,
    'from', v_from, 'to', v_to,
    'opening', public.cash_book_cash_in_hand(b.branch, v_from - 1),
    'receipts', COALESCE(sum(e.cash_in - e.cash_out) FILTER (WHERE e.voucher_type = 'RCPT'), 0),
    'auto_receipts', COALESCE(sum(e.cash_in - e.cash_out) FILTER (WHERE e.voucher_type = 'RCPT' AND e.entry_kind = 'auto'), 0),
    'auto_receipt_count', count(*) FILTER (WHERE e.entry_kind = 'auto' AND e.reverses_entry_id IS NULL AND e.status = 'posted'),
    'payments', COALESCE(sum(e.cash_out - e.cash_in) FILTER (WHERE e.voucher_type = 'PYMT'), 0),
    'deposits', COALESCE(sum(e.cash_out - e.cash_in) FILTER (WHERE e.voucher_type = 'CNTR'), 0),
    'closing', public.cash_book_cash_in_hand(b.branch, v_to),
    'cash_in_hand', public.cash_book_cash_in_hand(b.branch),
    'holding_limit', b.holding_limit,
    'opening_balance', b.opening_balance,
    'opening_date', b.opening_date,
    'voucher_count', count(*)
  ) INTO v
  FROM public.cash_book_entries e
  WHERE e.branch = b.branch AND e.entry_date BETWEEN v_from AND v_to;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_daily(p_branch text, p_from date, p_to date)
RETURNS TABLE(day date, opening numeric, receipts numeric, payments numeric, deposits numeric, closing numeric, vouchers integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_from date;
  v_to date;
  v_open numeric;
BEGIN
  b := public.cash_book_require_view(p_branch);
  v_from := GREATEST(COALESCE(p_from, b.opening_date), b.opening_date);
  v_to := COALESCE(p_to, public.cash_book_today());
  IF v_to - v_from > 800 THEN
    RAISE EXCEPTION 'date range too long (max 800 days)' USING ERRCODE = '22023';
  END IF;
  v_open := public.cash_book_cash_in_hand(b.branch, v_from - 1);

  RETURN QUERY
  WITH d AS (SELECT gs::date AS day FROM generate_series(v_from, v_to, interval '1 day') gs),
  agg AS (
    SELECT e.entry_date,
           COALESCE(sum(e.cash_in - e.cash_out) FILTER (WHERE e.voucher_type = 'RCPT'), 0) AS r,
           COALESCE(sum(e.cash_out - e.cash_in) FILTER (WHERE e.voucher_type = 'PYMT'), 0) AS p,
           COALESCE(sum(e.cash_out - e.cash_in) FILTER (WHERE e.voucher_type = 'CNTR'), 0) AS c,
           count(*)::integer AS n
      FROM public.cash_book_entries e
     WHERE e.branch = b.branch AND e.entry_date BETWEEN v_from AND v_to
     GROUP BY e.entry_date
  ),
  x AS (
    SELECT d.day, COALESCE(a.r, 0) AS r, COALESCE(a.p, 0) AS p, COALESCE(a.c, 0) AS c, COALESCE(a.n, 0) AS n,
           v_open + sum(COALESCE(a.r, 0) - COALESCE(a.p, 0) - COALESCE(a.c, 0)) OVER (ORDER BY d.day) AS close_bal
      FROM d LEFT JOIN agg a ON a.entry_date = d.day
  )
  SELECT x.day, x.close_bal - x.r + x.p + x.c, x.r, x.p, x.c, x.close_bal, x.n
    FROM x ORDER BY x.day;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_ledger(
  p_branch text,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_voucher_type text DEFAULT NULL,
  p_auto_only boolean DEFAULT false,
  p_search text DEFAULT NULL,
  p_vehicle text DEFAULT NULL,
  p_employee_code text DEFAULT NULL,
  p_head_id bigint DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_q text := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_reg text := public.cash_book_normalize_reg(p_vehicle);
  v jsonb;
BEGIN
  b := public.cash_book_require_view(p_branch);

  WITH r AS (
    SELECT e.*,
           b.opening_balance + sum(e.cash_in - e.cash_out) OVER (ORDER BY e.entry_date, e.id) AS balance
      FROM public.cash_book_entries e
     WHERE e.branch = b.branch AND e.entry_date >= b.opening_date
  ),
  f AS (
    SELECT r.*, h.name AS head_name, h.kind AS head_kind, rs.name AS receipt_source_name, em.employee_name
      FROM r
      LEFT JOIN public.cash_book_heads h ON h.id = r.head_id
      LEFT JOIN public.cash_receipt_sources rs ON rs.id = r.receipt_source_id
      LEFT JOIN public.employee_master em ON em.employee_code = r.employee_code
     WHERE (p_from IS NULL OR r.entry_date >= p_from)
       AND (p_to IS NULL OR r.entry_date <= p_to)
       AND (p_voucher_type IS NULL OR r.voucher_type = p_voucher_type)
       AND (NOT COALESCE(p_auto_only, false) OR r.entry_kind = 'auto')
       AND (v_reg IS NULL OR r.vehicle_reg_no = v_reg)
       AND (p_employee_code IS NULL OR r.employee_code = p_employee_code)
       AND (p_head_id IS NULL OR r.head_id = p_head_id)
       AND (v_q IS NULL OR concat_ws(' ', r.account_name, r.party_name, r.vehicle_reg_no, r.voucher_no, r.jc_number,
                                     r.invoice_number, r.narration, r.reference, em.employee_name, r.employee_code)
                            ILIKE '%' || v_q || '%'
                         OR (public.cash_book_normalize_reg(v_q) IS NOT NULL
                             AND r.vehicle_reg_no LIKE '%' || public.cash_book_normalize_reg(v_q) || '%'))
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM f),
    'total_in', (SELECT COALESCE(sum(cash_in), 0) FROM f),
    'total_out', (SELECT COALESCE(sum(cash_out), 0) FROM f),
    'rows', COALESCE((
      SELECT jsonb_agg(to_jsonb(p) - 'created_by_uid' ORDER BY p.entry_date, p.id)
        FROM (SELECT * FROM f ORDER BY entry_date, id
               LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 20000)
              OFFSET GREATEST(COALESCE(p_offset, 0), 0)) p
    ), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_head_totals(p_branch text, p_from date, p_to date)
RETURNS TABLE(head_id bigint, head_name text, kind text, is_vehicle_related boolean, entries integer, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
BEGIN
  b := public.cash_book_require_view(p_branch);
  RETURN QUERY
  SELECT e.head_id, COALESCE(h.name, e.account_name || ' (unmapped)'), h.kind, COALESCE(h.is_vehicle_related, false),
         count(*) FILTER (WHERE e.reverses_entry_id IS NULL AND e.status = 'posted')::integer,
         sum(e.cash_out - e.cash_in)
    FROM public.cash_book_entries e
    LEFT JOIN public.cash_book_heads h ON h.id = e.head_id
   WHERE e.branch = b.branch AND e.voucher_type = 'PYMT'
     AND e.entry_date BETWEEN COALESCE(p_from, b.opening_date) AND COALESCE(p_to, public.cash_book_today())
   GROUP BY e.head_id, COALESCE(h.name, e.account_name || ' (unmapped)'), h.kind, COALESCE(h.is_vehicle_related, false)
  HAVING sum(e.cash_out - e.cash_in) <> 0
   ORDER BY 6 DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_vehicle_totals(p_branch text, p_from date, p_to date, p_search text DEFAULT NULL)
RETURNS TABLE(vehicle_reg_no text, in_master boolean, payments integer, spent numeric, receipts numeric, heads text, last_paid date)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_q text := public.cash_book_normalize_reg(p_search);
BEGIN
  b := public.cash_book_require_view(p_branch);
  RETURN QUERY
  SELECT e.vehicle_reg_no,
         bool_or(e.vehicle_in_master),
         (count(*) FILTER (WHERE e.voucher_type = 'PYMT' AND e.reverses_entry_id IS NULL AND e.status = 'posted'))::integer,
         COALESCE(sum(e.cash_out - e.cash_in) FILTER (WHERE e.voucher_type = 'PYMT'), 0),
         COALESCE(sum(e.cash_in - e.cash_out) FILTER (WHERE e.voucher_type = 'RCPT' AND e.entry_kind <> 'auto'), 0),
         string_agg(DISTINCT COALESCE(h.name, e.account_name), ', ') FILTER (WHERE e.voucher_type = 'PYMT'),
         max(e.entry_date) FILTER (WHERE e.voucher_type = 'PYMT')
    FROM public.cash_book_entries e
    LEFT JOIN public.cash_book_heads h ON h.id = e.head_id
   WHERE e.branch = b.branch
     AND e.vehicle_reg_no IS NOT NULL
     AND e.entry_kind <> 'auto'
     AND e.entry_date BETWEEN COALESCE(p_from, b.opening_date) AND COALESCE(p_to, public.cash_book_today())
     AND (v_q IS NULL OR e.vehicle_reg_no LIKE '%' || v_q || '%')
   GROUP BY e.vehicle_reg_no
  HAVING COALESCE(sum(e.cash_out - e.cash_in) FILTER (WHERE e.voucher_type = 'PYMT'), 0) <> 0
      OR COALESCE(sum(e.cash_in - e.cash_out) FILTER (WHERE e.voucher_type = 'RCPT' AND e.entry_kind <> 'auto'), 0) <> 0
   ORDER BY 4 DESC, 1;
END;
$$;

-- Earlier cash book payments for a vehicle (form hint) + vehicle master lookup.
CREATE OR REPLACE FUNCTION public.cash_book_vehicle_history(p_branch text, p_reg text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_reg text := public.cash_book_normalize_reg(p_reg);
BEGIN
  b := public.cash_book_require_view(p_branch);
  RETURN jsonb_build_object(
    'reg', v_reg,
    'valid', public.cash_book_reg_is_valid(v_reg),
    'vehicle', (SELECT jsonb_build_object('reg_number', v.reg_number, 'model', v.model, 'owner_name', v.owner_name)
                  FROM public.vehicles v WHERE v.reg_number = v_reg),
    'entries', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', e.id, 'entry_date', e.entry_date, 'voucher_no', e.voucher_no,
                                          'voucher_type', e.voucher_type, 'account_name', e.account_name,
                                          'narration', e.narration, 'cash_in', e.cash_in, 'cash_out', e.cash_out,
                                          'status', e.status, 'reverses_entry_id', e.reverses_entry_id)
                       ORDER BY e.entry_date DESC, e.id DESC)
        FROM (SELECT * FROM public.cash_book_entries e2
               WHERE e2.branch = b.branch AND e2.vehicle_reg_no = v_reg AND e2.entry_kind <> 'auto'
               ORDER BY e2.entry_date DESC, e2.id DESC LIMIT 20) e
    ), '[]'::jsonb)
  );
END;
$$;

-- Staff picker (active employees, branch staff first) with outstanding advance.
CREATE OR REPLACE FUNCTION public.cash_book_list_staff(p_branch text)
RETURNS TABLE(employee_code text, employee_name text, location text, department text, role text, outstanding numeric, same_branch boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
BEGIN
  b := public.cash_book_require_view(p_branch);
  RETURN QUERY
  SELECT em.employee_code, em.employee_name, em.location, em.department, em.role,
         COALESCE((SELECT sum(pa.original_amount - pa.recovered_amount) FROM public.payroll_advances pa
                    WHERE upper(btrim(pa.employee_code)) = upper(btrim(em.employee_code)) AND pa.status = 'active'), 0),
         public.normalize_employee_location_key(em.location) = b.branch_key
    FROM public.employee_master em
   WHERE em.is_active
   ORDER BY 7 DESC, em.employee_name;
END;
$$;

-- Everything the salary / advance / return form needs to show "before → after".
CREATE OR REPLACE FUNCTION public.cash_book_staff_context(p_branch text, p_employee_code text, p_salary_month date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  emp public.employee_master%ROWTYPE;
  v_month date := date_trunc('month', COALESCE(p_salary_month, public.cash_book_today()))::date;
BEGIN
  b := public.cash_book_require_view(p_branch);
  SELECT * INTO emp FROM public.employee_master WHERE upper(btrim(employee_code)) = upper(btrim(COALESCE(p_employee_code, '')));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee % not found', p_employee_code USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object(
    'employee_code', emp.employee_code,
    'employee_name', emp.employee_name,
    'location', emp.location,
    'outstanding', public.cash_book_employee_outstanding(emp.employee_code),
    'advances', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pa.id, 'issue_date', pa.issue_date, 'original_amount', pa.original_amount,
                                          'recovered_amount', pa.recovered_amount, 'status', pa.status,
                                          'outstanding', pa.original_amount - pa.recovered_amount, 'notes', pa.notes)
                       ORDER BY pa.issue_date, pa.id)
        FROM public.payroll_advances pa
       WHERE upper(btrim(pa.employee_code)) = upper(btrim(emp.employee_code)) AND pa.status = 'active'), '[]'::jsonb),
    'salary_month', v_month,
    'month_finalized', public.payroll_is_month_finalized(v_month),
    'payroll_entry', (SELECT jsonb_build_object('net_payable', pe.net_payable, 'advance_deduction', pe.advance_deduction,
                                                'gross_payout', pe.gross_payout, 'computed_at', pe.computed_at)
                        FROM public.payroll_entries pe
                       WHERE upper(btrim(pe.employee_code)) = upper(btrim(emp.employee_code)) AND pe.payroll_month = v_month),
    'scheduled_this_month', COALESCE((
      SELECT sum(s.scheduled_amount) FROM public.payroll_advance_schedules s
        JOIN public.payroll_advances pa ON pa.id = s.advance_id
       WHERE upper(btrim(pa.employee_code)) = upper(btrim(emp.employee_code)) AND pa.status = 'active'
         AND s.payroll_month = v_month AND s.status = 'pending'), 0),
    'salary_cash_paid_this_month', COALESCE((
      SELECT sum(e.cash_out - e.cash_in) FROM public.cash_book_entries e
       WHERE e.employee_code = emp.employee_code AND e.staff_payment_type = 'salary' AND e.salary_month = v_month), 0),
    'recovered_this_month', COALESCE((
      SELECT sum(a.amount) FROM public.cash_book_advance_allocations a
        JOIN public.cash_book_entries e ON e.id = a.entry_id
       WHERE e.employee_code = emp.employee_code AND a.kind = 'salary_recovery' AND a.reversed_at IS NULL
         AND e.salary_month = v_month), 0)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_staff_advances(p_branch text, p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS TABLE(employee_code text, employee_name text, location text, advance_given numeric, recovered_from_salary numeric,
              returned_in_cash numeric, outstanding numeric, salary_paid_cash numeric, allowance_paid numeric,
              cash_book_advances numeric, last_activity date)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_from date;
  v_to date;
BEGIN
  b := public.cash_book_require_view(p_branch);
  v_from := COALESCE(p_from, b.opening_date);
  v_to := COALESCE(p_to, public.cash_book_today());
  RETURN QUERY
  WITH emps AS (
    SELECT DISTINCT upper(btrim(x.code)) AS code FROM (
      SELECT e.employee_code AS code FROM public.cash_book_entries e
       WHERE e.branch = b.branch AND e.employee_code IS NOT NULL
      UNION
      SELECT pa.employee_code FROM public.payroll_advances pa
        JOIN public.employee_master em ON upper(btrim(em.employee_code)) = upper(btrim(pa.employee_code))
       WHERE public.normalize_employee_location_key(em.location) = b.branch_key
         AND pa.status <> 'cancelled'
    ) x
  )
  SELECT em.employee_code, em.employee_name, em.location,
         COALESCE((SELECT sum(pa.original_amount) FROM public.payroll_advances pa
                    WHERE upper(btrim(pa.employee_code)) = emps.code AND pa.status <> 'cancelled'), 0),
         COALESCE((SELECT sum(s.applied_amount) FROM public.payroll_advance_schedules s
                     JOIN public.payroll_advances pa ON pa.id = s.advance_id
                    WHERE upper(btrim(pa.employee_code)) = emps.code AND pa.status <> 'cancelled' AND s.status = 'applied'), 0),
         COALESCE((SELECT sum(a.amount) FROM public.cash_book_advance_allocations a
                     JOIN public.payroll_advances pa ON pa.id = a.advance_id
                    WHERE upper(btrim(pa.employee_code)) = emps.code AND a.kind = 'cash_return' AND a.reversed_at IS NULL), 0),
         COALESCE((SELECT sum(pa.original_amount - pa.recovered_amount) FROM public.payroll_advances pa
                    WHERE upper(btrim(pa.employee_code)) = emps.code AND pa.status = 'active'), 0),
         COALESCE((SELECT sum(e.cash_out - e.cash_in) FROM public.cash_book_entries e
                    WHERE e.branch = b.branch AND upper(btrim(e.employee_code)) = emps.code AND e.staff_payment_type = 'salary'
                      AND e.entry_date BETWEEN v_from AND v_to), 0),
         COALESCE((SELECT sum(e.cash_out - e.cash_in) FROM public.cash_book_entries e
                    WHERE e.branch = b.branch AND upper(btrim(e.employee_code)) = emps.code AND e.staff_payment_type = 'allowance'
                      AND e.entry_date BETWEEN v_from AND v_to), 0),
         COALESCE((SELECT sum(e.cash_out - e.cash_in) FROM public.cash_book_entries e
                    WHERE e.branch = b.branch AND upper(btrim(e.employee_code)) = emps.code AND e.staff_payment_type = 'advance'
                      AND e.entry_date BETWEEN v_from AND v_to), 0),
         (SELECT max(e.entry_date) FROM public.cash_book_entries e
           WHERE e.branch = b.branch AND upper(btrim(e.employee_code)) = emps.code)
    FROM emps
    JOIN public.employee_master em ON upper(btrim(em.employee_code)) = emps.code
   ORDER BY 7 DESC, 2;
END;
$$;

CREATE OR REPLACE FUNCTION public.cash_book_staff_detail(p_branch text, p_employee_code text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_code text := upper(btrim(COALESCE(p_employee_code, '')));
BEGIN
  b := public.cash_book_require_view(p_branch);
  RETURN jsonb_build_object(
    'employee', (SELECT jsonb_build_object('employee_code', em.employee_code, 'employee_name', em.employee_name,
                                           'location', em.location, 'department', em.department)
                   FROM public.employee_master em WHERE upper(btrim(em.employee_code)) = v_code),
    'outstanding', public.cash_book_employee_outstanding(v_code),
    'advances', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', pa.id, 'issue_date', pa.issue_date, 'original_amount', pa.original_amount,
               'recovered_amount', pa.recovered_amount, 'status', pa.status, 'deduction_type', pa.deduction_type,
               'notes', pa.notes,
               'schedules', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                 'payroll_month', s.payroll_month, 'scheduled_amount', s.scheduled_amount,
                                 'applied_amount', s.applied_amount, 'status', s.status,
                                 'by_cash_book', s.cash_book_entry_id IS NOT NULL) ORDER BY s.payroll_month)
                               FROM public.payroll_advance_schedules s WHERE s.advance_id = pa.id), '[]'::jsonb),
               'cash_returns', COALESCE((SELECT sum(a.amount) FROM public.cash_book_advance_allocations a
                                          WHERE a.advance_id = pa.id AND a.kind = 'cash_return' AND a.reversed_at IS NULL), 0))
             ORDER BY pa.issue_date DESC, pa.id DESC)
        FROM public.payroll_advances pa WHERE upper(btrim(pa.employee_code)) = v_code), '[]'::jsonb),
    'entries', COALESCE((
      SELECT jsonb_agg(to_jsonb(e) - 'created_by_uid' ORDER BY e.entry_date DESC, e.id DESC)
        FROM public.cash_book_entries e
       WHERE e.branch = b.branch AND upper(btrim(e.employee_code)) = v_code), '[]'::jsonb)
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.cash_book_post_receipt(text,bigint,text,text,text,numeric,date,text,text,text)',
    'public.cash_book_post_payment(text,bigint,text,text,numeric,boolean,text,text)',
    'public.cash_book_post_staff_payment(text,text,text,numeric,text,date,numeric,jsonb)',
    'public.cash_book_post_deposit(text,numeric,text,text,text)',
    'public.cash_book_reverse_entry(bigint,text)',
    'public.cash_book_import_tally(text,text,jsonb,numeric,boolean)',
    'public.cash_book_save_head(bigint,text,text,boolean,boolean,integer)',
    'public.cash_book_save_source(bigint,text,boolean,boolean,boolean,integer)',
    'public.cash_book_save_branch(text,numeric,date,date,numeric,text,boolean)',
    'public.cash_book_save_voucher_series(text,text,text,bigint,integer)',
    'public.cash_book_context()',
    'public.cash_book_summary(text,date,date)',
    'public.cash_book_daily(text,date,date)',
    'public.cash_book_ledger(text,date,date,text,boolean,text,text,text,bigint,integer,integer)',
    'public.cash_book_head_totals(text,date,date)',
    'public.cash_book_vehicle_totals(text,date,date,text)',
    'public.cash_book_vehicle_history(text,text)',
    'public.cash_book_list_staff(text)',
    'public.cash_book_staff_context(text,text,date)',
    'public.cash_book_staff_advances(text,date,date)',
    'public.cash_book_staff_detail(text,text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.cash_book_max_used_voucher_no(text, text) FROM PUBLIC, anon, authenticated;

COMMIT;
