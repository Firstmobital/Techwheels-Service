-- =============================================================================
-- Accounts desk v2 — Phase 1: performance
--
-- * pg_trgm + indexes for the Accounts list filters and search
-- * list_accounts_mechanical_cases_v2 / list_accounts_bodyshop_cases_v2:
--   server-side period, status, SA, payment-mode and search filters, paging,
--   returns { rows, total }. No hard-coded start date.
-- * accounts_mechanical_summary / accounts_bodyshop_summary: tile numbers in one call
-- * export_accounts_mechanical_cases / export_accounts_bodyshop_cases: the full
--   filtered set (cases + their payment lines) for Excel / BUSY export
-- * get_nav_badges(): one call replaces the header's four badge RPCs
--
-- The old list_accounts_*_cases() functions are kept until the new page is proven.
-- Nothing here changes stored data.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- ── Indexes ──────────────────────────────────────────────────────────────────
-- Plain (not CONCURRENTLY) because migrations run in a transaction; these tables
-- are small (≈11k / 6k / 1.1k rows) so the build lock lasts well under a second.

CREATE INDEX IF NOT EXISTS idx_sre_invoice_done_at_desc
  ON public.service_reception_entries (invoice_done_at DESC, id DESC)
  WHERE invoice_done_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sre_jc_number_trgm
  ON public.service_reception_entries USING gin (jc_number extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_sre_reg_number_trgm
  ON public.service_reception_entries USING gin (reg_number extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_sre_owner_name_trgm
  ON public.service_reception_entries USING gin (owner_name extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_accounts_mech_inv_invoice_number_trgm
  ON public.accounts_mechanical_invoices USING gin (invoice_number extensions.gin_trgm_ops);

-- Receipt-date tiles (Cash / UPI / Card in Period)
CREATE INDEX IF NOT EXISTS idx_accounts_mech_pay_received_date
  ON public.accounts_mechanical_payment_lines (payment_received_date);

-- Bodyshop
CREATE INDEX IF NOT EXISTS idx_bodyshop_settlements_invoice_date
  ON public.bodyshop_settlements (invoice_date DESC, repair_card_id DESC);
CREATE INDEX IF NOT EXISTS idx_bodyshop_settlements_invoice_number_trgm
  ON public.bodyshop_settlements USING gin (invoice_number extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_bodyshop_settlements_job_card_trgm
  ON public.bodyshop_settlements USING gin (job_card_no extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_brc_reg_number_trgm
  ON public.bodyshop_repair_cards USING gin (reg_number extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_brc_customer_name_trgm
  ON public.bodyshop_repair_cards USING gin (customer_name extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_bodyshop_settlement_lines_customer_receipt
  ON public.bodyshop_settlement_lines (repair_card_id, txn_date)
  WHERE party = 'customer' AND line_type = 'receipt' AND component = 'CUSTOMER' AND NOT is_reversed;

-- ── Small helpers ────────────────────────────────────────────────────────────
-- The SQL helpers below deliberately have no SET search_path: a SET clause stops
-- Postgres from inlining a SQL function into the calling query, which made the
-- filters run as an opaque function scan (2–5x slower). Every object they touch is
-- schema-qualified and built-ins always resolve from pg_catalog first, so they do
-- not depend on the caller's search_path.

-- '%term%' for ILIKE, with LIKE wildcards in the user's text escaped. NULL when blank.
CREATE OR REPLACE FUNCTION public.accounts_search_pattern(p_search text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN NULLIF(btrim(COALESCE(p_search, '')), '') IS NULL THEN NULL
    ELSE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%'
  END;
$$;

-- SA filter key used by the Accounts page: 'code:<EMPLOYEE CODE>' or 'name:<lower name>'.
CREATE OR REPLACE FUNCTION public.accounts_mechanical_sa_key(
  p_sa_employee_code text, p_sa_display_name text, p_sa_name text
) RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN NULLIF(upper(btrim(COALESCE(p_sa_employee_code, ''))), '') IS NOT NULL
      THEN 'code:' || upper(btrim(p_sa_employee_code))
    WHEN NULLIF(btrim(COALESCE(p_sa_display_name, p_sa_name, '')), '') IS NOT NULL
      THEN 'name:' || lower(btrim(COALESCE(p_sa_display_name, p_sa_name)))
    ELSE 'unknown'
  END;
$$;

-- Discount marker on a payment line (today's way of booking a round-off)
CREATE OR REPLACE FUNCTION public.accounts_mechanical_is_discount_line(p_reference text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(btrim(COALESCE(p_reference, ''))) = 'discount';
$$;

-- Receipt date of a payment line in Asia/Kolkata (payment_received_date, else posted_at)
CREATE OR REPLACE FUNCTION public.accounts_mechanical_line_receipt_date(p_payment_received_date date, p_posted_at timestamptz)
RETURNS date
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(p_payment_received_date, (p_posted_at AT TIME ZONE 'Asia/Kolkata')::date);
$$;

CREATE INDEX IF NOT EXISTS idx_accounts_mech_pay_receipt_date_expr
  ON public.accounts_mechanical_payment_lines (public.accounts_mechanical_line_receipt_date(payment_received_date, posted_at));

-- ── Mechanical: filtered set (internal; inlined into the callers) ────────────
-- p_from / p_to: half-open [p_from, p_to). NULL = unbounded.
-- p_date_basis:  'mark_done' (Mark Done time) | 'receipt' (a non-discount receipt dated in the period)
-- p_status:      payment_status values ('pending','partial','received','not_received'); NULL = all
-- p_payment_mode: only cases with a non-discount line in this mode (in the period when basis = receipt)
CREATE OR REPLACE FUNCTION public.accounts_mechanical_filtered(
  p_from timestamptz,
  p_to timestamptz,
  p_status text[],
  p_sa text,
  p_search text,
  p_date_basis text,
  p_payment_mode text
) RETURNS TABLE (reception_entry_id bigint, invoice_done_at timestamptz)
LANGUAGE sql
STABLE
AS $$
  SELECT e.id, e.invoice_done_at
    FROM public.service_reception_entries e
    LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
   WHERE e.invoice_done_at IS NOT NULL
     AND NULLIF(btrim(e.jc_number), '') IS NOT NULL
     AND public.is_floor_incharge_service_type(e.service_type)
     AND (
       COALESCE(p_date_basis, 'mark_done') <> 'mark_done'
       OR ((p_from IS NULL OR e.invoice_done_at >= p_from) AND (p_to IS NULL OR e.invoice_done_at < p_to))
     )
     AND (
       COALESCE(p_date_basis, 'mark_done') <> 'receipt'
       OR EXISTS (
         SELECT 1 FROM public.accounts_mechanical_payment_lines l
          WHERE l.reception_entry_id = e.id
            AND l.amount <> 0
            AND NOT public.accounts_mechanical_is_discount_line(l.reference)
            AND (p_payment_mode IS NULL OR lower(l.payment_mode) = lower(p_payment_mode))
            AND (p_from IS NULL OR public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) >= (p_from AT TIME ZONE 'Asia/Kolkata')::date)
            AND (p_to IS NULL OR public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) < (p_to AT TIME ZONE 'Asia/Kolkata')::date)
       )
     )
     AND (
       p_payment_mode IS NULL
       OR COALESCE(p_date_basis, 'mark_done') = 'receipt'
       OR EXISTS (
         SELECT 1 FROM public.accounts_mechanical_payment_lines l
          WHERE l.reception_entry_id = e.id
            AND l.amount <> 0
            AND NOT public.accounts_mechanical_is_discount_line(l.reference)
            AND lower(l.payment_mode) = lower(p_payment_mode)
       )
     )
     AND (p_status IS NULL OR COALESCE(inv.payment_status, 'pending') = ANY (p_status))
     AND (p_sa IS NULL OR public.accounts_mechanical_sa_key(e.sa_employee_code, e.sa_display_name, e.sa_name) = p_sa)
     AND (
       public.accounts_search_pattern(p_search) IS NULL
       OR e.jc_number ILIKE public.accounts_search_pattern(p_search)
       OR e.reg_number ILIKE public.accounts_search_pattern(p_search)
       OR e.owner_name ILIKE public.accounts_search_pattern(p_search)
       OR inv.invoice_number ILIKE public.accounts_search_pattern(p_search)
     );
$$;

-- One case as JSON, with payment-line aggregates. Same keys as list_accounts_mechanical_cases()
-- plus: received_actual, round_off_amount, receipt_line_count, can_receipt, gate_pass_*.
CREATE OR REPLACE FUNCTION public.accounts_mechanical_case_row_json(p_reception_entry_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT to_jsonb(x)
    FROM (
      SELECT
        e.id AS reception_entry_id, e.jc_number, e.reg_number, e.model, e.service_type,
        e.sa_name, e.sa_display_name, e.sa_employee_code, e.branch, e.owner_name, e.owner_phone,
        e.invoice_done_at, e.invoice_done_by, e.created_at,
        e.invoice_storage_path, e.invoice_file_name, e.invoice_drive_url, e.expected_invoice_amount,
        COALESCE(e.gate_pass_issued, false) AS gate_pass_issued, e.gate_pass_number,
        inv.invoice_number, inv.invoice_date, inv.billed_amount, inv.payment_status, inv.amount_received,
        public.accounts_mechanical_remaining_amount(inv.billed_amount, inv.amount_received) AS remaining_amount,
        inv.payment_notes, inv.captured_by, inv.captured_at, inv.updated_at AS invoice_updated_at,
        COALESCE(inv.keep_on_credit, false) AS keep_on_credit,
        inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at,
        inv.keep_on_credit_revoked_by, inv.keep_on_credit_revoked_at,
        public.accounts_mechanical_invoice_gatepass_reason(
          inv.billed_amount, inv.amount_received, COALESCE(inv.keep_on_credit, false),
          inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at
        ) AS gatepass_reason,
        agg.received_actual,
        agg.round_off_amount,
        agg.receipt_line_count,
        -- Receipt: invoice captured, nothing left to collect, and at least one real receipt.
        -- Same rule the page applied in the browser; computed here so it no longer depends
        -- on every payment line being downloaded first.
        (inv.id IS NOT NULL
          AND inv.billed_amount IS NOT NULL
          AND public.accounts_mechanical_remaining_amount(inv.billed_amount, inv.amount_received) <= 0
          AND agg.receipt_line_count > 0
          AND agg.received_actual > 0) AS can_receipt
      FROM public.service_reception_entries e
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(round(sum(l.amount) FILTER (WHERE NOT public.accounts_mechanical_is_discount_line(l.reference)), 2), 0) AS received_actual,
          COALESCE(round(sum(l.amount) FILTER (WHERE public.accounts_mechanical_is_discount_line(l.reference)), 2), 0) AS round_off_amount,
          count(*) FILTER (WHERE NOT public.accounts_mechanical_is_discount_line(l.reference) AND l.amount > 0) AS receipt_line_count
          FROM public.accounts_mechanical_payment_lines l
         WHERE l.reception_entry_id = e.id
      ) agg
      WHERE e.id = p_reception_entry_id
    ) x;
$$;

-- ── Mechanical list (paged) ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_accounts_mechanical_cases_v2(
  p_from timestamptz,
  p_to timestamptz,
  p_status text[] DEFAULT NULL,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_date_basis text DEFAULT 'mark_done',
  p_payment_mode text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_total bigint;
  v_rows jsonb;
  v_lines jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(p_date_basis, 'mark_done') NOT IN ('mark_done', 'receipt') THEN
    RAISE EXCEPTION 'p_date_basis must be mark_done or receipt' USING ERRCODE = '22023';
  END IF;

  WITH f AS MATERIALIZED (
    SELECT * FROM public.accounts_mechanical_filtered(p_from, p_to, p_status, p_sa, p_search, p_date_basis, p_payment_mode)
  ), page AS (
    SELECT f.reception_entry_id, f.invoice_done_at
      FROM f
     ORDER BY f.invoice_done_at DESC NULLS LAST, f.reception_entry_id DESC
     LIMIT v_limit OFFSET v_offset
  )
  SELECT (SELECT count(*) FROM f),
         COALESCE(jsonb_agg(public.accounts_mechanical_case_row_json(page.reception_entry_id)
                            ORDER BY page.invoice_done_at DESC NULLS LAST, page.reception_entry_id DESC), '[]'::jsonb)
    INTO v_total, v_rows
    FROM page;

  -- Payment lines of the rows on this page (receipt button, received amount, receipt print).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', l.id, 'reception_entry_id', l.reception_entry_id, 'mechanical_invoice_id', l.mechanical_invoice_id,
           'amount', l.amount, 'payment_mode', l.payment_mode, 'reference', l.reference, 'remark', l.remark,
           'posted_by', l.posted_by, 'posted_at', l.posted_at, 'payment_received_date', l.payment_received_date,
           'voucher_no', l.voucher_no) ORDER BY l.id), '[]'::jsonb)
    INTO v_lines
    FROM public.accounts_mechanical_payment_lines l
   WHERE l.reception_entry_id IN (SELECT (r->>'reception_entry_id')::bigint FROM jsonb_array_elements(v_rows) r);

  RETURN jsonb_build_object('rows', v_rows, 'lines', v_lines, 'total', COALESCE(v_total, 0), 'limit', v_limit, 'offset', v_offset);
END;
$$;

-- ── Mechanical summary tiles ─────────────────────────────────────────────────
-- Case tiles (counts, billed, received, remaining, round-off, on credit) use cases
-- Mark Done in the period. Cash / UPI / Card use receipts dated in the period
-- (any Mark Done date), as the page did before; p_status narrows only these mode
-- tiles, matching the page's status-card behaviour. SA dropdown: accounts_sa_options().
CREATE OR REPLACE FUNCTION public.accounts_mechanical_summary(
  p_from timestamptz,
  p_to timestamptz,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_status text[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_cases jsonb;
  v_modes jsonb;
  v_from_d date := COALESCE((p_from AT TIME ZONE 'Asia/Kolkata')::date, '-infinity'::date);
  v_to_d date := COALESCE((p_to AT TIME ZONE 'Asia/Kolkata')::date, 'infinity'::date);
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
           'count', count(*),
           'by_status', jsonb_build_object(
             'pending', count(*) FILTER (WHERE COALESCE(inv.payment_status, 'pending') = 'pending'),
             'partial', count(*) FILTER (WHERE inv.payment_status = 'partial'),
             'received', count(*) FILTER (WHERE inv.payment_status = 'received'),
             'not_received', count(*) FILTER (WHERE inv.payment_status = 'not_received')
           ),
           'billed', COALESCE(round(sum(inv.billed_amount), 2), 0),
           'received', COALESCE(round(sum(agg.received_actual), 2), 0),
           'remaining', COALESCE(round(sum(public.accounts_mechanical_remaining_amount(inv.billed_amount, inv.amount_received)), 2), 0),
           'round_off', COALESCE(round(sum(agg.round_off_amount), 2), 0),
           'on_credit_count', count(*) FILTER (
              WHERE public.accounts_mechanical_keep_on_credit_valid(inv.keep_on_credit, inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at)
                AND public.accounts_mechanical_remaining_amount(inv.billed_amount, inv.amount_received) > 0),
           'on_credit_amount', COALESCE(round(sum(public.accounts_mechanical_remaining_amount(inv.billed_amount, inv.amount_received)) FILTER (
              WHERE public.accounts_mechanical_keep_on_credit_valid(inv.keep_on_credit, inv.keep_on_credit_reason, inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at)), 2), 0)
         )
    INTO v_cases
    FROM public.accounts_mechanical_filtered(p_from, p_to, NULL, p_sa, p_search, 'mark_done', NULL) f
    LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = f.reception_entry_id
    CROSS JOIN LATERAL (
      SELECT
        COALESCE(sum(l.amount) FILTER (WHERE NOT public.accounts_mechanical_is_discount_line(l.reference)), 0) AS received_actual,
        COALESCE(sum(l.amount) FILTER (WHERE public.accounts_mechanical_is_discount_line(l.reference)), 0) AS round_off_amount
        FROM public.accounts_mechanical_payment_lines l
       WHERE l.reception_entry_id = f.reception_entry_id
    ) agg;

  -- Driven from the lines dated in the period (expression index), then checked
  -- against the case filter, so a short period stays fast however old the data is.
  SELECT jsonb_build_object(
           'cash', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'cash'), 2), 0),
           'upi', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'upi'), 2), 0),
           'card', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'card'), 2), 0),
           'bank', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'bank'), 2), 0),
           'cheque', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'cheque'), 2), 0),
           'other', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'other'), 2), 0)
         )
    INTO v_modes
    FROM public.accounts_mechanical_payment_lines l
   WHERE public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) >= v_from_d
     AND public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) < v_to_d
     AND l.amount <> 0
     AND NOT public.accounts_mechanical_is_discount_line(l.reference)
     AND EXISTS (
       SELECT 1 FROM public.accounts_mechanical_filtered(NULL, NULL, p_status, p_sa, p_search, 'mark_done', NULL) f
        WHERE f.reception_entry_id = l.reception_entry_id
     );

  RETURN v_cases || jsonb_build_object('modes', v_modes);
