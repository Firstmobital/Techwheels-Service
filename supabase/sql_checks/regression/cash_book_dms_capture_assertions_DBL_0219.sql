-- DBL-0219 / DBL-0220 Cash Book DMS capture — regression assertions.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
--
-- Safe on any environment: everything runs inside one transaction that is ROLLED BACK at the end.
-- It creates its own branches ("ZZ DMS Test", "ZZ DMS Other"), users, staff and DMS sheet rows.
-- Expected final output: status = cash_book_dms_capture_assertions_ok

\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.cb_as(p_uid uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
                    json_build_object('sub', p_uid, 'email', p_uid::text || '@cb.test', 'role', 'authenticated')::text,
                    true);
$$;

CREATE FUNCTION pg_temp.expect_error(p_sql text, p_like text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%' || p_like || '%' THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'expected error like "%" but got "%" for: %', p_like, SQLERRM, p_sql;
  END;
  RAISE EXCEPTION 'expected error like "%" but statement succeeded: %', p_like, p_sql;
END;
$$;

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN
    RAISE EXCEPTION 'ASSERT failed: %', p_label;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- fixtures
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_admin uuid := '00000000-0000-4000-8000-00000000dc01';
  v_cash  uuid := '00000000-0000-4000-8000-00000000dc02';
  v_other uuid := '00000000-0000-4000-8000-00000000dc03';
  v_mod   integer;
  t date := public.cash_book_today();
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'dc-admin@cb.test'), (v_cash, 'dc-cash@cb.test'), (v_other, 'dc-other@cb.test');
  INSERT INTO public.users (id, email, full_name, role, is_active) VALUES
    (v_admin, 'dc-admin@cb.test', 'DC Admin', 'admin', true),
    (v_cash, 'dc-cash@cb.test', 'DC Cashier', 'staff', true),
    (v_other, 'dc-other@cb.test', 'DC Other', 'staff', true)
  ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, role = EXCLUDED.role, is_active = true;

  INSERT INTO public.employee_master (employee_code, employee_name, location, department, is_active) VALUES
    ('ZZDCCASH', 'ZZ DMS Cashier', 'ZZ DMS Test', 'ACCOUNTS', true),
    ('ZZDCOTH', 'ZZ DMS Elsewhere', 'ZZ DMS Other', 'ACCOUNTS', true);
  INSERT INTO public.user_employee_links (user_id, employee_code, dealer_code) VALUES
    (v_cash, 'ZZDCCASH', 'ZZTEST'), (v_other, 'ZZDCOTH', 'ZZTEST');

  SELECT id INTO v_mod FROM public.modules WHERE name = 'cash_book';
  IF v_mod IS NULL THEN -- empty schema-only test database
    INSERT INTO public.modules (name, label, route, is_active) VALUES ('cash_book', 'Cash Book', '/cash-book', true)
    RETURNING id INTO v_mod;
  END IF;
  INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify, can_delete) VALUES
    (v_cash, v_mod, true, true, false), (v_other, v_mod, true, true, false);

  PERFORM pg_temp.cb_as(v_admin);
  PERFORM public.cash_book_create_branch('ZZ DMS Test', 1000, t - 10, t - 5, 150000, 'TEST BANK-0001',
    '[{"voucher_type":"RCPT","prefix":"RCPT/ZZDT/","next_no":1,"pad_width":0},
      {"voucher_type":"PYMT","prefix":"PYMT/ZZDT/","next_no":1,"pad_width":0},
      {"voucher_type":"CNTR","prefix":"CNTR/ZZDT/","next_no":1,"pad_width":0}]'::jsonb);
  PERFORM public.cash_book_create_branch('ZZ DMS Other', 0, t - 10, t - 5, 150000, 'TEST BANK-0001',
    '[{"voucher_type":"RCPT","prefix":"RCPT/ZZDO/","next_no":1,"pad_width":0},
      {"voucher_type":"PYMT","prefix":"PYMT/ZZDO/","next_no":1,"pad_width":0},
      {"voucher_type":"CNTR","prefix":"CNTR/ZZDO/","next_no":1,"pad_width":0}]'::jsonb);
  PERFORM public.cash_book_set_receipt_source('ZZ DMS Test', 'dms_capture');
  PERFORM public.cash_book_set_receipt_source('ZZ DMS Other', 'dms_capture');

  -- DMS sheet rows
  INSERT INTO public.psf_revenue_dms (branch, location, portal, invoice_number, invoice_date, first_name, last_name,
                                      invoice_status, total_invoice_amount, job_card_number, vehicle_registration_number,
                                      contact_cell_phone) VALUES
    ('ZZ DMS Test', 'ZZ DMS Test', 'PV', 'ZZINV0001', t - 1, 'RAKESH', 'SHARMA', 'New', 1000.00, 'JC-ZZ-0001', 'RJ 14 CX 2231', '9876543210'),
    ('ZZ DMS Test', 'ZZ DMS Test', 'PV', 'ZZINV0002', t - 1, 'MEENA', NULL, 'New', 499.60, 'JC-ZZ-0002', 'RJ14UB8810', NULL),
    ('ZZ DMS Test', 'ZZ DMS Test', 'PV', 'ZZINV0003', t - 1, 'CANCEL', 'ME', 'Cancelled', 700.00, 'JC-ZZ-0003', NULL, NULL),
    ('ZZ DMS Test', 'ZZ DMS Test', 'EV', 'ZZINV0004', t - 1, 'FREE', 'SERVICE', 'New', 0, 'JC-ZZ-0004', NULL, NULL),
    ('ZZ DMS Test', 'ZZ DMS Test', 'PV', 'ZZINV0005', t - 500, 'TOO', 'OLD', 'New', 300.00, 'JC-ZZ-0005', NULL, NULL),
    ('ZZ DMS Test', 'ZZ DMS Test', 'PV', 'ZZINV0006', t - 60, 'BEFORE', 'START', 'New', 250.00, 'JC-ZZ-0006', NULL, NULL),
    ('ZZ DMS Other', 'ZZ DMS Other', 'PV', 'ZZINV9001', t - 1, 'OTHER', 'BRANCH', 'New', 800.00, 'JC-ZZ-9001', NULL, NULL);
