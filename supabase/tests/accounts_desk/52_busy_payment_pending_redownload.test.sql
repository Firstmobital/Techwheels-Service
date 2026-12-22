-- DBL-0250: Pending export stays eligible until ledger reconcile; org-wide idempotent batch.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;

DO $prereq$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.proname = 'accounts_busy_payment_pending_export_eligible'
       AND pg_get_functiondef(p.oid) NOT LIKE '%first_exported_at IS NOT NULL%'
  ) THEN
    RAISE EXCEPTION 'DBL-0250 migration not applied';
  END IF;
END $prereq$;

SELECT plan(4);

CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.busy_export_line(p_line_id bigint) RETURNS jsonb LANGUAGE sql AS $$
  WITH v AS (
    SELECT public.accounts_busy_payment_validate_line(
      'mechanical', p_line_id, 'cash',
      DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk'
    ) AS j
  )
  SELECT jsonb_build_object(
    'source_module', 'mechanical',
    'source_line_id', p_line_id,
    'row_snapshot', jsonb_build_object('voucher_no', j ->> 'voucher_no', 'Amount DR', j ->> 'amount')
  ) FROM v;
$$;

SELECT public.accounts_mechanical_assign_eligible_null_vouchers();

CREATE TEMP TABLE _line ON COMMIT DROP AS
SELECT l.id
  FROM public.accounts_mechanical_payment_lines l
  JOIN public.accounts_mechanical_invoices i ON i.id = l.mechanical_invoice_id
 WHERE l.voided_at IS NULL
   AND lower(l.payment_mode) = 'cash'
   AND l.voucher_no IS NOT NULL
   AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date)
       >= public.accounts_busy_payment_cutoff()
 ORDER BY l.id
 LIMIT 1;

SELECT isnt((SELECT count(*)::integer FROM _line), 0, 'fixture line exists');

SELECT set_config('busy_test.redownload_line_id', (SELECT id::text FROM _line), true);

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');

SELECT set_config(
  'busy_test.batch_id',
  (
    SELECT public.accounts_busy_payment_export_create(
      'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
      jsonb_build_array(pg_temp.busy_export_line(current_setting('busy_test.redownload_line_id')::bigint)),
      'busy-test-redownload-idem-0250'
    ) -> 'batch' ->> 'id'
  ),
  true
);

SELECT ok(current_setting('busy_test.batch_id', true) IS NOT NULL, 'first export creates batch');

SELECT ok(
  (
    SELECT jsonb_array_length(
      public.accounts_busy_payment_pending_export_eligible('cash', DATE '2026-09-02', DATE '2030-12-31')
    ) >= 1
  ),
  'voucher still pending-eligible after export (until ledger reconcile)'
);

SELECT is(
  public.accounts_busy_payment_export_create(
    'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
    jsonb_build_array(pg_temp.busy_export_line(current_setting('busy_test.redownload_line_id')::bigint)),
    'busy-test-redownload-idem-0250'
  ) -> 'batch' ->> 'id',
  current_setting('busy_test.batch_id', true),
  'same user re-export returns same batch'
);

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000004');

SELECT is(
  public.accounts_busy_payment_export_create(
    'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
    jsonb_build_array(pg_temp.busy_export_line(current_setting('busy_test.redownload_line_id')::bigint)),
    'busy-test-redownload-idem-0250'
  ) -> 'batch' ->> 'id',
  current_setting('busy_test.batch_id', true),
  'different authorized user gets same batch id for same idempotency key'
);

SELECT finish();
ROLLBACK;