END;
$$;

-- ── Mechanical export: whole filtered set + its payment lines ────────────────
CREATE OR REPLACE FUNCTION public.export_accounts_mechanical_cases(
  p_from timestamptz,
  p_to timestamptz,
  p_status text[] DEFAULT NULL,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_date_basis text DEFAULT 'mark_done',
  p_payment_mode text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_max constant integer := 20000;
  v_total bigint;
  v_cases jsonb;
  v_lines jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_total
    FROM public.accounts_mechanical_filtered(p_from, p_to, p_status, p_sa, p_search, p_date_basis, p_payment_mode);
  IF v_total > v_max THEN
    RAISE EXCEPTION 'export too large (% rows); narrow the period or filters (max %)', v_total, v_max USING ERRCODE = '54000';
  END IF;

  WITH f AS MATERIALIZED (
    SELECT * FROM public.accounts_mechanical_filtered(p_from, p_to, p_status, p_sa, p_search, p_date_basis, p_payment_mode)
  )
  SELECT
    (SELECT COALESCE(jsonb_agg(public.accounts_mechanical_case_row_json(f.reception_entry_id)
                               ORDER BY f.invoice_done_at DESC NULLS LAST, f.reception_entry_id DESC), '[]'::jsonb) FROM f),
    (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.reception_entry_id, l.posted_at, l.id), '[]'::jsonb)
       FROM public.accounts_mechanical_payment_lines l
       JOIN f ON f.reception_entry_id = l.reception_entry_id)
    INTO v_cases, v_lines;

  RETURN jsonb_build_object('cases', v_cases, 'lines', v_lines, 'total', v_total);
