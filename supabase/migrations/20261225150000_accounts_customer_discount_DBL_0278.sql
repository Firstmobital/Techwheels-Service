-- DBL-0278 — Customer discount (non-cash) for Mechanical and Bodyshop Accounts.
-- Audited adjustments reduce customer outstanding without payment lines, cash book, or BUSY receipts.
-- Rollback: supabase/sql_checks/rollback/accounts_customer_discount_rollback_DBL_0278.sql

BEGIN;

-- ── 1. Ledger table ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.accounts_customer_discounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('mechanical', 'bodyshop')),
  source_id bigint NOT NULL,
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  approved_by_name text NOT NULL,
  remark text NOT NULL,
  entered_by_id uuid,
  entered_by_name text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text,
  reversed_at timestamptz,
  reversed_by_id uuid,
  reversed_by_name text,
  reversal_reason text,
  CONSTRAINT accounts_customer_discounts_approved_by_chk
    CHECK (length(btrim(approved_by_name)) >= 2),
  CONSTRAINT accounts_customer_discounts_remark_chk
    CHECK (length(btrim(remark)) >= 3),
  CONSTRAINT accounts_customer_discounts_reversal_chk
    CHECK (reversed_at IS NULL OR NULLIF(btrim(COALESCE(reversal_reason, '')), '') IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS accounts_customer_discounts_idempotency_uq
  ON public.accounts_customer_discounts (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS accounts_customer_discounts_source_idx
  ON public.accounts_customer_discounts (source, source_id)
  WHERE reversed_at IS NULL;

ALTER TABLE public.accounts_customer_discounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.accounts_customer_discounts FROM anon, authenticated;
GRANT SELECT ON TABLE public.accounts_customer_discounts TO authenticated;

DROP POLICY IF EXISTS accounts_customer_discounts_select ON public.accounts_customer_discounts;
CREATE POLICY accounts_customer_discounts_select ON public.accounts_customer_discounts
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));

