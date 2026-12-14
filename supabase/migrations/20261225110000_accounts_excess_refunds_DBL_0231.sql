-- =============================================================================
-- Accounts → Excess refunds (DBL_0231)
--
-- Invoices where the money received (DO from the insurer + customer payments in
-- cash / UPI / card / bank / cheque) is MORE than the invoice amount. The
-- difference has to go back to the customer, so Accounts lists these cases and
-- an approver marks each one Approved (refund it) or Denied (no refund, with a
-- reason).
--
-- * Mechanical: received = non-voided payment lines, without round-off and
--   discount lines; invoice amount = billed_amount.
-- * Bodyshop:   received = DO released (insurer) + customer posted amount;
--   invoice amount = invoice_amount on the settlement.
--
-- New: table accounts_excess_refunds (one decision per invoice),
--      list_accounts_excess_refunds(), accounts_decide_excess_refund(),
--      accounts_reopen_excess_refund().
-- Approving / denying needs Accounts Credit Approve (or admin).
-- Nothing here changes payments, settlements or invoices.
-- =============================================================================

-- ── 1. Decisions ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.accounts_excess_refunds (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('mechanical', 'bodyshop')),
  -- mechanical: service_reception_entries.id; bodyshop: bodyshop_repair_cards.id
  source_id bigint NOT NULL,
  invoice_number text,
  invoice_amount numeric(14, 2),
  received_amount numeric(14, 2),
  excess_amount numeric(14, 2) NOT NULL,
  status text NOT NULL CHECK (status IN ('approved', 'denied')),
  note text,
  decided_by uuid,
  decided_by_name text,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT accounts_excess_refunds_one_per_invoice UNIQUE (source, source_id),
  CONSTRAINT accounts_excess_refunds_deny_needs_note CHECK (status <> 'denied' OR NULLIF(btrim(COALESCE(note, '')), '') IS NOT NULL)
);

ALTER TABLE public.accounts_excess_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.accounts_excess_refunds FROM anon, authenticated;
GRANT SELECT ON TABLE public.accounts_excess_refunds TO authenticated;
DROP POLICY IF EXISTS accounts_excess_refunds_select ON public.accounts_excess_refunds;
CREATE POLICY accounts_excess_refunds_select ON public.accounts_excess_refunds
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));

-- ── 2. Current excess per invoice (internal) ────────────────────────────────
-- One row per invoice with received above the invoice amount by ₹500 or more
-- (smaller differences are ignored).
CREATE OR REPLACE FUNCTION public.accounts_excess_candidates()
RETURNS TABLE (
  source text,
  source_id bigint,
  jc_number text,
  invoice_number text,
  invoice_date date,
  customer_name text,
  customer_phone text,
  reg_number text,
  sa_name text,
  insurance_company text,
  invoice_amount numeric,
  do_received numeric,
  customer_received numeric,
  cash_received numeric,
  total_received numeric,
  excess_amount numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  WITH mech AS (
    SELECT i.reception_entry_id,
           COALESCE(sum(l.amount), 0) AS recv,
           COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode = 'cash'), 0) AS cash
      FROM public.accounts_mechanical_invoices i
      JOIN public.accounts_mechanical_payment_lines l ON l.mechanical_invoice_id = i.id
     WHERE i.billed_amount > 0
       AND l.voided_at IS NULL
       AND l.payment_mode <> 'round_off'
       AND NOT public.accounts_mechanical_is_discount_line(l.reference)
     GROUP BY i.reception_entry_id
  )
  SELECT 'mechanical'::text,
         e.id::bigint,
         e.jc_number,
         i.invoice_number,
         i.invoice_date,
         e.owner_name,
         e.owner_phone,
         e.reg_number,
         e.sa_name,
         NULL::text,
         i.billed_amount,
         0::numeric,
         m.recv,
         m.cash,
         m.recv,
         round(m.recv - i.billed_amount, 2)
    FROM mech m
    JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = m.reception_entry_id
    JOIN public.service_reception_entries e ON e.id = m.reception_entry_id
   WHERE m.recv - i.billed_amount >= 500
  UNION ALL
  SELECT 'bodyshop'::text,
         s.repair_card_id::bigint,
         s.job_card_no,
         s.invoice_number,
         s.invoice_date::date,
         c.customer_name,
         NULL::text,
         c.reg_number,
         c.sa_name,
         c.insurance_company,
         s.invoice_amount,
         COALESCE(s.do_released_amount, 0),
         COALESCE(s.customer_posted_amount, 0),
         COALESCE((
           SELECT sum(l.amount)
             FROM public.bodyshop_settlement_lines l
            WHERE l.repair_card_id = s.repair_card_id
              AND l.party = 'customer' AND l.line_type = 'receipt' AND l.component = 'CUSTOMER'
              AND NOT l.is_reversed AND lower(COALESCE(l.payment_mode, '')) = 'cash'
         ), 0),
         COALESCE(s.do_released_amount, 0) + COALESCE(s.customer_posted_amount, 0),
         round(COALESCE(s.do_released_amount, 0) + COALESCE(s.customer_posted_amount, 0) - s.invoice_amount, 2)
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE s.invoice_amount > 0
     AND COALESCE(s.do_released_amount, 0) + COALESCE(s.customer_posted_amount, 0) - s.invoice_amount >= 500;
