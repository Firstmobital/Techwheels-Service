-- Spot-check duplicate financial artifacts after DBL-0233 re-imports (prod read-only).
SELECT jsonb_build_object(
  'duplicate_mechanical_voucher_nos', (
    SELECT count(*)::int
    FROM (
      SELECT voucher_no
      FROM public.accounts_mechanical_payment_lines
      WHERE voucher_no IS NOT NULL AND trim(voucher_no) <> ''
      GROUP BY voucher_no
      HAVING count(*) > 1
    ) x
  ),
  'duplicate_bodyshop_settlement_voucher_nos', (
    SELECT count(*)::int
    FROM (
      SELECT voucher_no
      FROM public.bodyshop_settlement_lines
      WHERE voucher_no IS NOT NULL AND trim(voucher_no) <> ''
      GROUP BY voucher_no
      HAVING count(*) > 1
    ) x
  ),
  'psf_dms_queue_errors', (
    SELECT count(*)::int
    FROM public.psf_revenue_dms_downstream_queue
    WHERE completed_at IS NULL AND coalesce(attempt_count, 0) > 0
  ),
  'sample_jc_payment_lines', (
    SELECT coalesce(jsonb_agg(row_to_json(s)), '[]'::jsonb)
    FROM (
      SELECT d.job_card_number,
             count(DISTINCT l.id) AS payment_line_count,
             count(DISTINCT l.voucher_no) FILTER (WHERE l.voucher_no IS NOT NULL) AS distinct_vouchers
      FROM (
        SELECT DISTINCT job_card_number
        FROM public.psf_revenue_dms
        WHERE invoice_date >= '2026-12-13'
        LIMIT 20
      ) d
      LEFT JOIN public.accounts_mechanical_invoices inv ON upper(inv.jc_number) = upper(d.job_card_number)
      LEFT JOIN public.accounts_mechanical_payment_lines l ON l.mechanical_invoice_id = inv.id
      GROUP BY d.job_card_number
      ORDER BY d.job_card_number
      LIMIT 10
    ) s
  )
) AS financial_dup_check;