ALTER TABLE public.accounts_mechanical_invoices
  ADD COLUMN IF NOT EXISTS customer_discount_amount numeric(14, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.bodyshop_settlements
  ADD COLUMN IF NOT EXISTS customer_discount_amount numeric(14, 2) NOT NULL DEFAULT 0;

-- ── 2. Helpers ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_customer_discount_sum(p_source text, p_source_id bigint)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT COALESCE(round(sum(d.amount), 2), 0)
    FROM public.accounts_customer_discounts d
   WHERE d.source = p_source
     AND d.source_id = p_source_id
     AND d.reversed_at IS NULL;
$$;

REVOKE ALL ON FUNCTION public.accounts_customer_discount_sum(text, bigint) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.accounts_mechanical_remaining_amount(numeric, numeric);

CREATE OR REPLACE FUNCTION public.accounts_mechanical_remaining_amount(
  p_billed numeric,
  p_received numeric,
  p_round_off numeric DEFAULT 0,
  p_discount numeric DEFAULT 0
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_billed IS NULL THEN NULL
    ELSE GREATEST(0, round(
      p_billed
      - COALESCE(p_received, 0)
      - COALESCE(p_round_off, 0)
      - COALESCE(p_discount, 0), 2))
  END;
$$;

COMMENT ON FUNCTION public.accounts_mechanical_remaining_amount(numeric, numeric, numeric, numeric) IS
  'DBL-0278: customer owed after receipts, round-off and customer discount.';

-- ── 3. Mechanical status + recalc ─────────────────────────────────────────
DROP FUNCTION IF EXISTS public.accounts_row_status_internal(bigint);
CREATE FUNCTION public.accounts_row_status_internal(p_reception_entry_id bigint)
RETURNS TABLE (
  reception_entry_id bigint,
  status public.accounts_desk_status,
  billed numeric,
  received numeric,
  round_off numeric,
  customer_discount numeric,
  gap numeric,
  owed numeric,
  round_off_limit numeric,
  invoice_number text,
  no_charge_reason public.accounts_no_charge_reason,
  gatepass_id bigint,
  gp_number text,
  credit_request_id bigint,
  credit_status public.accounts_credit_status,
  credit_amount numeric,
  credit_expected_date date,
  credit_needs_senior boolean,
  can_capture boolean,
  can_receipt boolean,
  can_gatepass boolean,
  can_reprint boolean,
  can_request_credit boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  WITH base AS (
    SELECT e.id AS rid, inv.billed_amount AS billed, inv.invoice_number AS inv_no, inv.no_charge_reason AS nc,
           COALESCE(lt.received, 0) AS received, COALESCE(lt.round_off, 0) AS round_off,
           COALESCE(inv.customer_discount_amount, 0) AS customer_discount,
           s.round_off_pct, s.round_off_cap
      FROM public.service_reception_entries e
      CROSS JOIN public.accounts_settings s
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
      LEFT JOIN LATERAL (
        SELECT sum(l.amount) FILTER (WHERE l.payment_mode <> 'round_off') AS received,
               sum(l.amount) FILTER (WHERE l.payment_mode = 'round_off') AS round_off
          FROM public.accounts_mechanical_payment_lines l
         WHERE l.reception_entry_id = e.id AND l.voided_at IS NULL
      ) lt ON true
     WHERE e.id = p_reception_entry_id
  ), calc AS (
    SELECT b.*,
           b.billed - b.received AS gap,
           GREATEST(b.billed - b.received - b.round_off - b.customer_discount, 0) AS owed,
           CASE WHEN b.billed IS NULL THEN NULL
                ELSE round(LEAST(b.billed * b.round_off_pct / 100, b.round_off_cap), 2) END AS lim,
           b.billed - b.received - b.customer_discount AS gap_after_discount,
           oc.id AS oc_id, oc.status AS oc_status, oc.amount AS oc_amount, oc.expected_date AS oc_expected, oc.needs_senior AS oc_senior,
           lr.status AS last_status,
           gp.id AS gp_id, gp.gp_number AS gp_no
      FROM base b
      LEFT JOIN LATERAL (
        SELECT r.id, r.status, r.amount, r.expected_date, r.needs_senior
          FROM public.accounts_credit_requests r
         WHERE r.reception_entry_id = b.rid AND r.status IN ('requested', 'approved')
         LIMIT 1
      ) oc ON true
      LEFT JOIN LATERAL (
        SELECT r.status
          FROM public.accounts_credit_requests r
         WHERE r.reception_entry_id = b.rid
         ORDER BY r.requested_at DESC, r.id DESC
         LIMIT 1
      ) lr ON true
      LEFT JOIN LATERAL (
        SELECT g.id, g.gp_number
          FROM public.accounts_gatepasses g
         WHERE g.reception_entry_id = b.rid AND g.cancelled_at IS NULL
         LIMIT 1
      ) gp ON true
  ), st AS (
    SELECT c.*,
           (CASE
              WHEN c.billed IS NULL THEN 'awaiting_payment'
              WHEN c.billed = 0 THEN CASE WHEN c.nc IS NOT NULL THEN 'no_charge' ELSE 'awaiting_payment' END
              WHEN c.owed <= 0 THEN
                CASE
                  WHEN c.gap > 0 AND c.gap_after_discount > 0 AND c.gap_after_discount <= c.lim AND c.round_off >= c.gap_after_discount
                    THEN 'settled_round_off'
                  ELSE 'settled'
                END
              WHEN c.gap_after_discount > 0 AND c.gap_after_discount <= c.lim AND c.round_off >= c.gap_after_discount THEN 'settled_round_off'
              WHEN c.oc_status = 'requested' THEN 'credit_requested'
              WHEN c.oc_status = 'approved' THEN 'on_credit'
              WHEN c.last_status = 'rejected' AND c.gap_after_discount > c.lim THEN 'credit_rejected'
              WHEN c.received > 0 AND c.gap_after_discount > c.lim THEN 'part_paid'
              ELSE 'awaiting_payment'
            END)::public.accounts_desk_status AS st
      FROM calc c
  )
  SELECT st.rid, st.st, st.billed, st.received, st.round_off, st.customer_discount, st.gap, st.owed, st.lim, st.inv_no, st.nc,
         st.gp_id, st.gp_no, st.oc_id, st.oc_status, st.oc_amount, st.oc_expected, st.oc_senior,
         COALESCE(st.billed > 0 AND st.st <> 'no_charge', false),
         COALESCE(st.st IN ('settled', 'settled_round_off') AND st.received > 0, false),
         COALESCE(st.st IN ('settled', 'settled_round_off', 'no_charge', 'on_credit')
                  AND st.gp_id IS NULL
                  AND (st.billed = 0 OR NULLIF(btrim(st.inv_no), '') IS NOT NULL), false),
         st.gp_id IS NOT NULL,
         COALESCE(st.st IN ('awaiting_payment', 'part_paid', 'credit_rejected') AND st.billed > 0 AND st.gap_after_discount > st.lim, false)
    FROM st;
$$;

REVOKE EXECUTE ON FUNCTION public.accounts_row_status_internal(bigint) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounts_mechanical_recalc(p_reception_entry_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_received numeric;
  v_round numeric;
  v_discount numeric;
  v_status text;
  r record;
BEGIN
  SELECT * INTO v_inv
    FROM public.accounts_mechanical_invoices
   WHERE reception_entry_id = p_reception_entry_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_discount := public.accounts_customer_discount_sum('mechanical', p_reception_entry_id);

  SELECT COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode <> 'round_off'), 0),
         COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode = 'round_off'), 0)
    INTO v_received, v_round
    FROM public.accounts_mechanical_payment_lines l
   WHERE l.reception_entry_id = p_reception_entry_id
     AND l.voided_at IS NULL;

  IF v_inv.billed_amount IS NULL THEN
    v_status := 'pending';
  ELSIF v_inv.billed_amount = 0 THEN
    v_status := 'received';
  ELSIF v_received + v_round + v_discount <= 0 THEN
    v_status := 'pending';
  ELSIF v_received + v_round + v_discount < v_inv.billed_amount THEN
    v_status := 'partial';
  ELSE
    v_status := 'received';
  END IF;

  SELECT * INTO r FROM public.accounts_row_status_internal(p_reception_entry_id);

  IF r.status IN ('settled', 'settled_round_off') AND r.credit_request_id IS NOT NULL THEN
    UPDATE public.accounts_credit_requests
       SET status = 'closed',
           closed_at = clock_timestamp(),
           closed_reason = CASE WHEN r.credit_status = 'approved' THEN 'collected in full' ELSE 'paid in full before a decision' END,
           decided_at = COALESCE(decided_at, clock_timestamp())
     WHERE id = r.credit_request_id
       AND status IN ('requested', 'approved');
    IF FOUND THEN
      PERFORM public.accounts_audit('credit_request', r.credit_request_id::text, p_reception_entry_id, 'auto_close',
        jsonb_build_object('status', r.credit_status),
        jsonb_build_object('status', 'closed', 'desk_status', r.status));
    END IF;
  END IF;

  UPDATE public.accounts_mechanical_invoices
     SET amount_received = CASE WHEN v_received = 0 THEN NULL ELSE round(v_received, 2) END,
         round_off_amount = round(v_round, 2),
         customer_discount_amount = round(v_discount, 2),
         payment_status = v_status,
         desk_status = r.status,
         desk_status_at = CASE WHEN desk_status IS DISTINCT FROM r.status THEN clock_timestamp() ELSE desk_status_at END,
         updated_at = now()
   WHERE id = v_inv.id;
