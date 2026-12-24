-- DBL-0253 follow-up — p_exceptions_only (with DBL-0270 p_include_total) on reconciliation_list.

BEGIN;

DROP FUNCTION IF EXISTS public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean
);

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_reconciliation_list(
  p_module text,
  p_mode text,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_branch text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_voucher_search text DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0,
  p_include_total boolean DEFAULT true,
  p_exceptions_only boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_rows jsonb;
  v_total bigint;
  v_mode text := lower(trim(p_mode));
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  IF p_module NOT IN ('mechanical', 'bodyshop') THEN
    RAISE EXCEPTION 'invalid module' USING ERRCODE = '22023';
  END IF;
  IF v_mode NOT IN ('cash', 'upi', 'card') THEN
    RAISE EXCEPTION 'invalid payment mode' USING ERRCODE = '22023';
  END IF;
  p_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 2000);
  p_offset := GREATEST(COALESCE(p_offset, 0), 0);

  IF p_module = 'mechanical' THEN
    WITH base AS (
      SELECT
        'mechanical'::text AS source_module,
        l.id AS source_line_id,
        l.voucher_no,
        l.amount,
        l.payment_mode,
        l.reference,
        public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) AS export_date,
        e.branch,
        e.jc_number AS job_card,
        e.reg_number,
        i.invoice_number,
        e.owner_name AS customer_name,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s
        ON s.source_module = 'mechanical' AND s.source_line_id = l.id
      WHERE l.voided_at IS NULL
        AND lower(l.payment_mode) = v_mode
        AND l.voucher_no IS NOT NULL
        AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= public.accounts_busy_payment_cutoff()
        AND (p_from IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= p_from)
        AND (p_to IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) <= p_to)
        AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
        AND (p_voucher_search IS NULL OR btrim(p_voucher_search) = '' OR l.voucher_no ILIKE '%' || btrim(p_voucher_search) || '%')
        AND (p_status IS NULL OR COALESCE(s.reconciliation_status, 'unreviewed') = p_status)
        AND (
          NOT COALESCE(p_exceptions_only, false)
          OR COALESCE(s.needs_busy_correction, false)
          OR COALESCE(s.reconciliation_status, 'unreviewed') = 'verified_missing'
        )
    )
    SELECT
      CASE WHEN p_include_total THEN (SELECT count(*)::bigint FROM base) ELSE NULL::bigint END,
      (
        SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.export_date, t.voucher_no), '[]'::jsonb)
        FROM (
          SELECT * FROM base ORDER BY export_date, voucher_no LIMIT p_limit OFFSET p_offset
        ) t
      )
    INTO v_total, v_rows;
  ELSE
    WITH base AS (
      SELECT
        'bodyshop'::text AS source_module,
        l.id AS source_line_id,
        l.voucher_no,
        l.amount,
        l.payment_mode,
        l.reference,
        l.txn_date::date AS export_date,
        c.branch,
        c.job_card_no AS job_card,
        c.reg_number,
        NULLIF(btrim(st.invoice_number), '') AS invoice_number,
        c.customer_name,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      LEFT JOIN public.bodyshop_settlements st ON st.repair_card_id = c.id
      LEFT JOIN public.accounts_busy_payment_voucher_state s
        ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
      WHERE NOT l.is_reversed
        AND lower(l.party) = 'customer'
        AND lower(l.line_type) = 'receipt'
        AND upper(l.component) = 'CUSTOMER'
        AND lower(l.payment_mode) = v_mode
        AND l.voucher_no IS NOT NULL
        AND l.txn_date::date >= public.accounts_busy_payment_cutoff()
        AND (p_from IS NULL OR l.txn_date::date >= p_from)
        AND (p_to IS NULL OR l.txn_date::date <= p_to)
        AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch)
        AND (p_voucher_search IS NULL OR btrim(p_voucher_search) = '' OR l.voucher_no ILIKE '%' || btrim(p_voucher_search) || '%')
        AND (p_status IS NULL OR COALESCE(s.reconciliation_status, 'unreviewed') = p_status)
        AND (
          NOT COALESCE(p_exceptions_only, false)
          OR COALESCE(s.needs_busy_correction, false)
          OR COALESCE(s.reconciliation_status, 'unreviewed') = 'verified_missing'
        )
    )
    SELECT
      CASE WHEN p_include_total THEN (SELECT count(*)::bigint FROM base) ELSE NULL::bigint END,
      (
        SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.export_date, t.voucher_no), '[]'::jsonb)
        FROM (
          SELECT * FROM base ORDER BY export_date, voucher_no LIMIT p_limit OFFSET p_offset
        ) t
      )
    INTO v_total, v_rows;
  END IF;

  RETURN jsonb_build_object(
    'total', COALESCE(v_total, -1),
    'rows', COALESCE(v_rows, '[]'::jsonb),
    'include_total', p_include_total
  );
END;
$$;

COMMENT ON FUNCTION public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean, boolean
) IS 'ACCOUNTS-005 BUSY reconciliation grid. DBL-0270 p_include_total; DBL-0253 p_exceptions_only.';

REVOKE ALL ON FUNCTION public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean, boolean
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.accounts_busy_payment_reconciliation_list(
  text, text, date, date, text, text, text, integer, integer, boolean, boolean
) TO authenticated, service_role;

COMMIT;