$$;

REVOKE ALL ON FUNCTION public.accounts_excess_candidates() FROM PUBLIC, anon, authenticated;

-- ── 3. List for the Accounts page ───────────────────────────────────────────
-- p_status: 'pending' (no decision yet) | 'approved' | 'denied' | 'all'
-- p_source: 'mechanical' | 'bodyshop' | NULL (both)
-- Decided rows stay listed even if the excess later changes; 'excess_now' is
-- today's figure and 'excess_amount' (on decided rows) the figure at decision.
CREATE OR REPLACE FUNCTION public.list_accounts_excess_refunds(
  p_status text DEFAULT 'pending',
  p_source text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_status text := COALESCE(NULLIF(btrim(p_status), ''), 'pending');
  v_source text := NULLIF(btrim(COALESCE(p_source, '')), '');
  v_pat text := public.accounts_search_pattern(p_search);
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_result jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  IF v_status NOT IN ('pending', 'approved', 'denied', 'all') THEN
    RAISE EXCEPTION 'p_status must be pending, approved, denied or all' USING ERRCODE = '22023';
  END IF;
  IF v_source IS NOT NULL AND v_source NOT IN ('mechanical', 'bodyshop') THEN
    RAISE EXCEPTION 'p_source must be mechanical or bodyshop' USING ERRCODE = '22023';
  END IF;

  WITH cand AS MATERIALIZED (
    SELECT * FROM public.accounts_excess_candidates()
  ),
  -- Every candidate, plus decided invoices whose excess has since gone away.
  base AS MATERIALIZED (
    SELECT c.source, c.source_id, c.jc_number, c.invoice_number, c.invoice_date, c.customer_name,
           c.customer_phone, c.reg_number, c.sa_name, c.insurance_company, c.invoice_amount,
           c.do_received, c.customer_received, c.cash_received, c.total_received,
           c.excess_amount AS excess_now,
           d.id AS decision_id, d.status AS decision_status, d.excess_amount AS decided_excess,
           d.note, d.decided_by_name, d.decided_at
      FROM cand c
      LEFT JOIN public.accounts_excess_refunds d ON d.source = c.source AND d.source_id = c.source_id
    UNION ALL
    SELECT d.source, d.source_id,
           COALESCE(e.jc_number, s.job_card_no), d.invoice_number,
           COALESCE(i.invoice_date, s.invoice_date::date),
           COALESCE(e.owner_name, bc.customer_name), e.owner_phone,
           COALESCE(e.reg_number, bc.reg_number), COALESCE(e.sa_name, bc.sa_name), bc.insurance_company,
           d.invoice_amount, NULL::numeric, NULL::numeric, NULL::numeric, d.received_amount,
           0::numeric,
           d.id, d.status, d.excess_amount, d.note, d.decided_by_name, d.decided_at
      FROM public.accounts_excess_refunds d
      LEFT JOIN public.service_reception_entries e ON d.source = 'mechanical' AND e.id = d.source_id
      LEFT JOIN public.accounts_mechanical_invoices i ON d.source = 'mechanical' AND i.reception_entry_id = d.source_id
      LEFT JOIN public.bodyshop_settlements s ON d.source = 'bodyshop' AND s.repair_card_id = d.source_id
      LEFT JOIN public.bodyshop_repair_cards bc ON d.source = 'bodyshop' AND bc.id = d.source_id
     WHERE NOT EXISTS (SELECT 1 FROM cand c WHERE c.source = d.source AND c.source_id = d.source_id)
  ),
  scoped AS MATERIALIZED (
    SELECT * FROM base b
     WHERE (v_source IS NULL OR b.source = v_source)
       AND (v_pat IS NULL
            OR b.jc_number ILIKE v_pat OR b.invoice_number ILIKE v_pat
            OR b.customer_name ILIKE v_pat OR b.reg_number ILIKE v_pat)
  ),
  f AS MATERIALIZED (
    SELECT * FROM scoped s
     WHERE v_status = 'all'
        OR (v_status = 'pending' AND s.decision_id IS NULL)
        OR s.decision_status = v_status
  ),
  page AS (
    SELECT * FROM f
     ORDER BY f.invoice_date DESC NULLS LAST, f.source, f.source_id DESC
     LIMIT v_limit OFFSET v_offset
  )
  SELECT jsonb_build_object(
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY page.invoice_date DESC NULLS LAST, page.source, page.source_id DESC) FROM page), '[]'::jsonb),
    'total', (SELECT count(*) FROM f),
    'counts', jsonb_build_object(
      'pending', (SELECT count(*) FROM scoped WHERE decision_id IS NULL),
      'approved', (SELECT count(*) FROM scoped WHERE decision_status = 'approved'),
      'denied', (SELECT count(*) FROM scoped WHERE decision_status = 'denied'),
      'all', (SELECT count(*) FROM scoped)
    ),
    'pending_amount', (SELECT COALESCE(sum(excess_now), 0) FROM scoped WHERE decision_id IS NULL),
    'approved_amount', (SELECT COALESCE(sum(decided_excess), 0) FROM scoped WHERE decision_status = 'approved'),
    'can_decide', public.accounts_has_permission('accounts_credit_approve'),
    'limit', v_limit,
    'offset', v_offset
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- ── 4. Approve / deny ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_decide_excess_refund(
  p_source text,
  p_source_id bigint,
  p_approve boolean,
  p_note text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_c record;
  v_row public.accounts_excess_refunds%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_approve IS NULL THEN
    RAISE EXCEPTION 'p_approve is required' USING ERRCODE = '22023';
  END IF;
  IF NOT public.accounts_has_permission('accounts_credit_approve') THEN
    RAISE EXCEPTION 'permission denied: requires Accounts Credit Approve' USING ERRCODE = '42501';
  END IF;
  IF NOT p_approve AND v_note IS NULL THEN
    RAISE EXCEPTION 'a reason is required to deny' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_c FROM public.accounts_excess_candidates() c
   WHERE c.source = p_source AND c.source_id = p_source_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no excess payment on this invoice any more: refresh the list' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (SELECT 1 FROM public.accounts_excess_refunds WHERE source = p_source AND source_id = p_source_id) THEN
    RAISE EXCEPTION 'this invoice is already decided: refresh the list' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.accounts_excess_refunds
    (source, source_id, invoice_number, invoice_amount, received_amount, excess_amount,
     status, note, decided_by, decided_by_name)
  VALUES
    (p_source, p_source_id, v_c.invoice_number, v_c.invoice_amount, v_c.total_received, v_c.excess_amount,
     CASE WHEN p_approve THEN 'approved' ELSE 'denied' END, v_note, auth.uid(),
     public.accounts_mechanical_actor_label())
  RETURNING * INTO v_row;

  PERFORM public.accounts_audit('excess_refund', v_row.id::text,
    CASE WHEN p_source = 'mechanical' THEN p_source_id END,
    CASE WHEN p_approve THEN 'approve' ELSE 'deny' END,
    NULL,
    to_jsonb(v_row));

  RETURN to_jsonb(v_row);
END;
$$;

-- ── 5. Reopen (undo a decision) ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_reopen_excess_refund(
  p_id bigint,
  p_reason text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_row public.accounts_excess_refunds%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT public.accounts_has_permission('accounts_credit_approve') THEN
    RAISE EXCEPTION 'permission denied: requires Accounts Credit Approve' USING ERRCODE = '42501';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'a reason is required to reopen' USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.accounts_excess_refunds WHERE id = p_id RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'decision % not found', p_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM public.accounts_audit('excess_refund', v_row.id::text,
    CASE WHEN v_row.source = 'mechanical' THEN v_row.source_id END,
    'reopen',
    to_jsonb(v_row),
    jsonb_build_object('reason', v_reason));
END;
$$;

REVOKE ALL ON FUNCTION public.list_accounts_excess_refunds(text, text, text, integer, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounts_decide_excess_refund(text, bigint, boolean, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounts_reopen_excess_refund(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_accounts_excess_refunds(text, text, text, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_decide_excess_refund(text, bigint, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_reopen_excess_refund(bigint, text) TO authenticated;
