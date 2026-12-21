-- ACCOUNTS-005 / DBL-0246: BUSY payment export tracking (local regression).
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;

DO $prereq$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounts_busy_payment_export_create') THEN
    RAISE EXCEPTION 'DBL-0246 migration not applied — run 20261231120000_accounts_busy_payment_export_DBL_0246.sql first.';
  END IF;
END $prereq$;

SELECT * FROM no_plan();

CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_reset() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'postgres', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.busy_export_line(p_line_id bigint, p_mode text DEFAULT 'cash') RETURNS jsonb LANGUAGE sql AS $$
  WITH v AS (
    SELECT public.accounts_busy_payment_validate_line(
      'mechanical', p_line_id, p_mode,
      DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk'
    ) AS j
  )
  SELECT jsonb_build_object(
    'source_module', 'mechanical',
    'source_line_id', p_line_id,
    'row_snapshot', jsonb_build_object('voucher_no', j ->> 'voucher_no', 'Amount DR', j ->> 'amount')
  ) FROM v;
$$;

-- Assign eligible vouchers as superuser before switching JWT persona.
SELECT public.accounts_mechanical_assign_eligible_null_vouchers();

-- personas (00_seed_synthetic.sql)
-- acc …02 (accounts modify), admin …01
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');

CREATE TEMP TABLE _busy_pair ON COMMIT DROP AS
SELECT l.id
  FROM public.accounts_mechanical_payment_lines l
  JOIN public.accounts_mechanical_invoices i ON i.id = l.mechanical_invoice_id
 WHERE l.voided_at IS NULL
   AND lower(l.payment_mode) = 'cash'
   AND l.voucher_no IS NOT NULL
   AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date)
       >= public.accounts_busy_payment_cutoff()
 ORDER BY l.id
 LIMIT 2;

INSERT INTO _busy_pair (id)
SELECT l.id
  FROM public.accounts_mechanical_payment_lines l
  JOIN public.accounts_mechanical_invoices i ON i.id = l.mechanical_invoice_id
 WHERE l.voided_at IS NULL
   AND lower(l.payment_mode) = 'cash'
   AND l.voucher_no IS NOT NULL
   AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date)
       >= public.accounts_busy_payment_cutoff()
   AND NOT EXISTS (SELECT 1 FROM _busy_pair p WHERE p.id = l.id)
 ORDER BY l.id
 LIMIT 1;

DO $ensure_two$
DECLARE
  v_rid bigint; v_iid bigint; v_id bigint; v_v text;
BEGIN
  IF (SELECT count(*) FROM _busy_pair) >= 2 THEN RETURN; END IF;
  SELECT l.reception_entry_id, l.mechanical_invoice_id, l.id
    INTO v_rid, v_iid, v_id FROM public.accounts_mechanical_payment_lines l LIMIT 1;
  UPDATE public.accounts_mechanical_invoices i
     SET invoice_date = GREATEST(i.invoice_date, DATE '2026-09-02')
   WHERE i.id = v_iid;
  v_v := public.accounts_mechanical_next_voucher_no('cash', DATE '2026-09-10');
  INSERT INTO public.accounts_mechanical_payment_lines (
    reception_entry_id, mechanical_invoice_id, amount, payment_mode,
    posted_by, posted_at, payment_received_date, voucher_no
  ) VALUES (v_rid, v_iid, 50.00, 'cash', 'accounts@test.local', now(), DATE '2026-09-10', v_v)
  RETURNING id INTO v_id;
  INSERT INTO _busy_pair (id) VALUES (v_id);
END $ensure_two$;

SELECT isnt(
  (SELECT count(*)::integer FROM _busy_pair),
  0,
  'seed has at least one eligible cash mechanical line with voucher'
);

SELECT ok(
  (SELECT count(*) >= 1 FROM _busy_pair),
  'at least one eligible cash line in export pair fixture'
);

SELECT lives_ok($a$
  SELECT public.accounts_busy_payment_export_create(
    'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
    (SELECT jsonb_agg(pg_temp.busy_export_line(p.id)) FROM _busy_pair p),
    'busy-test-idem-50'
  )
$a$, 'export_create batch with fixture lines');

SELECT ok(
  (
    SELECT count(*) = (SELECT count(*) FROM _busy_pair)
      FROM public.accounts_busy_payment_export_batch_lines bl
      JOIN public.accounts_busy_payment_export_batches b ON b.id = bl.batch_id
     WHERE b.idempotency_key = 'busy-test-idem-50' AND bl.confirmed_at IS NULL
  ),
  'batch lines start unconfirmed'
);