END $$;

-- ---------------------------------------------------------------------------
-- 1. Branch isolation and listing
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v jsonb;
  ctx jsonb;
BEGIN
  PERFORM pg_temp.cb_as('00000000-0000-4000-8000-00000000dc02');
  ctx := public.cash_book_context();
  PERFORM pg_temp.ok('cashier sees only own branch',
    (SELECT array_agg(x ->> 'branch') FROM jsonb_array_elements(ctx -> 'branches') x) = ARRAY['ZZ DMS Test']
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(ctx -> 'branches') x WHERE x ->> 'branch' = 'ZZ DMS Other'));
  PERFORM pg_temp.ok('context has receipt_source',
    (SELECT x ->> 'receipt_source' FROM jsonb_array_elements(ctx -> 'branches') x WHERE x ->> 'branch' = 'ZZ DMS Test') = 'dms_capture');

  v := public.cash_book_dms_invoices('ZZ DMS Test');
  PERFORM pg_temp.ok('4 invoices since start (old one and other branch excluded)', (v -> 'summary' ->> 'invoice_count')::int = 4);
  PERFORM pg_temp.ok('2 pending', (v -> 'summary' ->> 'pending_count')::int = 2);
  PERFORM pg_temp.ok('pending amount', (v -> 'summary' ->> 'pending_amount')::numeric = 1499.60);
  PERFORM pg_temp.ok('cancelled counted', (v -> 'summary' ->> 'cancelled_count')::int = 1);
  PERFORM pg_temp.ok('no charge counted', (v -> 'summary' ->> 'no_charge_count')::int = 1);
  -- DBL-0220: older invoices (before the branch start) show when the period goes back, and can be captured
  PERFORM pg_temp.ok('before-start invoice listed when asked',
    EXISTS (SELECT 1 FROM jsonb_array_elements(public.cash_book_dms_invoices('ZZ DMS Test', public.cash_book_today() - 60, NULL, 'pending') -> 'rows') r
             WHERE r ->> 'invoice_number' = 'ZZINV0006'));
  PERFORM pg_temp.ok('older than 400 days never listed',
    (public.cash_book_dms_invoices('ZZ DMS Test', public.cash_book_today() - 600) -> 'summary' ->> 'invoice_count')::int = 5);
  PERFORM pg_temp.ok('reg normalised',
    (SELECT r ->> 'vehicle_reg_no' FROM jsonb_array_elements(v -> 'rows') r WHERE r ->> 'invoice_number' = 'ZZINV0001') = 'RJ14CX2231');

  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_invoices('ZZ DMS Other')$q$, 'permission denied');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Other', 'ZZINV9001', 800)$q$, 'permission denied');