END;
$$;

-- ── 4. Bodyshop recalc (customer discount only) ─────────────────────────────
CREATE OR REPLACE FUNCTION public.recalc_bodyshop_settlement(p_settlement_id bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_h public.bodyshop_settlements%ROWTYPE;
  v_released numeric(14,2);
  v_waived numeric(14,2);
  v_posted numeric(14,2);
  v_discount numeric(14,2);
  v_diff numeric(14,2);
  v_kind text;
  v_ins_due numeric(14,2);
  v_cust_rem numeric(14,2);
  v_do_pay text;
  v_cust_pay text;
  v_overall text;
  v_pay_type text;
  v_eff_do numeric(14,2);
BEGIN
  SELECT * INTO v_h FROM public.bodyshop_settlements WHERE id = p_settlement_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement % not found', p_settlement_id USING ERRCODE = 'P0002';
  END IF;

  v_pay_type := public.bodyshop_card_payment_type(v_h.repair_card_id);
  v_discount := public.accounts_customer_discount_sum('bodyshop', v_h.repair_card_id::bigint);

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
    v_discount := 0;
  END IF;

  v_ins_due := CASE
    WHEN v_h.do_amount IS NULL THEN NULL
    ELSE GREATEST(round(v_h.do_amount - v_released - v_waived, 2), 0)
  END;
  v_cust_rem := CASE
    WHEN v_diff IS NULL THEN NULL
    WHEN v_kind = 'none' THEN 0
    ELSE GREATEST(abs(v_diff) - v_posted - v_discount, 0)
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
  ELSIF v_h.customer_not_received AND v_posted = 0 AND v_discount = 0 THEN
    v_cust_pay := 'not_received';
  ELSIF v_cust_rem = GREATEST(abs(v_diff) - v_discount, 0) AND v_posted = 0 AND v_discount = 0 THEN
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

  UPDATE public.bodyshop_settlements
     SET customer_diff_amount = v_diff,
         customer_settlement_kind = v_kind,
         do_released_amount = v_released,
         insurance_due_amount = v_ins_due,
         customer_posted_amount = v_posted,
         customer_discount_amount = round(v_discount, 2),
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

-- ── 5. Apply / reverse / list RPCs ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_actor_name()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT COALESCE(
    (SELECT COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.email), ''))
       FROM public.users u WHERE u.id = auth.uid()),
    NULLIF(auth.jwt() ->> 'email', ''),
    auth.uid()::text
  )