END;
$$;

-- ── Bodyshop: filtered set (internal) ────────────────────────────────────────
-- Period applies to the settlement invoice_date (Asia/Kolkata date, half-open).
-- With p_payment_mode, the case must have a customer receipt of that mode dated in
-- the period and the invoice-date period is not applied (same as the page).
-- p_status: 'remaining' (outstanding > 0) | 'received' | 'pending'; NULL = all.
CREATE OR REPLACE FUNCTION public.accounts_bodyshop_filtered(
  p_from timestamptz,
  p_to timestamptz,
  p_status text,
  p_sa text,
  p_search text,
  p_payment_mode text,
  p_require_invoice_period boolean
) RETURNS TABLE (repair_card_id integer, invoice_date date)
LANGUAGE sql
STABLE
AS $$
  SELECT s.repair_card_id, s.invoice_date
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE NULLIF(btrim(s.invoice_number), '') IS NOT NULL
     AND COALESCE(s.invoice_amount, c.billed_amount) IS NOT NULL
     AND COALESCE(c.overall_status, 'active') <> 'cancelled'
     AND (
       NOT COALESCE(p_require_invoice_period, p_payment_mode IS NULL)
       OR ((p_from IS NULL OR s.invoice_date >= (p_from AT TIME ZONE 'Asia/Kolkata')::date)
           AND (p_to IS NULL OR s.invoice_date < (p_to AT TIME ZONE 'Asia/Kolkata')::date))
     )
     AND (
       p_payment_mode IS NULL
       OR EXISTS (
         SELECT 1 FROM public.bodyshop_settlement_lines l
          WHERE l.repair_card_id = s.repair_card_id
            AND l.party = 'customer' AND l.line_type = 'receipt' AND l.component = 'CUSTOMER' AND NOT l.is_reversed
            AND l.amount <> 0
            AND lower(l.payment_mode) = lower(p_payment_mode)
            AND (p_from IS NULL OR l.txn_date >= (p_from AT TIME ZONE 'Asia/Kolkata')::date)
            AND (p_to IS NULL OR l.txn_date < (p_to AT TIME ZONE 'Asia/Kolkata')::date)
       )
     )
     AND (
       p_status IS NULL
       OR (p_status = 'remaining' AND COALESCE(s.outstanding_amount, COALESCE(s.insurance_due_amount, 0) + COALESCE(s.customer_remaining_amount, 0)) > 0)
       OR (p_status = 'received' AND lower(COALESCE(s.derived_payment_status, 'pending')) = 'received')
       OR (p_status = 'pending' AND lower(COALESCE(s.derived_payment_status, 'pending')) = 'pending')
     )
     AND (p_sa IS NULL OR (CASE WHEN NULLIF(btrim(COALESCE(c.sa_name, '')), '') IS NULL THEN 'unknown' ELSE 'name:' || lower(btrim(c.sa_name)) END) = p_sa)
     AND (
       public.accounts_search_pattern(p_search) IS NULL
       OR s.job_card_no ILIKE public.accounts_search_pattern(p_search)
       OR c.reg_number ILIKE public.accounts_search_pattern(p_search)
       OR s.invoice_number ILIKE public.accounts_search_pattern(p_search)
       OR c.customer_name ILIKE public.accounts_search_pattern(p_search)
     );