END $$;

-- ---------------------------------------------------------------------------
-- 2. Capture rules
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  c jsonb;
  e public.cash_book_entries%ROWTYPE;
  v_before numeric;
BEGIN
  PERFORM pg_temp.cb_as('00000000-0000-4000-8000-00000000dc02');
  v_before := public.cash_book_cash_in_hand('ZZ DMS Test');

  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0001', 600, 400)$q$, 'reference');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0001', 900)$q$, 'difference allowed');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0003', 700)$q$, 'cancelled');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0004', 0)$q$, '₹0');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0005', 300)$q$, 'not in the uploaded');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV9001', 800)$q$, 'not in the uploaded');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0001', -1, 1001, 0, 0, 0, 'X')$q$, 'negative');

  c := public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0006', 250);
  PERFORM pg_temp.ok('before-start invoice captured, receipt dated today',
    (SELECT entry_date FROM public.cash_book_entries WHERE id = (c ->> 'entry_id')::bigint) = public.cash_book_today());
  PERFORM pg_temp.ok('captured old invoice not pending any more',
    (public.cash_book_dms_invoices('ZZ DMS Test', public.cash_book_today() - 60, NULL, 'pending') ->> 'total')::int = 2);
  v_before := public.cash_book_cash_in_hand('ZZ DMS Test');
  c := public.cash_book_dms_capture('ZZ DMS Test', ' zzinv0001 ', 600, 400, 0, 0, 0, 'UPI123', 'split');
  PERFORM pg_temp.ok('voucher assigned', c ->> 'voucher_no' = 'RCPT/ZZDT/2');
  SELECT * INTO e FROM public.cash_book_entries WHERE id = (c ->> 'entry_id')::bigint;
  PERFORM pg_temp.ok('entry posted for cash part only', e.cash_in = 600 AND e.entry_kind = 'auto' AND e.voucher_no = 'RCPT/ZZDT/2');
  PERFORM pg_temp.ok('entry links invoice', e.invoice_number = 'ZZINV0001' AND e.jc_number = 'JC-ZZ-0001' AND e.vehicle_reg_no = 'RJ14CX2231');
  PERFORM pg_temp.ok('entry dated today', e.entry_date = public.cash_book_today());
  PERFORM pg_temp.ok('cash in hand up by 600', public.cash_book_cash_in_hand('ZZ DMS Test') = v_before + 600);

  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0001', 1000)$q$, 'already captured');

  -- round-off up to ₹1; all-UPI posts nothing and takes no voucher number
  c := public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0002', 0, 500, 0, 0, 0, 'UPI999');
  PERFORM pg_temp.ok('no voucher without cash', c ->> 'voucher_no' IS NULL AND c ->> 'entry_id' IS NULL);
  PERFORM pg_temp.ok('cash unchanged by UPI capture', public.cash_book_cash_in_hand('ZZ DMS Test') = v_before + 600);

  c := public.cash_book_dms_invoices('ZZ DMS Test');
  PERFORM pg_temp.ok('no pending left', (c -> 'summary' ->> 'pending_count')::int = 0);
  PERFORM pg_temp.ok('2 captured', (c -> 'summary' ->> 'captured_count')::int = 2);
END $$;

-- ---------------------------------------------------------------------------
-- 3. Flagged, void, capture again, guards
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  c jsonb;
  v_id bigint;
  v_before numeric;
