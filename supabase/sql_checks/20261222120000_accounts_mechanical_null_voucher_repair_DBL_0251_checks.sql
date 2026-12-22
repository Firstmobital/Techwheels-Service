-- DBL-0251: mechanical NULL voucher repair + capture guard — read-only checks.

SELECT
  position('capture Accounts invoice date' IN p.prosrc) > 0 AS capture_blocks_unresolved_voucher_date,
  position('v_eff IS NULL' IN p.prosrc) > 0 AS eff_date_guard_present,
  p.prosecdef AS security_definer,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute
FROM pg_proc p
WHERE p.oid = 'public.accounts_capture_payment(bigint,jsonb,text)'::regprocedure;

SELECT count(*) = 0 AS no_null_upi_voucher_on_repaired_lines
FROM public.accounts_mechanical_payment_lines
WHERE id IN (2617, 3232, 5128)
  AND voided_at IS NULL
  AND (voucher_no IS NULL OR btrim(voucher_no) = '');

SELECT count(*) = 3 AS repaired_invoice_dates_set
FROM public.accounts_mechanical_invoices
WHERE reception_entry_id IN (10863, 12040, 12390)
  AND invoice_date IS NOT NULL;