$$;

-- One bodyshop case as JSON: same keys as list_accounts_bodyshop_cases() plus
-- receipt_lines (customer CUSTOMER receipts, not reversed — what the page loaded before).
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
        s.customer_remaining_amount, s.customer_payment_status, s.do_amount, s.do_status,
        s.do_released_amount, s.insurance_due_amount, s.do_payment_status, s.outstanding_amount,
        s.derived_payment_status,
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

CREATE OR REPLACE FUNCTION public.list_accounts_bodyshop_cases_v2(
  p_from timestamptz,
  p_to timestamptz,
  p_status text DEFAULT NULL,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_payment_mode text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 1000);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_total bigint;
  v_rows jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('remaining', 'received', 'pending') THEN
    RAISE EXCEPTION 'p_status must be remaining, received or pending' USING ERRCODE = '22023';
  END IF;

  WITH f AS MATERIALIZED (
    SELECT * FROM public.accounts_bodyshop_filtered(p_from, p_to, p_status, p_sa, p_search, p_payment_mode, NULL)
  ), page AS (
    SELECT f.repair_card_id, f.invoice_date FROM f
     ORDER BY f.invoice_date DESC NULLS LAST, f.repair_card_id DESC
     LIMIT v_limit OFFSET v_offset
  )
  SELECT (SELECT count(*) FROM f),
         COALESCE(jsonb_agg(public.accounts_bodyshop_case_row_json(page.repair_card_id)
                            ORDER BY page.invoice_date DESC NULLS LAST, page.repair_card_id DESC), '[]'::jsonb)
    INTO v_total, v_rows
    FROM page;

  RETURN jsonb_build_object('rows', v_rows, 'total', COALESCE(v_total, 0), 'limit', v_limit, 'offset', v_offset);