SELECT ok(
  (
    SELECT (public.accounts_busy_payment_export_create(
      'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
      (SELECT jsonb_agg(pg_temp.busy_export_line(p.id)) FROM _busy_pair p),
      'busy-test-idem-50'
    ) -> 'batch' ->> 'id') = (
      SELECT b.id::text FROM public.accounts_busy_payment_export_batches b WHERE b.idempotency_key = 'busy-test-idem-50'
    )
  ),
  'idempotent export_create returns same batch'
);

WITH bid AS (
  SELECT b.id FROM public.accounts_busy_payment_export_batches b WHERE b.idempotency_key = 'busy-test-idem-50'
), one AS (SELECT id FROM _busy_pair ORDER BY id LIMIT 1)
SELECT is(
  (public.accounts_busy_payment_confirm_import(
    (SELECT id FROM bid),
    jsonb_build_array(jsonb_build_object(
      'source_module', 'mechanical',
      'source_line_id', (SELECT id FROM one)
    ))
  ) ->> 'confirmed_count'),
  '1',
  'partial confirm imports exactly one line'
);

WITH bid AS (SELECT b.id FROM public.accounts_busy_payment_export_batches b WHERE b.idempotency_key = 'busy-test-idem-50')
SELECT is(
  (SELECT count(*)::text FROM public.accounts_busy_payment_export_batch_lines bl
    WHERE bl.batch_id = (SELECT id FROM bid) AND bl.confirmed_at IS NULL),
  GREATEST((SELECT count(*) - 1 FROM _busy_pair), 0)::text,
  'remaining lines pending after partial confirm'
);

SELECT pg_temp.act_as('00000000-0000-4000-a000-00000000000b');
SELECT throws_ok($a$
  SELECT public.accounts_busy_payment_undo_import_confirmation(
    'mechanical', (SELECT min(id) FROM _busy_pair), 'should fail'
  )
$a$, NULL, NULL, 'non-admin cannot undo import confirmation');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT throws_ok($a$
  SELECT public.accounts_busy_payment_undo_import_confirmation(
    'mechanical', (SELECT min(id) FROM _busy_pair), ''
  )
$a$, NULL, NULL, 'undo requires correction reason');

SELECT lives_ok($a$
  SELECT public.accounts_busy_payment_undo_import_confirmation(
    'mechanical', (SELECT min(id) FROM _busy_pair), 'test correction undo'
  )
$a$, 'admin undo clears import confirmation');

WITH bid AS (SELECT b.id FROM public.accounts_busy_payment_export_batches b WHERE b.idempotency_key = 'busy-test-idem-50')
SELECT is(
  (SELECT count(*)::text FROM public.accounts_busy_payment_export_batch_lines bl
    WHERE bl.batch_id = (SELECT id FROM bid) AND bl.confirmed_at IS NULL),
  (SELECT count(*)::text FROM _busy_pair),
  'undo restores pending state on batch lines'
);

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
WITH bid AS (SELECT b.id FROM public.accounts_busy_payment_export_batches b WHERE b.idempotency_key = 'busy-test-idem-50'),
     pending AS (SELECT count(*)::text AS c FROM public.accounts_busy_payment_export_batch_lines bl
                  WHERE bl.batch_id = (SELECT id FROM bid) AND bl.confirmed_at IS NULL)
SELECT is(
  (public.accounts_busy_payment_confirm_import((SELECT id FROM bid), NULL) ->> 'confirmed_count'),
  (SELECT c FROM pending),
  'full confirm imports all pending lines in batch'
);

SELECT throws_ok($a$
  SELECT public.accounts_busy_payment_export_create(
    'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
    jsonb_build_array(pg_temp.busy_export_line((SELECT min(id) FROM _busy_pair))),
    'busy-test-block-confirmed'
  )
$a$, NULL, NULL, 'confirmed voucher cannot join new export batch');

-- Admin edit (void + replacement capture): original imported voucher → correction; new line eligible for export.
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT ok(
  (SELECT count(*) >= 1 FROM _busy_pair),
  'admin edit scenario: fixture line available'
);
DO $admin_edit$
DECLARE
  v_old bigint;
  v_rid bigint;
  v_new bigint;
  v_amt numeric;