$$;

CREATE OR REPLACE FUNCTION public.accounts_apply_customer_discount(
  p_source text,
  p_source_id bigint,
  p_amount numeric,
  p_approved_by_name text,
  p_remark text,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_amount numeric(14,2);
  v_approved text := nullif(btrim(COALESCE(p_approved_by_name, '')), '');
  v_remark text := nullif(btrim(COALESCE(p_remark, '')), '');
  v_key text := nullif(btrim(COALESCE(p_idempotency_key, '')), '');
  v_existing_id bigint;
  v_row public.accounts_customer_discounts%ROWTYPE;
  v_outstanding numeric(14,2);
  v_rid bigint;
  v_card_id integer;
  v_settlement_id bigint;
  v_actor_name text;
BEGIN
  PERFORM public.accounts_require_modify();

  IF p_source NOT IN ('mechanical', 'bodyshop') THEN
    RAISE EXCEPTION 'source must be mechanical or bodyshop' USING ERRCODE = '22023';
  END IF;
  IF p_source_id IS NULL OR p_source_id <= 0 THEN
    RAISE EXCEPTION 'invalid source_id' USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_amount := round(p_amount::numeric, 2);
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'amount is not a number' USING ERRCODE = '22023';
  END;
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'discount amount must be greater than 0' USING ERRCODE = '23514';
  END IF;
  IF v_approved IS NULL OR length(v_approved) < 2 THEN
    RAISE EXCEPTION 'Discount approved by (name) is required' USING ERRCODE = '23514';
  END IF;
  IF v_remark IS NULL OR length(v_remark) < 3 THEN
    RAISE EXCEPTION 'Remark / reason is required (min 3 characters)' USING ERRCODE = '23514';
  END IF;

  IF v_key IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.accounts_customer_discounts WHERE idempotency_key = v_key;
    IF v_existing_id IS NOT NULL THEN
      SELECT to_jsonb(d) INTO v_row FROM public.accounts_customer_discounts d WHERE d.id = v_existing_id;
      RETURN jsonb_build_object('discount', v_row, 'duplicate', true);
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_source || ':' || p_source_id::text));

  v_actor_name := public.accounts_actor_name();

  IF p_source = 'mechanical' THEN
    v_rid := p_source_id;
    PERFORM public.accounts_mechanical_recalc(v_rid);
    SELECT public.accounts_mechanical_remaining_amount(
             inv.billed_amount,
             COALESCE(inv.amount_received, 0),
             COALESCE(inv.round_off_amount, 0),
             public.accounts_customer_discount_sum('mechanical', v_rid)
           )
      INTO v_outstanding
      FROM public.accounts_mechanical_invoices inv
     WHERE inv.reception_entry_id = v_rid
     FOR UPDATE;
    IF v_outstanding IS NULL THEN
      RAISE EXCEPTION 'invoice not captured for this job card' USING ERRCODE = '23514';
    END IF;
    IF v_amount > v_outstanding THEN
      RAISE EXCEPTION 'discount ₹% exceeds outstanding customer amount ₹%', v_amount, v_outstanding
        USING ERRCODE = '23514';
    END IF;
  ELSIF p_source = 'bodyshop' THEN
    v_card_id := p_source_id::integer;
    v_settlement_id := public._bodyshop_ensure_settlement(v_card_id);
    PERFORM public.recalc_bodyshop_settlement(v_settlement_id);
    SELECT customer_remaining_amount INTO v_outstanding
      FROM public.bodyshop_settlements
     WHERE id = v_settlement_id
     FOR UPDATE;
    IF v_outstanding IS NULL OR v_outstanding <= 0 THEN
      RAISE EXCEPTION 'no customer amount outstanding to discount' USING ERRCODE = '23514';
    END IF;
    IF v_amount > v_outstanding THEN
      RAISE EXCEPTION 'discount ₹% exceeds outstanding customer amount ₹%', v_amount, v_outstanding
        USING ERRCODE = '23514';
    END IF;
  END IF;

  INSERT INTO public.accounts_customer_discounts (
    source, source_id, amount, approved_by_name, remark,
    entered_by_id, entered_by_name, idempotency_key
  ) VALUES (
    p_source, p_source_id, v_amount, v_approved, v_remark,
    auth.uid(), v_actor_name, v_key
  )
  RETURNING * INTO v_row;

  IF p_source = 'mechanical' THEN
    PERFORM public.accounts_mechanical_recalc(v_rid);
    PERFORM public.accounts_audit('customer_discount', v_row.id::text, v_rid, 'apply', NULL,
      jsonb_build_object('amount', v_amount, 'approved_by', v_approved, 'remark', v_remark));
  ELSE
    PERFORM public.recalc_bodyshop_settlement(v_settlement_id);
    PERFORM public.accounts_audit('customer_discount', v_row.id::text, NULL, 'apply',
      NULL, jsonb_build_object('repair_card_id', v_card_id, 'amount', v_amount, 'approved_by', v_approved, 'remark', v_remark));
  END IF;

  RETURN jsonb_build_object(
    'discount', to_jsonb(v_row),
    'duplicate', false,
    'status', CASE WHEN p_source = 'mechanical' THEN public.accounts_status_json(v_rid) ELSE NULL END,
    'settlement', CASE WHEN p_source = 'bodyshop' THEN public.get_bodyshop_settlement(v_card_id) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_reverse_customer_discount(
  p_discount_id bigint,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_row public.accounts_customer_discounts%ROWTYPE;
  v_reason text := nullif(btrim(COALESCE(p_reason, '')), '');
  v_actor_name text;
  v_settlement_id bigint;
BEGIN
  PERFORM public.accounts_require_modify();
  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Reversal reason is required (min 3 characters)' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_row FROM public.accounts_customer_discounts WHERE id = p_discount_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'discount entry % not found', p_discount_id USING ERRCODE = 'P0002';
  END IF;
  IF v_row.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'discount entry already reversed' USING ERRCODE = '23514';
  END IF;

  v_actor_name := public.accounts_actor_name();
  UPDATE public.accounts_customer_discounts
     SET reversed_at = clock_timestamp(),
         reversed_by_id = auth.uid(),
         reversed_by_name = v_actor_name,
         reversal_reason = v_reason
   WHERE id = p_discount_id;

  IF v_row.source = 'mechanical' THEN
    PERFORM public.accounts_mechanical_recalc(v_row.source_id);
    PERFORM public.accounts_audit('customer_discount', v_row.id::text, v_row.source_id, 'reverse',
      jsonb_build_object('amount', v_row.amount), jsonb_build_object('reason', v_reason));
    RETURN jsonb_build_object('discount_id', p_discount_id, 'status', public.accounts_status_json(v_row.source_id));
  END IF;

  v_settlement_id := public._bodyshop_ensure_settlement(v_row.source_id::integer);
  PERFORM public.recalc_bodyshop_settlement(v_settlement_id);
  PERFORM public.accounts_audit('customer_discount', v_row.id::text, NULL, 'reverse',
    jsonb_build_object('amount', v_row.amount), jsonb_build_object('repair_card_id', v_row.source_id, 'reason', v_reason));
  RETURN jsonb_build_object('discount_id', p_discount_id, 'settlement', public.get_bodyshop_settlement(v_row.source_id::integer));
END;
$$;

CREATE OR REPLACE FUNCTION public.list_accounts_customer_discounts(p_source text, p_source_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  IF p_source NOT IN ('mechanical', 'bodyshop') THEN
    RAISE EXCEPTION 'source must be mechanical or bodyshop' USING ERRCODE = '22023';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(d) ORDER BY d.created_at, d.id)
      FROM public.accounts_customer_discounts d
     WHERE d.source = p_source AND d.source_id = p_source_id
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.accounts_apply_customer_discount(text, bigint, numeric, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounts_apply_customer_discount(text, bigint, numeric, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.accounts_reverse_customer_discount(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounts_reverse_customer_discount(bigint, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_accounts_customer_discounts(text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_accounts_customer_discounts(text, bigint) TO authenticated, service_role;

-- ── 6. Capture payment: round-off respects existing discounts ─────────────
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
  v_discount numeric;
  v_after numeric;
  v_override text := NULLIF(btrim(COALESCE(p_override_reason, '')), '');
  v_eff date;
  v_actor_email text;
  v_new public.accounts_mechanical_payment_lines%ROWTYPE;
  v_ids bigint[] := ARRAY[]::bigint[];
  v_last_date date;
  v_lim numeric;
  v_uncovered numeric;
  v_gap numeric;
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
  v_discount := COALESCE(v_inv.customer_discount_amount, public.accounts_customer_discount_sum('mechanical', p_reception_entry_id));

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
  IF v_total > 0 AND v_after + v_discount > v_inv.billed_amount AND v_after > v_inv.billed_amount THEN
    IF v_override IS NULL THEN
      RAISE EXCEPTION 'total received ₹% exceeds billed ₹%; an override reason is required', v_after, v_inv.billed_amount
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_total > 0 AND v_after > v_inv.billed_amount THEN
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
  v_gap := v_inv.billed_amount - v_after - v_discount;
  v_uncovered := v_gap - v_round;

  IF v_gap > 0 AND v_gap <= v_lim AND v_uncovered > 0 THEN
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
      v_gap, v_lim USING ERRCODE = '23514';
  END IF;

  RETURN jsonb_build_object('line_ids', to_jsonb(v_ids), 'status', public.accounts_status_json(p_reception_entry_id));
END;
$$;

-- ── 7. List / export / summary / payment inbox ─────────────────────────────
DROP FUNCTION IF EXISTS public.accounts_mechanical_case_row_json(bigint, boolean);
DROP FUNCTION IF EXISTS public.accounts_mechanical_case_row_json(bigint);

CREATE FUNCTION public.accounts_mechanical_case_row_json(p_reception_entry_id bigint, p_with_status boolean DEFAULT true)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT to_jsonb(x) || CASE WHEN p_with_status
                             THEN jsonb_build_object('status', (SELECT to_jsonb(s) FROM public.accounts_row_status_internal(p_reception_entry_id) s))
                             ELSE '{}'::jsonb END
    FROM (
      SELECT
        e.id AS reception_entry_id, e.jc_number, e.reg_number, e.model, e.service_type,
        e.sa_name, e.sa_display_name, e.sa_employee_code, e.branch, e.owner_name, e.owner_phone,
        e.invoice_done_at, e.invoice_done_by, e.created_at,
        e.invoice_storage_path, e.invoice_file_name, e.invoice_drive_url, e.expected_invoice_amount,
        COALESCE(e.gate_pass_issued, false) AS gate_pass_issued, e.gate_pass_number,
        inv.invoice_number, inv.invoice_date, inv.billed_amount, inv.payment_status, inv.amount_received,
        public.accounts_mechanical_remaining_amount(
          inv.billed_amount,
          COALESCE(inv.amount_received, 0),
          COALESCE(inv.round_off_amount, 0),
          COALESCE(inv.customer_discount_amount, 0)
        ) AS remaining_amount,
        COALESCE(inv.customer_discount_amount, 0) AS customer_discount_amount,
        inv.payment_notes, inv.captured_by, inv.captured_at, inv.updated_at AS invoice_updated_at,
        COALESCE(inv.keep_on_credit, false) AS keep_on_credit,
        inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at,
        inv.keep_on_credit_revoked_by, inv.keep_on_credit_revoked_at,
        public.accounts_mechanical_invoice_gatepass_reason(
          inv.billed_amount, COALESCE(inv.amount_received, 0) + COALESCE(inv.round_off_amount, 0), COALESCE(inv.keep_on_credit, false),
          inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at
        ) AS gatepass_reason,
        inv.no_charge_reason, inv.no_charge_by_name, inv.no_charge_at,
        COALESCE(inv.desk_status, 'awaiting_payment') AS desk_status,
        COALESCE(inv.amount_received, 0) AS received_actual,
        COALESCE(inv.round_off_amount, 0) AS round_off_amount,
        (SELECT count(*) FROM public.accounts_mechanical_payment_lines l
          WHERE l.reception_entry_id = e.id AND l.voided_at IS NULL AND l.payment_mode <> 'round_off') AS receipt_line_count,
        COALESCE(inv.desk_status IN ('settled', 'settled_round_off') AND COALESCE(inv.amount_received, 0) > 0, false) AS can_receipt
      FROM public.service_reception_entries e
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
      WHERE e.id = p_reception_entry_id
    ) x;
$$;

CREATE OR REPLACE FUNCTION public.accounts_bodyshop_case_row_json(p_repair_card_id integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT to_jsonb(x)
    FROM (
      SELECT
        s.repair_card_id, s.job_card_no, c.reg_number, c.customer_name, c.branch, c.sa_name,
        c.insurance_company, c.insurance_policy_no, c.overall_status, c.current_stage,
        s.invoice_number, s.invoice_date, s.invoice_amount, c.billed_amount, s.invoice_account,
        s.customer_diff_amount, s.customer_settlement_kind, s.customer_posted_amount,
        s.customer_remaining_amount, s.customer_discount_amount, s.customer_payment_status,
        s.do_amount, s.do_status, s.do_released_amount, s.insurance_due_amount, s.do_payment_status,
        s.outstanding_amount, s.derived_payment_status,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id', l.id, 'repair_card_id', l.repair_card_id, 'party', l.party, 'line_type', l.line_type,
                   'component', l.component, 'amount', l.amount, 'payment_mode', l.payment_mode,
                   'txn_date', l.txn_date, 'reference', l.reference, 'voucher_no', l.voucher_no,
                   'is_reversed', l.is_reversed) ORDER BY l.id)
            FROM public.bodyshop_settlement_lines l
           WHERE l.repair_card_id = s.repair_card_id
             AND l.party = 'customer' AND l.line_type = 'receipt' AND l.component = 'CUSTOMER' AND NOT l.is_reversed
        ), '[]'::jsonb) AS receipt_lines
      FROM public.bodyshop_settlements s
      JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
     WHERE s.repair_card_id = p_repair_card_id
    ) x;
$$;

CREATE OR REPLACE FUNCTION public.accounts_mechanical_summary(
  p_from timestamptz,
  p_to timestamptz,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_status text[] DEFAULT NULL,
  p_desk_status text[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_cases jsonb;
  v_desk jsonb;
  v_modes jsonb;
  v_from_d date := COALESCE((p_from AT TIME ZONE 'Asia/Kolkata')::date, '-infinity'::date);
  v_to_d date := COALESCE((p_to AT TIME ZONE 'Asia/Kolkata')::date, 'infinity'::date);
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  WITH c AS (
    SELECT inv.billed_amount, COALESCE(inv.amount_received, 0) AS received,
           COALESCE(inv.round_off_amount, 0) AS round_off,
           COALESCE(inv.customer_discount_amount, 0) AS customer_discount,
           inv.payment_status, COALESCE(inv.desk_status, 'awaiting_payment') AS desk_status,
           public.accounts_mechanical_remaining_amount(
             inv.billed_amount,
             COALESCE(inv.amount_received, 0),
             COALESCE(inv.round_off_amount, 0),
             COALESCE(inv.customer_discount_amount, 0)
           ) AS outstanding
      FROM public.accounts_mechanical_filtered(p_from, p_to, NULL, p_sa, p_search, 'mark_done', NULL, NULL) f
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = f.reception_entry_id
  )
  SELECT jsonb_build_object(
           'count', count(*),
           'by_status', jsonb_build_object(
             'pending', count(*) FILTER (WHERE COALESCE(payment_status, 'pending') = 'pending'),
             'partial', count(*) FILTER (WHERE payment_status = 'partial'),
             'received', count(*) FILTER (WHERE payment_status = 'received'),
             'not_received', count(*) FILTER (WHERE payment_status = 'not_received')
           ),
           'billed', COALESCE(round(sum(billed_amount), 2), 0),
           'received', COALESCE(round(sum(received), 2), 0),
           'remaining', COALESCE(round(sum(outstanding), 2), 0),
           'round_off', COALESCE(round(sum(round_off), 2), 0),
           'customer_discount', COALESCE(round(sum(customer_discount), 2), 0),
           'on_credit_count', count(*) FILTER (WHERE desk_status = 'on_credit'),
           'on_credit_amount', COALESCE(round(sum(outstanding) FILTER (WHERE desk_status = 'on_credit'), 2), 0)
         ),
         (SELECT jsonb_object_agg(s, COALESCE(n, 0))
            FROM unnest(enum_range(NULL::public.accounts_desk_status)) s
            LEFT JOIN (SELECT desk_status, count(*) n FROM c GROUP BY desk_status) d ON d.desk_status = s)
    INTO v_cases, v_desk
    FROM c;

  SELECT jsonb_build_object(
           'cash', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'cash'), 2), 0),
           'upi', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'upi'), 2), 0),
           'card', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'card'), 2), 0),
           'neft', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'neft'), 2), 0),
           'cheque', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'cheque'), 2), 0),
           'legacy', COALESCE(round(sum(l.amount) FILTER (WHERE l.payment_mode = 'legacy'), 2), 0)
         )
    INTO v_modes
    FROM public.accounts_mechanical_payment_lines l
   WHERE public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) >= v_from_d
     AND public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) < v_to_d
     AND l.voided_at IS NULL
     AND l.payment_mode <> 'round_off'
     AND EXISTS (
       SELECT 1 FROM public.accounts_mechanical_filtered(NULL, NULL, p_status, p_sa, p_search, 'mark_done', NULL, p_desk_status) f
        WHERE f.reception_entry_id = l.reception_entry_id
     );

  RETURN v_cases || jsonb_build_object('desk', v_desk, 'modes', v_modes);