END;
$$;

-- Bodyshop tiles. p_status ('remaining'/'received'/'pending') narrows only the
-- Cash / UPI / Card tiles, as on the page. 'remaining_cases' carries the period's open cases (with receipt
-- lines) so the page can compute gross AR with its existing deriveBodyshopArPosition().
CREATE OR REPLACE FUNCTION public.accounts_bodyshop_summary(
  p_from timestamptz,
  p_to timestamptz,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_status text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_cases jsonb;
  v_modes jsonb;
  v_remaining jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
           'count', count(*),
           'pending', count(*) FILTER (WHERE lower(COALESCE(s.derived_payment_status, 'pending')) = 'pending'),
           'received', count(*) FILTER (WHERE lower(COALESCE(s.derived_payment_status, 'pending')) = 'received'),
           'billed', COALESCE(round(sum(COALESCE(s.invoice_amount, c.billed_amount, 0)), 2), 0)
         )
    INTO v_cases
    FROM public.accounts_bodyshop_filtered(p_from, p_to, NULL, p_sa, p_search, NULL, true) f
    JOIN public.bodyshop_settlements s ON s.repair_card_id = f.repair_card_id
    JOIN public.bodyshop_repair_cards c ON c.id = f.repair_card_id;

  SELECT jsonb_build_object(
           'cash', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'cash'), 2), 0),
           'upi', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'upi'), 2), 0),
           'card', COALESCE(round(sum(l.amount) FILTER (WHERE lower(l.payment_mode) = 'card'), 2), 0)
         )
    INTO v_modes
    FROM public.bodyshop_settlement_lines l
    JOIN public.accounts_bodyshop_filtered(NULL, NULL, p_status, p_sa, p_search, NULL, false) f ON f.repair_card_id = l.repair_card_id
   WHERE l.party = 'customer' AND l.line_type = 'receipt' AND l.component = 'CUSTOMER' AND NOT l.is_reversed
     AND l.amount <> 0
     AND (p_from IS NULL OR l.txn_date >= (p_from AT TIME ZONE 'Asia/Kolkata')::date)
     AND (p_to IS NULL OR l.txn_date < (p_to AT TIME ZONE 'Asia/Kolkata')::date);

  SELECT COALESCE(jsonb_agg(public.accounts_bodyshop_case_row_json(f.repair_card_id)), '[]'::jsonb)
    INTO v_remaining
    FROM public.accounts_bodyshop_filtered(p_from, p_to, 'remaining', p_sa, p_search, NULL, true) f;

  RETURN v_cases || jsonb_build_object('modes', v_modes, 'remaining_cases', v_remaining);