BEGIN
  -- the sheet is re-uploaded with a new amount for 0002
  UPDATE public.psf_revenue_dms SET total_invoice_amount = 450, updated_at = now() WHERE invoice_number = 'ZZINV0002';
  PERFORM pg_temp.cb_as('00000000-0000-4000-8000-00000000dc02');
  c := public.cash_book_dms_invoices('ZZ DMS Test', NULL, NULL, 'flagged');
  PERFORM pg_temp.ok('flagged after amount change', (c ->> 'total')::int = 1 AND (c -> 'rows' -> 0 ->> 'invoice_number') = 'ZZINV0002');

  SELECT id INTO v_id FROM public.cash_book_dms_captures WHERE invoice_number = 'ZZINV0001' AND status = 'captured';
  v_before := public.cash_book_cash_in_hand('ZZ DMS Test');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_dms_void_capture(%s, %L)', v_id, ' '), 'reason');
  PERFORM public.cash_book_dms_void_capture(v_id, 'wrong split');
  PERFORM pg_temp.ok('cash reversed', public.cash_book_cash_in_hand('ZZ DMS Test') = v_before - 600);
  PERFORM pg_temp.ok('original entry reversed',
    (SELECT status FROM public.cash_book_entries WHERE source_table = 'cash_book_dms_captures' AND source_id = v_id AND reverses_entry_id IS NULL) = 'reversed');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_dms_void_capture(%s, %L)', v_id, 'again'), 'already voided');

  c := public.cash_book_dms_capture('ZZ DMS Test', 'ZZINV0001', 1000);
  PERFORM pg_temp.ok('captured again with next voucher', c ->> 'voucher_no' = 'RCPT/ZZDT/3');

  -- other branch user cannot void
  PERFORM pg_temp.cb_as('00000000-0000-4000-8000-00000000dc03');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_dms_void_capture(%s, %L)', (c ->> 'id')::bigint, 'x'), 'permission denied');

  -- rows are never edited or deleted
  PERFORM pg_temp.expect_error(format('UPDATE public.cash_book_dms_captures SET cash_amount = 1 WHERE id = %s', (c ->> 'id')::bigint), 'cannot be edited');
  PERFORM pg_temp.expect_error(format('DELETE FROM public.cash_book_dms_captures WHERE id = %s', (c ->> 'id')::bigint), 'never deleted');

  -- receipt source: admin only, locked once auto receipts exist
  PERFORM pg_temp.cb_as('00000000-0000-4000-8000-00000000dc02');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_set_receipt_source('ZZ DMS Test', 'accounts')$q$, 'admin only');
  PERFORM pg_temp.cb_as('00000000-0000-4000-8000-00000000dc01');
  PERFORM pg_temp.expect_error($q$SELECT public.cash_book_set_receipt_source('ZZ DMS Test', 'accounts')$q$, 'cannot change');
END $$;

-- ---------------------------------------------------------------------------
-- 4. Accounts desk cash lines never post to a DMS-capture branch
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_sre bigint;
  v_inv bigint;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM public.cash_book_entries WHERE branch = 'ZZ DMS Test';
  INSERT INTO public.service_reception_entries (reg_number, sa_name, source, owner_name, branch, dealer_code)
  VALUES ('RJ60CD2307', 'ZZ', 'walk_in', 'Desk Customer', 'ZZ DMS Test', 'ZZTEST') RETURNING id INTO v_sre;
  INSERT INTO public.accounts_mechanical_invoices (reception_entry_id, jc_number, invoice_number, billed_amount)
  VALUES (v_sre, 'JC-ZZ-DESK', 'ZZDESK1', 100) RETURNING id INTO v_inv;
  -- the line's insert trigger runs cash_book_sync_source; the receipt_source gate must skip it
  INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, payment_received_date)
  VALUES (v_sre, v_inv, 100, 'cash', public.cash_book_today());
  PERFORM pg_temp.ok('no new entries', (SELECT count(*) FROM public.cash_book_entries WHERE branch = 'ZZ DMS Test') = v_n);
END $$;

SELECT 'cash_book_dms_capture_assertions_ok' AS status;
ROLLBACK;