END;
$$;

DROP FUNCTION IF EXISTS public._payment_inbox_dues();

CREATE OR REPLACE FUNCTION public._payment_inbox_dues()
RETURNS TABLE (kind text, id bigint, job_card_no text, reg_number text, customer_name text, phone text, invoice_number text,
               invoice_date date, invoice_amount numeric, due numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
  SELECT 'bodyshop', c.id::bigint, c.job_card_no, c.reg_number, c.customer_name, right(regexp_replace(coalesce(c.customer_phone, ''), '\D', '', 'g'), 10),
         s.invoice_number, s.invoice_date, s.invoice_amount, s.customer_remaining_amount
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE s.customer_settlement_kind = 'due'
     AND s.customer_remaining_amount > 0
     AND coalesce(c.overall_status, '') <> 'cancelled'
  UNION ALL
  SELECT 'mechanical', e.id, coalesce(i.jc_number, e.jc_number), e.reg_number, e.owner_name, right(regexp_replace(coalesce(e.owner_phone, ''), '\D', '', 'g'), 10),
         i.invoice_number, i.invoice_date, i.billed_amount,
         public.accounts_mechanical_remaining_amount(
           i.billed_amount,
           coalesce(l.got, 0),
           coalesce(l.ro, 0),
           coalesce(i.customer_discount_amount, public.accounts_customer_discount_sum('mechanical', e.id))
         )
    FROM public.accounts_mechanical_invoices i
    JOIN public.service_reception_entries e ON e.id = i.reception_entry_id
    LEFT JOIN LATERAL (
      SELECT sum(x.amount) FILTER (WHERE x.payment_mode <> 'round_off') AS got,
             sum(x.amount) FILTER (WHERE x.payment_mode = 'round_off') AS ro
        FROM public.accounts_mechanical_payment_lines x
       WHERE x.reception_entry_id = e.id AND x.voided_at IS NULL
    ) l ON true
   WHERE i.billed_amount > 0
     AND i.no_charge_reason IS NULL
     AND public.accounts_mechanical_remaining_amount(
           i.billed_amount, coalesce(l.got, 0), coalesce(l.ro, 0),
           coalesce(i.customer_discount_amount, public.accounts_customer_discount_sum('mechanical', e.id))
         ) > 0
$$;

-- Backfill cached discount columns
UPDATE public.accounts_mechanical_invoices inv
   SET customer_discount_amount = sub.tot
  FROM (
    SELECT source_id AS rid, public.accounts_customer_discount_sum('mechanical', source_id) AS tot
      FROM public.accounts_customer_discounts
     WHERE source = 'mechanical' AND reversed_at IS NULL
     GROUP BY source_id
  ) sub
 WHERE inv.reception_entry_id = sub.rid;

UPDATE public.bodyshop_settlements s
   SET customer_discount_amount = sub.tot
  FROM (
    SELECT source_id AS cid, public.accounts_customer_discount_sum('bodyshop', source_id) AS tot
      FROM public.accounts_customer_discounts
     WHERE source = 'bodyshop' AND reversed_at IS NULL
     GROUP BY source_id
  ) sub
 WHERE s.repair_card_id = sub.cid::integer;

COMMIT;