END;
$$;

CREATE OR REPLACE FUNCTION public.export_accounts_bodyshop_cases(
  p_from timestamptz,
  p_to timestamptz,
  p_status text DEFAULT NULL,
  p_sa text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_payment_mode text DEFAULT NULL,
  p_require_invoice_period boolean DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_rows jsonb;
  v_total bigint;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  SELECT count(*),
         COALESCE(jsonb_agg(public.accounts_bodyshop_case_row_json(f.repair_card_id) ORDER BY f.invoice_date DESC NULLS LAST, f.repair_card_id DESC), '[]'::jsonb)
    INTO v_total, v_rows
    FROM public.accounts_bodyshop_filtered(p_from, p_to, p_status, p_sa, p_search, p_payment_mode, p_require_invoice_period) f;
  RETURN jsonb_build_object('cases', v_rows, 'total', v_total);
END;
$$;

-- ── SA dropdown options (both desks; the page loads this once) ───────────────
CREATE OR REPLACE FUNCTION public.accounts_sa_options()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_mech jsonb;
  v_bs jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label) ORDER BY lower(k.label)), '[]'::jsonb)
    INTO v_mech
    FROM (
      SELECT DISTINCT ON (g.key) g.key, g.label
        FROM (
          SELECT public.accounts_mechanical_sa_key(t.sa_employee_code, t.sa_display_name, t.sa_name) AS key,
                 btrim(COALESCE(t.sa_display_name, t.sa_name, '')) AS label,
                 t.last_at
            FROM (
              SELECT e.sa_employee_code, e.sa_display_name, e.sa_name, max(e.invoice_done_at) AS last_at
                FROM public.service_reception_entries e
               WHERE e.invoice_done_at IS NOT NULL
                 AND public.is_floor_incharge_service_type(e.service_type)
               GROUP BY 1, 2, 3
            ) t
        ) g
       WHERE g.key <> 'unknown'
       ORDER BY g.key, g.last_at DESC
    ) k;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', x.key, 'label', x.label) ORDER BY lower(x.label)), '[]'::jsonb)
    INTO v_bs
    FROM (
      SELECT DISTINCT ON (lower(btrim(c.sa_name))) 'name:' || lower(btrim(c.sa_name)) AS key, btrim(c.sa_name) AS label
        FROM public.bodyshop_settlements s
        JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
       WHERE NULLIF(btrim(COALESCE(c.sa_name, '')), '') IS NOT NULL
       ORDER BY lower(btrim(c.sa_name))
    ) x;

  RETURN jsonb_build_object('mechanical', v_mech, 'bodyshop', v_bs);