BEGIN
  SELECT max(p.id) INTO v_old FROM _busy_pair p;
  SELECT l.reception_entry_id, l.amount INTO v_rid, v_amt
    FROM public.accounts_mechanical_payment_lines l WHERE l.id = v_old;
  PERFORM public.update_accounts_mechanical_payment(v_old, v_amt, 'upi', 'busy-edit-upi', NULL, 'busy export admin edit test');
  SELECT l.id INTO v_new
    FROM public.accounts_mechanical_payment_lines l
   WHERE l.reception_entry_id = v_rid AND l.voided_at IS NULL AND l.id <> v_old
   ORDER BY l.id DESC LIMIT 1;
  IF v_new IS NULL THEN RAISE EXCEPTION 'admin edit did not create replacement line'; END IF;
  PERFORM set_config('busy_test.admin_edit_old', v_old::text, true);
  PERFORM set_config('busy_test.admin_edit_new', v_new::text, true);
END $admin_edit$;
SELECT ok(
  COALESCE((SELECT needs_busy_correction FROM public.accounts_busy_payment_voucher_state s
             WHERE s.source_module = 'mechanical'
               AND s.source_line_id = current_setting('busy_test.admin_edit_old')::bigint), false),
  'admin void+replacement flags original imported voucher for BUSY correction'
);
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT lives_ok($a$
  SELECT public.accounts_busy_payment_validate_line(
    'mechanical',
    current_setting('busy_test.admin_edit_new')::bigint,
    'upi', DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk'
  )
$a$, 'replacement payment line is eligible for regular/desk export before original correction cleared');

-- Bodyshop reversal on imported voucher
SELECT pg_temp.act_reset();
DO $bs$
DECLARE
  v_line bigint;
  v_voucher text;
  v_eff date := DATE '2026-10-15';
BEGIN
  PERFORM public.accounts_bodyshop_assign_eligible_null_vouchers(NULL);
  SELECT l.id, l.voucher_no INTO v_line, v_voucher
    FROM public.bodyshop_settlement_lines l
   WHERE lower(l.party) = 'customer' AND lower(l.line_type) = 'receipt' AND upper(l.component) = 'CUSTOMER'
     AND lower(l.payment_mode) = 'cash' AND NOT l.is_reversed
     AND l.voucher_no IS NOT NULL AND l.txn_date::date >= public.accounts_busy_payment_cutoff()
   ORDER BY l.id LIMIT 1;
  IF v_line IS NULL THEN RETURN; END IF;
  INSERT INTO public.accounts_busy_payment_voucher_state (
    source_module, source_line_id, voucher_no, import_confirmed_at, reconciliation_status, updated_at
  ) VALUES (
    'bodyshop', v_line, v_voucher, clock_timestamp(), 'verified_imported', now()
  )
  ON CONFLICT (source_module, source_line_id) DO UPDATE
    SET import_confirmed_at = EXCLUDED.import_confirmed_at,
        reconciliation_status = 'verified_imported',
        voucher_no = EXCLUDED.voucher_no,
        updated_at = now();
  PERFORM set_config('busy_test.bs_line', v_line::text, true);
END $bs$;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT CASE
  WHEN current_setting('busy_test.bs_line', true) IS NULL THEN skip(2, 'no bodyshop cash receipt fixture in seed')
  ELSE lives_ok($a$
    SELECT public.reverse_bodyshop_settlement_line(current_setting('busy_test.bs_line')::bigint, 'busy export regression reversal')
  $a$, 'bodyshop reversal via RPC')
END;
SELECT CASE
  WHEN current_setting('busy_test.bs_line', true) IS NULL THEN skip(2, 'no bodyshop cash receipt fixture in seed')
  ELSE ok(
    COALESCE((SELECT needs_busy_correction FROM public.accounts_busy_payment_voucher_state s
               WHERE s.source_module = 'bodyshop'
                 AND s.source_line_id = current_setting('busy_test.bs_line')::bigint), false),
    'bodyshop reversal flags imported voucher for BUSY correction'
  )
END;
SELECT ok(
  (SELECT is_reversed FROM public.bodyshop_settlement_lines
    WHERE id = current_setting('busy_test.bs_line', true)::bigint),
  'bodyshop line marked reversed'
);