END;
$$;

-- ── Header badges: one call ──────────────────────────────────────────────────
-- Each part fails soft to 0, as the header did when any single call failed.
CREATE OR REPLACE FUNCTION public.get_nav_badges()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_complaints integer := 0;
  v_help integer := 0;
  v_chat integer := 0;
  v_tasks jsonb := jsonb_build_object('my_open', 0, 'verify_queue', 0, 'overdue_my', 0, 'badge', 0);
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('notifications', 0, 'complaints', 0, 'help_tickets', 0, 'chat', 0, 'tasks', v_tasks);
  END IF;

  BEGIN v_complaints := COALESCE(public.get_unread_complaint_notification_count(), 0);
  EXCEPTION WHEN OTHERS THEN v_complaints := 0; END;

  BEGIN v_help := COALESCE(public.get_unread_help_ticket_notification_count(), 0);
  EXCEPTION WHEN OTHERS THEN v_help := 0; END;

  IF public.is_admin() OR public.has_module_view('chat') OR public.has_module_modify('chat') THEN
    BEGIN v_chat := COALESCE(public.advisor_chat_unread_count(), 0);
    EXCEPTION WHEN OTHERS THEN v_chat := 0; END;
  END IF;

  BEGIN v_tasks := COALESCE(public.staff_task_nav_counts(), v_tasks);
  EXCEPTION WHEN OTHERS THEN NULL; END;

  RETURN jsonb_build_object(
    'notifications', v_complaints + v_help,
    'complaints', v_complaints,
    'help_tickets', v_help,
    'chat', v_chat,
    'tasks', v_tasks
  );
END;
$$;

-- ── Grants ───────────────────────────────────────────────────────────────────
-- Internal helpers: not callable through the API.
REVOKE ALL ON FUNCTION public.accounts_mechanical_filtered(timestamptz, timestamptz, text[], text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounts_bodyshop_filtered(timestamptz, timestamptz, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounts_mechanical_case_row_json(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounts_bodyshop_case_row_json(integer) FROM PUBLIC, anon, authenticated;

-- API: signed-in users only; each function checks accounts_can_access() itself.
REVOKE ALL ON FUNCTION public.list_accounts_mechanical_cases_v2(timestamptz, timestamptz, text[], text, text, integer, integer, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounts_mechanical_summary(timestamptz, timestamptz, text, text, text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.export_accounts_mechanical_cases(timestamptz, timestamptz, text[], text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_accounts_bodyshop_cases_v2(timestamptz, timestamptz, text, text, text, integer, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounts_bodyshop_summary(timestamptz, timestamptz, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.export_accounts_bodyshop_cases(timestamptz, timestamptz, text, text, text, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_nav_badges() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounts_sa_options() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.list_accounts_mechanical_cases_v2(timestamptz, timestamptz, text[], text, text, integer, integer, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_mechanical_summary(timestamptz, timestamptz, text, text, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.export_accounts_mechanical_cases(timestamptz, timestamptz, text[], text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_accounts_bodyshop_cases_v2(timestamptz, timestamptz, text, text, text, integer, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_bodyshop_summary(timestamptz, timestamptz, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.export_accounts_bodyshop_cases(timestamptz, timestamptz, text, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_nav_badges() TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_sa_options() TO authenticated;