-- Concurrent export: identical idempotency key returns one batch (use replacement line from admin edit when present)
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
CREATE TEMP TABLE _idem_pair (id bigint) ON COMMIT DROP;
INSERT INTO _idem_pair (id)
SELECT COALESCE(
  NULLIF(current_setting('busy_test.admin_edit_new', true), '')::bigint,
  (SELECT min(id) FROM _busy_pair)
);
SELECT ok(
  (
    SELECT (public.accounts_busy_payment_export_create(
      'mechanical',
      (SELECT lower(payment_mode) FROM public.accounts_mechanical_payment_lines l JOIN _idem_pair p ON p.id = l.id),
      DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
      (SELECT jsonb_agg(pg_temp.busy_export_line(p.id, lower(l.payment_mode)))
         FROM _idem_pair p
         JOIN public.accounts_mechanical_payment_lines l ON l.id = p.id),
      'busy-concurrent-idem'
    ) -> 'batch' ->> 'id')
  ) = (
    SELECT (public.accounts_busy_payment_export_create(
      'mechanical',
      (SELECT lower(payment_mode) FROM public.accounts_mechanical_payment_lines l JOIN _idem_pair p ON p.id = l.id),
      DATE '2026-09-02', DATE '2030-12-31', NULL, 'desk',
      (SELECT jsonb_agg(pg_temp.busy_export_line(p.id, lower(l.payment_mode)))
         FROM _idem_pair p
         JOIN public.accounts_mechanical_payment_lines l ON l.id = p.id),
      'busy-concurrent-idem'
    ) -> 'batch' ->> 'id')
  ),
  'repeated export_create with same idempotency key returns same batch'
);
SELECT is(
  (SELECT count(*)::text FROM public.accounts_busy_payment_export_batches WHERE idempotency_key = 'busy-concurrent-idem'),
  '1',
  'idempotency key maps to exactly one batch row'
);

-- correction flag on void after import (via standard void RPC)
SELECT public.accounts_void_payment_line((SELECT min(id) FROM _busy_pair), 'busy export regression void');
SELECT ok(
  COALESCE((SELECT needs_busy_correction FROM public.accounts_busy_payment_voucher_state s
             WHERE s.source_module = 'mechanical' AND s.source_line_id = (SELECT min(id) FROM _busy_pair)), false),
  'void after import sets needs_busy_correction'
);

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT lives_ok(
  $$ SELECT public.accounts_busy_payment_admin_complete_historical_reconciliation() $$,
  'admin can complete historical reconciliation'
);

SELECT throws_ok(
  $$ SELECT public.accounts_busy_payment_admin_set_regular_export(true) $$,
  NULL, NULL,
  'regular export blocked while unreviewed eligible vouchers remain'
);

-- pagination / population totals (synthetic >5000 eligible cash lines)
SELECT pg_temp.act_reset();
DO $stress$
DECLARE
  v_rid bigint;
  v_iid bigint;
  v_i integer;
  v_v text;
  v_eff date := DATE '2026-10-01';
BEGIN
  SELECT l.reception_entry_id, l.mechanical_invoice_id
    INTO v_rid, v_iid
    FROM public.accounts_mechanical_payment_lines l
    JOIN public.accounts_mechanical_invoices i ON i.id = l.mechanical_invoice_id
   WHERE l.voided_at IS NULL AND lower(l.payment_mode) = 'cash'
   ORDER BY l.id DESC
   LIMIT 1;
  UPDATE public.accounts_mechanical_invoices
     SET invoice_date = v_eff
   WHERE id = v_iid;
  FOR v_i IN 1..5001 LOOP
    v_v := public.accounts_mechanical_next_voucher_no('cash', v_eff);
    INSERT INTO public.accounts_mechanical_payment_lines (
      reception_entry_id, mechanical_invoice_id, amount, payment_mode,
      reference, posted_by, posted_at, payment_received_date, voucher_no
    ) VALUES (
      v_rid, v_iid, 1.00, 'cash', NULL, 'stress@test', v_eff + time '10:00', v_eff, v_v
    );
  END LOOP;
END $stress$;

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');

SELECT ok(
  (public.accounts_busy_payment_reconciliation_summary(
    'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL
  ) ->> 'total_count')::bigint >= 5001,
  'synthetic population exceeds 5000 eligible vouchers'
);

DO $paginate$
DECLARE
  v_total bigint;
  v_seen bigint := 0;
  v_off integer := 0;
  v_lim integer := 2000;
  v_page jsonb;
  v_rows integer;
BEGIN
  v_total := (public.accounts_busy_payment_voucher_flags(
    'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, v_lim, 0
  ) ->> 'total')::bigint;
  WHILE v_off < v_total LOOP
    v_page := public.accounts_busy_payment_voucher_flags(
      'mechanical', 'cash', DATE '2026-09-02', DATE '2030-12-31', NULL, v_lim, v_off
    );
    v_rows := jsonb_array_length(COALESCE(v_page -> 'rows', '[]'::jsonb));
    EXIT WHEN v_rows = 0;
    v_seen := v_seen + v_rows;
    v_off := v_off + v_rows;
  END LOOP;
  IF v_seen <> v_total THEN
    RAISE EXCEPTION 'pagination saw % rows but total was %', v_seen, v_total;
  END IF;
END $paginate$;
SELECT pass('voucher_flags pagination covers full eligible population');

SELECT * FROM finish();
ROLLBACK;