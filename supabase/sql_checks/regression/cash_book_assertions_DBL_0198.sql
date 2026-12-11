-- DBL-0198 Cash Book — regression assertions (RPCs + triggers + payroll integration).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
--
-- Safe on any environment: everything runs inside one transaction that is ROLLED BACK at the end.
-- It creates its own branch ("ZZ Cash Test"), users, staff and vehicles, and never draws real
-- Accounts voucher numbers (test invoices have no invoice date, so no RApp/JApp number is taken).
-- Expected final output: status = cash_book_assertions_ok

\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------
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

CREATE FUNCTION pg_temp.eq(p_label text, p_got numeric, p_want numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'ASSERT %: got %, want %', p_label, p_got, p_want;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN
    RAISE EXCEPTION 'ASSERT failed: %', p_label;
  END IF;
END;
$$;

CREATE TEMP TABLE cbt (k text PRIMARY KEY, v text) ON COMMIT DROP;

-- ---------------------------------------------------------------------------
-- fixtures
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_admin uuid := '00000000-0000-4000-8000-00000000cb01';
  v_cash  uuid := '00000000-0000-4000-8000-00000000cb02';
  v_view  uuid := '00000000-0000-4000-8000-00000000cb03';
  v_other uuid := '00000000-0000-4000-8000-00000000cb04';
  v_mod   integer;
  t date := public.cash_book_today();
  v_sre bigint;
  v_sre2 bigint;
  v_sre3 bigint;
  v_inv bigint;
  v_rc integer;
  v_set bigint;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'cb-admin@cb.test'), (v_cash, 'cb-cash@cb.test'), (v_view, 'cb-view@cb.test'), (v_other, 'cb-other@cb.test');
  INSERT INTO public.users (id, email, full_name, role, is_active) VALUES
    (v_admin, 'cb-admin@cb.test', 'CB Admin', 'admin', true),
    (v_cash, 'cb-cash@cb.test', 'CB Cashier', 'staff', true),
    (v_view, 'cb-view@cb.test', 'CB Viewer', 'staff', true),
    (v_other, 'cb-other@cb.test', 'CB Other', 'staff', true)
  ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, role = EXCLUDED.role, is_active = true;

  INSERT INTO public.employee_master (employee_code, employee_name, location, department, is_active) VALUES
    ('ZZCBSA', 'ZZ Test Advisor', 'ZZ Cash Test', 'SERVICE', true),
    ('ZZCBCASH', 'ZZ Test Cashier', 'ZZ Cash Test', 'ACCOUNTS', true),
    ('ZZCBST1', 'ZZ Test Staff One', 'ZZ Cash Test', 'SERVICE', true),
    ('ZZCBOTH', 'ZZ Test Elsewhere', 'ZZ Other Place', 'SERVICE', true);

  INSERT INTO public.user_employee_links (user_id, employee_code, dealer_code) VALUES
    (v_cash, 'ZZCBCASH', 'ZZTEST'), (v_other, 'ZZCBOTH', 'ZZTEST');

  SELECT id INTO v_mod FROM public.modules WHERE name = 'cash_book';
  INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify, can_delete) VALUES
    (v_cash, v_mod, true, true, false), (v_other, v_mod, true, true, false);

  INSERT INTO public.vehicles (reg_number, dealer_code) VALUES ('RJ60CD2307', 'ZZTEST');

  -- branch via the admin RPC (also creates the voucher series)
  PERFORM pg_temp.cb_as(v_admin);
  PERFORM public.cash_book_save_branch('ZZ Cash Test', 100000, t - 40, t - 10, 150000, 'TEST BANK-0001', true);

  -- mechanical case (no invoice_date → Accounts assigns no RApp number)
  INSERT INTO public.service_reception_entries (reg_number, sa_name, source, owner_name, branch, sa_employee_code, dealer_code)
  VALUES ('RJ60CD2307', 'ZZ Test Advisor', 'walk_in', 'Test Customer', 'ZZ Cash Test', 'ZZCBSA', 'ZZTEST')
  RETURNING id INTO v_sre;
  INSERT INTO public.accounts_mechanical_invoices (reception_entry_id, jc_number, invoice_number, billed_amount)
  VALUES (v_sre, 'JC-ZZTEST-JP2-2627-000001', 'EZZTEST0001', 50000)
  RETURNING id INTO v_inv;

  -- reception at an unconfigured branch (must never post)
  INSERT INTO public.service_reception_entries (reg_number, sa_name, source, owner_name, branch, sa_employee_code, dealer_code)
  VALUES ('RJ14AB1234', 'ZZ Test Advisor', 'walk_in', 'Elsewhere Customer', 'ZZ Other Place', 'ZZCBOTH', 'ZZTEST')
  RETURNING id INTO v_sre2;
  INSERT INTO public.accounts_mechanical_invoices (reception_entry_id, jc_number, invoice_number, billed_amount)
  VALUES (v_sre2, 'JC-ZZTEST-JP2-2627-000002', 'EZZTEST0002', 1000);

  -- bodyshop case
  INSERT INTO public.service_reception_entries (reg_number, sa_name, source, owner_name, branch, sa_employee_code, dealer_code)
  VALUES ('26BH6041F', 'ZZ Test Advisor', 'walk_in', 'Body Customer', 'ZZ Cash Test', 'ZZCBSA', 'ZZTEST')
  RETURNING id INTO v_sre3;
  INSERT INTO public.bodyshop_repair_cards (job_card_no, reg_number, customer_name, branch, reception_entry_id)
  VALUES ('JC-ZZTEST-JP2-2627-000003', '26BH6041F', 'Body Customer', 'ZZ Cash Test', v_sre3)
  RETURNING id INTO v_rc;
  INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_number)
  VALUES (v_rc, 'JC-ZZTEST-JP2-2627-000003', 'EZZTEST0003')
  RETURNING id INTO v_set;

  INSERT INTO cbt VALUES ('admin', v_admin), ('cash', v_cash), ('view', v_view), ('other', v_other),
                         ('sre', v_sre), ('sre2', v_sre2), ('inv', v_inv), ('rc', v_rc), ('set', v_set);
END $$;

-- ---------------------------------------------------------------------------
-- 1. Automatic receipts from Accounts (mechanical)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t date := public.cash_book_today();
  v_sre bigint := (SELECT v::bigint FROM cbt WHERE k = 'sre');
  v_sre2 bigint := (SELECT v::bigint FROM cbt WHERE k = 'sre2');
  v_line bigint;
  v_upi bigint;
  v_old bigint;
  e public.cash_book_entries%ROWTYPE;
  v_cash0 numeric;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  v_cash0 := public.cash_book_cash_in_hand('ZZ Cash Test');
  PERFORM pg_temp.eq('opening cash', v_cash0, 100000);

  PERFORM public.add_accounts_mechanical_payment(v_sre, 7000, 'cash', 'ref-1', t - 1, NULL);
  SELECT id INTO v_line FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = v_sre AND payment_mode = 'cash';
  SELECT * INTO e FROM public.cash_book_entries WHERE source_table = 'accounts_mechanical_payment_lines' AND source_id = v_line;
  PERFORM pg_temp.ok('cash receipt posted once',
    (SELECT count(*) FROM public.cash_book_entries WHERE source_table = 'accounts_mechanical_payment_lines' AND source_id = v_line) = 1);
  PERFORM pg_temp.ok('auto entry fields',
    e.entry_kind = 'auto' AND e.voucher_type = 'RCPT' AND e.branch = 'ZZ Cash Test' AND e.cash_in = 7000
    AND e.entry_date = t - 1 AND e.jc_number = 'JC-ZZTEST-JP2-2627-000001' AND e.invoice_number = 'EZZTEST0001'
    AND e.party_name = 'Test Customer' AND e.vehicle_reg_no = 'RJ60CD2307' AND e.vehicle_in_master AND e.voucher_no IS NULL);
  PERFORM pg_temp.eq('cash after receipt', public.cash_book_cash_in_hand('ZZ Cash Test'), 107000);

  -- UPI never touches the cash book
  PERFORM public.add_accounts_mechanical_payment(v_sre, 3000, 'upi', NULL, t - 1, NULL);
  SELECT id INTO v_upi FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = v_sre AND payment_mode = 'upi';
  PERFORM pg_temp.ok('upi not posted', NOT EXISTS (SELECT 1 FROM public.cash_book_entries WHERE source_id = v_upi
                                                     AND source_table = 'accounts_mechanical_payment_lines'));
  -- other / discount neither
  PERFORM public.add_accounts_mechanical_payment(v_sre, 50, 'other', 'DISCOUNT', t - 1, NULL);
  PERFORM pg_temp.eq('cash unchanged by upi/other', public.cash_book_cash_in_hand('ZZ Cash Test'), 107000);

  -- before the cut-over: not posted (Tally import covers it)
  PERFORM public.add_accounts_mechanical_payment(v_sre, 111, 'cash', NULL, t - 20, NULL);
  PERFORM pg_temp.eq('pre-cutover not posted', public.cash_book_cash_in_hand('ZZ Cash Test'), 107000);
  -- unconfigured branch: not posted anywhere
  PERFORM public.add_accounts_mechanical_payment(v_sre2, 222, 'cash', NULL, t - 1, NULL);
  PERFORM pg_temp.ok('unconfigured branch not posted',
    NOT EXISTS (SELECT 1 FROM public.cash_book_entries e2 JOIN public.accounts_mechanical_payment_lines l
                  ON e2.source_table = 'accounts_mechanical_payment_lines' AND e2.source_id = l.id
                 WHERE l.reception_entry_id = v_sre2));

  -- voucher assigned later by Accounts → copied onto the entry
  UPDATE public.accounts_mechanical_payment_lines SET voucher_no = 'RApp/26-27/9999' WHERE id = v_line;
  PERFORM pg_temp.ok('late voucher back-filled',
    (SELECT voucher_no FROM public.cash_book_entries WHERE id = e.id) = 'RApp/26-27/9999');

  -- idempotent: re-sync and unique index
  PERFORM pg_temp.ok('resync noop', public.cash_book_sync_source('accounts_mechanical_payment_lines', v_line) = 'noop');
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO public.cash_book_entries (branch, entry_date, voucher_type, entry_kind, account_name, source_table, source_id, cash_in) '
    'VALUES (''ZZ Cash Test'', %L, ''RCPT'', ''auto'', ''x'', ''accounts_mechanical_payment_lines'', %s, 1)', t, v_line),
    'duplicate key');

  -- admin edits amount → reverse old, post new (same voucher)
  v_old := e.id;
  PERFORM public.update_accounts_mechanical_payment(v_line, 7500, 'cash', 'ref-1', t - 1, NULL);
  PERFORM pg_temp.ok('old entry reversed', (SELECT status FROM public.cash_book_entries WHERE id = v_old) = 'reversed');
  PERFORM pg_temp.ok('reversal exists', EXISTS (SELECT 1 FROM public.cash_book_entries WHERE reverses_entry_id = v_old AND cash_out = 7000));
  PERFORM pg_temp.ok('new live entry 7500',
    (SELECT cash_in FROM public.cash_book_entries WHERE source_table = 'accounts_mechanical_payment_lines' AND source_id = v_line
        AND status = 'posted' AND reverses_entry_id IS NULL) = 7500);
  PERFORM pg_temp.eq('cash after edit', public.cash_book_cash_in_hand('ZZ Cash Test'), 107500);

  -- remark-only edit: nothing changes
  PERFORM public.update_accounts_mechanical_payment(v_line, 7500, 'cash', 'ref-2', t - 1, 'note');
  PERFORM pg_temp.eq('remark edit no-op count',
    (SELECT count(*) FROM public.cash_book_entries WHERE source_id = v_line AND source_table = 'accounts_mechanical_payment_lines'), 3);

  -- mode changes away from cash → just reversed
  PERFORM public.update_accounts_mechanical_payment(v_line, 7500, 'upi', 'ref-2', t - 1, NULL);
  PERFORM pg_temp.eq('cash after mode change', public.cash_book_cash_in_hand('ZZ Cash Test'), 100000);
  PERFORM pg_temp.ok('no live entry after mode change', NOT EXISTS (
    SELECT 1 FROM public.cash_book_entries WHERE source_id = v_line AND source_table = 'accounts_mechanical_payment_lines'
       AND status = 'posted' AND reverses_entry_id IS NULL));

  -- back to cash, then deleted in Accounts → reversal
  PERFORM public.update_accounts_mechanical_payment(v_line, 7500, 'cash', 'ref-2', t - 1, NULL);
  PERFORM pg_temp.eq('cash back', public.cash_book_cash_in_hand('ZZ Cash Test'), 107500);
  PERFORM public.delete_accounts_mechanical_payment(v_line);
  PERFORM pg_temp.eq('cash after delete', public.cash_book_cash_in_hand('ZZ Cash Test'), 100000);

  -- fresh receipt that stays (used for later balances)
  PERFORM public.add_accounts_mechanical_payment(v_sre, 20000, 'cash', NULL, t, NULL);
  PERFORM pg_temp.eq('cash 120000', public.cash_book_cash_in_hand('ZZ Cash Test'), 120000);
END $$;

-- ---------------------------------------------------------------------------
-- 2. Bodyshop receipts and their reversal
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t date := public.cash_book_today();
  v_rc integer := (SELECT v::integer FROM cbt WHERE k = 'rc');
  v_set bigint := (SELECT v::bigint FROM cbt WHERE k = 'set');
  v_cash_line bigint;
  v_card_line bigint;
  e public.cash_book_entries%ROWTYPE;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date, payment_mode)
  VALUES (v_set, v_rc, 'customer', 'receipt', 'CUSTOMER', 4000, t, 'cash') RETURNING id INTO v_cash_line;
  INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date, payment_mode)
  VALUES (v_set, v_rc, 'customer', 'receipt', 'CUSTOMER', 9000, t, 'card') RETURNING id INTO v_card_line;
  INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date)
  VALUES (v_set, v_rc, 'insurance', 'do_component', 'MAIN', 9999, t);

  SELECT * INTO e FROM public.cash_book_entries WHERE source_table = 'bodyshop_settlement_lines' AND source_id = v_cash_line;
  PERFORM pg_temp.ok('bodyshop cash posted',
    e.cash_in = 4000 AND e.jc_number = 'JC-ZZTEST-JP2-2627-000003' AND e.invoice_number = 'EZZTEST0003'
    AND e.party_name = 'Body Customer' AND e.vehicle_reg_no = '26BH6041F');
  PERFORM pg_temp.ok('bodyshop card not posted', NOT EXISTS (
    SELECT 1 FROM public.cash_book_entries WHERE source_table = 'bodyshop_settlement_lines' AND source_id = v_card_line));
  PERFORM pg_temp.eq('cash 124000', public.cash_book_cash_in_hand('ZZ Cash Test'), 124000);

  -- reversal the way reverse_bodyshop_settlement_line writes it (reversal line has no payment_mode)
  INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date, reverses_line_id, remarks)
  VALUES (v_set, v_rc, 'customer', 'reversal', 'CUSTOMER', 4000, t, v_cash_line, 'test reversal');
  PERFORM public._bodyshop_settlement_mark_line_reversed(v_cash_line);
  PERFORM pg_temp.ok('bodyshop original reversed', (SELECT status FROM public.cash_book_entries WHERE id = e.id) = 'reversed');
  PERFORM pg_temp.eq('cash 120000 again', public.cash_book_cash_in_hand('ZZ Cash Test'), 120000);
  PERFORM pg_temp.eq('one reversal row', (SELECT count(*) FROM public.cash_book_entries WHERE reverses_entry_id = e.id), 1);

  -- a second, kept bodyshop receipt
  INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, txn_date, payment_mode)
  VALUES (v_set, v_rc, 'customer', 'receipt', 'CUSTOMER', 5000, t, 'cash');
  PERFORM pg_temp.eq('cash 125000', public.cash_book_cash_in_hand('ZZ Cash Test'), 125000);
END $$;

-- ---------------------------------------------------------------------------
-- 3. Backfill (dry run + idempotent real run)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r jsonb;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  r := public.cash_book_backfill_auto_receipts('ZZ Cash Test', NULL, true);
  PERFORM pg_temp.eq('backfill dry mechanical count', (r ->> 'mechanical_count')::numeric, 1);
  PERFORM pg_temp.eq('backfill dry bodyshop count', (r ->> 'bodyshop_count')::numeric, 1);
  PERFORM pg_temp.eq('backfill dry amount', (r ->> 'total_amount')::numeric, 25000);
  PERFORM pg_temp.eq('backfill dry nothing to post', (r ->> 'to_post_count')::numeric, 0);
  r := public.cash_book_backfill_auto_receipts('ZZ Cash Test', NULL, false);
  PERFORM pg_temp.eq('backfill real keeps cash', public.cash_book_cash_in_hand('ZZ Cash Test'), 125000);
  PERFORM pg_temp.expect_error(
    format('SELECT public.cash_book_backfill_auto_receipts(''ZZ Cash Test'', %L, true)', public.cash_book_today() - 30),
    'before the cut-over');
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  PERFORM pg_temp.expect_error('SELECT public.cash_book_backfill_auto_receipts(''ZZ Cash Test'', NULL, true)', 'requires admin');
END $$;

-- ---------------------------------------------------------------------------
-- 4. Other cash receipt, expense with vehicle, cash limits, deposit, vouchers
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t date := public.cash_book_today();
  v_src_jc bigint := (SELECT id FROM public.cash_receipt_sources WHERE name = 'Job card open advance');
  v_src_other bigint := (SELECT id FROM public.cash_receipt_sources WHERE name = 'Other');
  v_outside bigint := (SELECT id FROM public.cash_book_heads WHERE name = 'OUTSIDE WORK');
  v_taxi bigint := (SELECT id FROM public.cash_book_heads WHERE name = 'TAXI CHARGES');
  r jsonb;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));

  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_receipt(''ZZ Cash Test'', %s, ''Ram'', ''98290'', ''JC advance'', 1500, %L, ''RJ41CB6501'')', v_src_jc, t),
    '10-digit mobile');
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_receipt(''ZZ Cash Test'', %s, ''Ram'', ''9829012345'', ''JC advance'', 1500, %L, NULL)', v_src_jc, t),
    'registration number is required');
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_receipt(''ZZ Cash Test'', %s, ''Ram'', ''9829012345'', ''JC advance'', 1500, %L, ''RJ41'')', v_src_jc, t),
    'invalid vehicle registration');
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_receipt(''ZZ Cash Test'', %s, ''Ram'', ''9829012345'', ''x'', 10, %L)', v_src_other, t + 1),
    'future');

  r := public.cash_book_post_receipt('ZZ Cash Test', v_src_jc, 'Ram Lal', '+91 98290 12345', 'JC open advance', 1500, t,
                                     'rj 41 cb 6501', NULL, 'JC-123');
  PERFORM pg_temp.ok('receipt voucher RCPT/26-27/ZZC/1', r ->> 'voucher_no' = 'RCPT/26-27/ZZC/1');
  PERFORM pg_temp.ok('receipt normalised', r ->> 'vehicle_reg_no' = 'RJ41CB6501' AND r ->> 'party_mobile' = '9829012345');
  r := public.cash_book_post_receipt('ZZ Cash Test', v_src_other, 'Scrap buyer', '9829012346', 'Scrap', 500, t);
  PERFORM pg_temp.ok('receipt voucher sequential', r ->> 'voucher_no' = 'RCPT/26-27/ZZC/2');
  PERFORM pg_temp.eq('cash 127000', public.cash_book_cash_in_hand('ZZ Cash Test'), 127000);

  -- OUTSIDE WORK requires a valid registration number
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_payment(''ZZ Cash Test'', %s, ''Balaji'', ''Arm bush'', 800)', v_outside),
    'registration number is required');
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_payment(''ZZ Cash Test'', %s, ''Balaji'', ''Arm bush'', 800, false, ''RJ60 CD'')', v_outside),
    'invalid vehicle registration');
  r := public.cash_book_post_payment('ZZ Cash Test', v_outside, 'Balaji', 'Arm bush & wall joint', 800, false, 'rj-60-cd-2307');
  PERFORM pg_temp.ok('payment stored with vehicle', r ->> 'vehicle_reg_no' = 'RJ60CD2307' AND (r ->> 'vehicle_in_master')::boolean
                     AND r ->> 'voucher_no' = 'PYMT/26-27/ZZC/1' AND (r ->> 'entry_date')::date = t);
  -- non-vehicle head with the "for a vehicle" tick also requires it
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_payment(''ZZ Cash Test'', %s, ''Ola'', ''pickup'', 100, true, NULL)', v_taxi),
    'registration number is required');
  PERFORM public.cash_book_post_payment('ZZ Cash Test', v_taxi, 'Ola', 'parts pickup', 200);
  PERFORM pg_temp.eq('cash 126000', public.cash_book_cash_in_hand('ZZ Cash Test'), 126000);

  -- vehicle report shows it
  PERFORM pg_temp.ok('vehicle totals', EXISTS (
    SELECT 1 FROM public.cash_book_vehicle_totals('ZZ Cash Test', NULL, NULL, 'RJ60CD2307') v
     WHERE v.vehicle_reg_no = 'RJ60CD2307' AND v.spent = 800 AND v.payments = 1));
  PERFORM pg_temp.ok('ledger search by vehicle', ((public.cash_book_ledger('ZZ Cash Test', NULL, NULL, 'PYMT', false, 'RJ60 CD 2307')) ->> 'total')::int = 1);
  PERFORM pg_temp.ok('vehicle hint', jsonb_array_length(public.cash_book_vehicle_history('ZZ Cash Test', 'RJ60CD2307') -> 'entries') = 1);

  -- payment / deposit larger than cash in hand rejected by the database
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_payment(''ZZ Cash Test'', %s, ''X'', ''too much'', 126000.01)', v_taxi),
    'more than cash in hand');
  PERFORM pg_temp.expect_error('SELECT public.cash_book_post_deposit(''ZZ Cash Test'', 200000)', 'more than cash in hand');
  r := public.cash_book_post_deposit('ZZ Cash Test', 100000, NULL, 'slip 1');
  PERFORM pg_temp.ok('deposit voucher + default bank', r ->> 'voucher_no' = 'CNTR/26-27/ZZC/1' AND r ->> 'bank_account' = 'TEST BANK-0001');
  PERFORM pg_temp.eq('cash 26000', public.cash_book_cash_in_hand('ZZ Cash Test'), 26000);
END $$;

-- ---------------------------------------------------------------------------
-- 5. Salary / staff advances (acceptance: ₹50,000 advance, ₹10,000 recovery → ₹40,000)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t date := public.cash_book_today();
  m0 date := date_trunc('month', public.cash_book_today())::date;
  m1 date := (date_trunc('month', public.cash_book_today()) + interval '1 month')::date;
  m2 date := (date_trunc('month', public.cash_book_today()) + interval '2 month')::date;
  r jsonb;
  v_adv_entry bigint;
  v_sal_entry bigint;
  v_ret_entry bigint;
  v_adv bigint;
  v_src_staff bigint := (SELECT id FROM public.cash_receipt_sources WHERE needs_staff);
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  -- give the branch enough cash for the test
  PERFORM public.add_accounts_mechanical_payment((SELECT v::bigint FROM cbt WHERE k = 'sre'), 100000, 'cash', NULL, t, NULL);

  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_staff_payment(''ZZ Cash Test'', ''ZZCBST1'', ''advance'', 50000, NULL, NULL, 0, %L::jsonb)',
    json_build_array(json_build_object('month', m1, 'amount', 30000))), 'recovery plan totals');
  r := public.cash_book_post_staff_payment('ZZ Cash Test', 'ZZCBST1', 'advance', 50000, 'Advance for training', NULL, 0,
         jsonb_build_array(jsonb_build_object('month', m1, 'amount', 25000), jsonb_build_object('month', m2, 'amount', 25000)));
  v_adv_entry := (r ->> 'id')::bigint;
  v_adv := (r ->> 'payroll_advance_id')::bigint;
  PERFORM pg_temp.ok('advance row in payroll_advances', EXISTS (
    SELECT 1 FROM public.payroll_advances WHERE id = v_adv AND employee_code = 'ZZCBST1' AND original_amount = 50000
       AND issue_date = t AND status = 'active' AND recovered_amount = 0 AND created_by IS NOT NULL));
  PERFORM pg_temp.eq('advance schedules', (SELECT count(*) FROM public.payroll_advance_schedules WHERE advance_id = v_adv AND status = 'pending'), 2);
  PERFORM pg_temp.eq('outstanding 50000', public.cash_book_employee_outstanding('ZZCBST1'), 50000);
  PERFORM pg_temp.eq('cash 76000', public.cash_book_cash_in_hand('ZZ Cash Test'), 76000);

  -- recovery cannot exceed outstanding
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_staff_payment(''ZZ Cash Test'', ''ZZCBST1'', ''salary'', 1000, NULL, %L, 60000)', m0),
    'exceeds outstanding');

  -- salary for this month with ₹10,000 recovery
  r := public.cash_book_post_staff_payment('ZZ Cash Test', 'ZZCBST1', 'salary', 15000, NULL, m0, 10000);
  v_sal_entry := (r ->> 'id')::bigint;
  PERFORM pg_temp.eq('advance_recovered on entry', (r ->> 'advance_recovered')::numeric, 10000);
  PERFORM pg_temp.eq('cash book outstanding 40000', (r ->> 'advance_outstanding')::numeric, 40000);
  PERFORM pg_temp.eq('payroll_advances.recovered 10000', (SELECT recovered_amount FROM public.payroll_advances WHERE id = v_adv), 10000);
  PERFORM pg_temp.eq('payroll outstanding 40000',
    (SELECT original_amount - recovered_amount FROM public.payroll_advances WHERE id = v_adv), 40000);
  PERFORM pg_temp.ok('schedule for salary month applied by cash book', EXISTS (
    SELECT 1 FROM public.payroll_advance_schedules WHERE advance_id = v_adv AND payroll_month = m0
       AND status = 'applied' AND applied_amount = 10000 AND cash_book_entry_id = v_sal_entry AND cash_book_inserted));
  PERFORM pg_temp.eq('cash 61000', public.cash_book_cash_in_hand('ZZ Cash Test'), 61000);

  -- payroll finalize of that month: does not deduct again, recovered stays 10000
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  INSERT INTO public.payroll_entries (employee_code, payroll_month, salary_type_snapshot, advance_deduction, net_payable)
  VALUES ('ZZCBST1', m0, 'base', 10000, 15000);
  PERFORM public.payroll_finalize_month(m0, 'cb-test');
  PERFORM pg_temp.eq('finalize keeps recovered 10000', (SELECT recovered_amount FROM public.payroll_advances WHERE id = v_adv), 10000);
  PERFORM pg_temp.eq('finalize did not touch future months',
    (SELECT count(*) FROM public.payroll_advance_schedules WHERE advance_id = v_adv AND status = 'pending'), 2);

  -- finalized month: further recovery for it is blocked, reversal of that salary entry is blocked
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_staff_payment(''ZZ Cash Test'', ''ZZCBST1'', ''salary'', 100, NULL, %L, 100)', m0),
    'finalized');
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_reverse_entry(%s, ''test'')', v_sal_entry), 'finalized');

  -- emulate unlock (security code flow is covered by payroll): cash-book row must stay applied
  UPDATE public.payroll_months SET status = 'draft' WHERE payroll_month = m0;
  UPDATE public.payroll_advance_schedules SET status = 'pending', applied_amount = 0
   WHERE payroll_month = m0 AND status = 'applied' AND cash_book_entry_id IS NULL;
  PERFORM public.payroll_advance_recompute(v_adv);
  PERFORM pg_temp.eq('unlock keeps cash-book recovery', (SELECT recovered_amount FROM public.payroll_advances WHERE id = v_adv), 10000);

  -- staff returns ₹5,000 cash
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_receipt(''ZZ Cash Test'', %s, ''Staff One'', ''9829012347'', ''return'', 45000, %L, NULL, ''ZZCBST1'')',
    v_src_staff, t), 'exceeds');
  PERFORM pg_temp.expect_error(format(
    'SELECT public.cash_book_post_receipt(''ZZ Cash Test'', %s, ''Staff One'', ''9829012347'', ''return'', 45000, %L, NULL, NULL)',
    v_src_staff, t), 'staff member is required');
  r := public.cash_book_post_receipt('ZZ Cash Test', v_src_staff, 'Staff One', '9829012347', 'Returned part of advance', 5000, t, NULL, 'ZZCBST1');
  v_ret_entry := (r ->> 'id')::bigint;
  PERFORM pg_temp.eq('return reduces advance', (SELECT recovered_amount FROM public.payroll_advances WHERE id = v_adv), 15000);
  PERFORM pg_temp.eq('outstanding 35000', public.cash_book_employee_outstanding('ZZCBST1'), 35000);
  PERFORM pg_temp.ok('staff report', EXISTS (
    SELECT 1 FROM public.cash_book_staff_advances('ZZ Cash Test') s
     WHERE s.employee_code = 'ZZCBST1' AND s.advance_given = 50000 AND s.recovered_from_salary = 10000
       AND s.returned_in_cash = 5000 AND s.outstanding = 35000 AND s.salary_paid_cash = 15000));

  -- allowance needs a narration, no payroll effect
  PERFORM pg_temp.expect_error(
    'SELECT public.cash_book_post_staff_payment(''ZZ Cash Test'', ''ZZCBST1'', ''allowance'', 500)', 'narration is required');
  PERFORM public.cash_book_post_staff_payment('ZZ Cash Test', 'ZZCBST1', 'allowance', 500, 'Night shift');
  PERFORM pg_temp.eq('allowance no payroll effect', public.cash_book_employee_outstanding('ZZCBST1'), 35000);

  -- reversals (admin only)
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_reverse_entry(%s, ''x'')', v_ret_entry), 'only Admin');
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  PERFORM public.cash_book_reverse_entry(v_ret_entry, 'entered twice');
  PERFORM pg_temp.eq('reversed return restores advance', public.cash_book_employee_outstanding('ZZCBST1'), 40000);
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_reverse_entry(%s, ''x'')', v_adv_entry), 'has recoveries');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_reverse_entry(%s, ''x'')', v_ret_entry), 'already');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_reverse_entry(%s, '''')', v_ret_entry), 'reason is required');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_reverse_entry(%s, ''x'')',
    (SELECT id FROM public.cash_book_entries WHERE entry_kind = 'auto' AND status = 'posted' AND branch = 'ZZ Cash Test' LIMIT 1)),
    'comes from Accounts');

  -- salary recovery in a non-finalized month can be reversed and restores the payroll plan
  r := public.cash_book_post_staff_payment('ZZ Cash Test', 'ZZCBST1', 'salary', 1000, NULL, (m0 - interval '1 month')::date, 4000);
  PERFORM pg_temp.eq('recovery prior month', public.cash_book_employee_outstanding('ZZCBST1'), 36000);
  PERFORM public.cash_book_reverse_entry((r ->> 'id')::bigint, 'wrong month');
  PERFORM pg_temp.eq('recovery reversed', public.cash_book_employee_outstanding('ZZCBST1'), 40000);
  PERFORM pg_temp.ok('inserted schedule removed', NOT EXISTS (
    SELECT 1 FROM public.payroll_advance_schedules WHERE advance_id = v_adv AND payroll_month = (m0 - interval '1 month')::date));

  -- recovery that lands on a payroll-planned (pending) month converts it, and reversal restores it
  r := public.cash_book_post_staff_payment('ZZ Cash Test', 'ZZCBST1', 'salary', 1000, NULL, m0, 0);
  PERFORM pg_temp.ok('salary without recovery ok', (r ->> 'advance_recovered')::numeric = 0);
END $$;

-- planned month conversion + restore (month m1 is pending 25000 in the plan; post salary for it is "future" → use a fresh advance)
DO $$
DECLARE
  m0 date := date_trunc('month', public.cash_book_today())::date;
  r jsonb;
  v_adv bigint;
  v_entry bigint;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  -- advance created by Payroll for this employee with an EMI in the current month (not finalized: use previous month trick)
  UPDATE public.payroll_months SET status = 'draft' WHERE payroll_month = m0;
  INSERT INTO public.payroll_advances (employee_code, issue_date, original_amount, deduction_type, status, created_by)
  VALUES ('ZZCBST1', m0 - 60, 6000, 'emi', 'active', 'payroll-test') RETURNING id INTO v_adv;
  INSERT INTO public.payroll_advance_schedules (advance_id, payroll_month, scheduled_amount, status)
  VALUES (v_adv, (m0 - interval '1 month')::date, 3000, 'pending');

  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  -- FIFO: the older advance (v_adv, issued 60 days ago) is recovered first
  r := public.cash_book_post_staff_payment('ZZ Cash Test', 'ZZCBST1', 'salary', 500, NULL, (m0 - interval '1 month')::date, 3000);
  v_entry := (r ->> 'id')::bigint;
  PERFORM pg_temp.ok('pending plan row converted', EXISTS (
    SELECT 1 FROM public.payroll_advance_schedules WHERE advance_id = v_adv AND status = 'applied' AND applied_amount = 3000
       AND cash_book_entry_id = v_entry AND cash_book_prior_status = 'pending' AND NOT cash_book_inserted));
  PERFORM pg_temp.eq('fifo older advance', (SELECT recovered_amount FROM public.payroll_advances WHERE id = v_adv), 3000);

  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  PERFORM public.cash_book_reverse_entry(v_entry, 'test restore');
  PERFORM pg_temp.ok('plan row restored to pending', EXISTS (
    SELECT 1 FROM public.payroll_advance_schedules WHERE advance_id = v_adv AND status = 'pending' AND scheduled_amount = 3000
       AND applied_amount = 0 AND cash_book_entry_id IS NULL));
  PERFORM pg_temp.eq('fifo older advance restored', (SELECT recovered_amount FROM public.payroll_advances WHERE id = v_adv), 0);
END $$;

-- payroll never deducts more than is outstanding: a cash return leaves less owed than the plan
DO $$
DECLARE
  m0 date := date_trunc('month', public.cash_book_today())::date;
  m3 date := (date_trunc('month', public.cash_book_today()) + interval '3 month')::date;
  v_adv bigint;
  v_src_staff bigint := (SELECT id FROM public.cash_receipt_sources WHERE needs_staff);
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  INSERT INTO public.payroll_advances (employee_code, issue_date, original_amount, deduction_type, status, created_by)
  VALUES ('ZZCBST1', m0 - 90, 6000, 'emi', 'active', 'payroll-test') RETURNING id INTO v_adv;
  INSERT INTO public.payroll_advance_schedules (advance_id, payroll_month, scheduled_amount, status)
  VALUES (v_adv, m3, 6000, 'pending');

  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  PERFORM public.cash_book_post_receipt('ZZ Cash Test', v_src_staff, 'Staff One', '9829012347', 'Part return',
                                        4000, public.cash_book_today(), NULL, 'ZZCBST1');
  PERFORM pg_temp.eq('return hits oldest advance', (SELECT recovered_amount FROM public.payroll_advances WHERE id = v_adv), 4000);

  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  INSERT INTO public.payroll_entries (employee_code, payroll_month, salary_type_snapshot, advance_deduction, net_payable)
  VALUES ('ZZCBST1', m3, 'base', 2000, 10000);
  PERFORM public.payroll_finalize_month(m3, 'cb-test');
  PERFORM pg_temp.ok('finalize caps the instalment at the outstanding 2000', EXISTS (
    SELECT 1 FROM public.payroll_advance_schedules WHERE advance_id = v_adv AND payroll_month = m3
       AND status = 'applied' AND scheduled_amount = 6000 AND applied_amount = 2000));
  PERFORM pg_temp.ok('advance closed, not over-recovered', EXISTS (
    SELECT 1 FROM public.payroll_advances WHERE id = v_adv AND recovered_amount = 6000 AND status = 'closed'));
END $$;

-- ---------------------------------------------------------------------------
-- 6. Append-only, permissions, RLS
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_id bigint := (SELECT id FROM public.cash_book_entries WHERE branch = 'ZZ Cash Test' ORDER BY id LIMIT 1);
  n integer;
  u_view uuid := (SELECT v::uuid FROM cbt WHERE k = 'view');
  u_other uuid := (SELECT v::uuid FROM cbt WHERE k = 'other');
  u_cash uuid := (SELECT v::uuid FROM cbt WHERE k = 'cash');
BEGIN
  PERFORM pg_temp.expect_error(format('UPDATE public.cash_book_entries SET cash_in = cash_in + 1 WHERE id = %s', v_id), 'append-only');
  PERFORM pg_temp.expect_error(format('DELETE FROM public.cash_book_entries WHERE id = %s', v_id), 'append-only');

  -- viewer without the module: no RPC access
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'view'));
  PERFORM pg_temp.expect_error('SELECT public.cash_book_summary(''ZZ Cash Test'', NULL, NULL)', 'permission denied');
  PERFORM pg_temp.expect_error('SELECT public.cash_book_post_deposit(''ZZ Cash Test'', 1)', 'permission denied');
  -- user of another branch: no access to this branch
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'other'));
  PERFORM pg_temp.expect_error('SELECT public.cash_book_post_deposit(''ZZ Cash Test'', 1)', 'permission denied');
  -- cashier cannot change settings
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  PERFORM pg_temp.expect_error('SELECT public.cash_book_save_voucher_series(''ZZ Cash Test'', ''RCPT'', ''X/'', 5, 0)', 'admin only');

  -- RLS as the authenticated role
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', u_view, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO n FROM public.cash_book_entries WHERE branch = 'ZZ Cash Test';
  IF n <> 0 THEN RAISE EXCEPTION 'ASSERT viewer sees no rows: %', n; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', u_other, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO n FROM public.cash_book_entries WHERE branch = 'ZZ Cash Test';
  IF n <> 0 THEN RAISE EXCEPTION 'ASSERT other-branch user sees no rows: %', n; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', u_cash, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO n FROM public.cash_book_entries WHERE branch = 'ZZ Cash Test';
  IF n = 0 THEN RAISE EXCEPTION 'ASSERT cashier sees branch rows'; END IF;
  BEGIN
    INSERT INTO public.cash_book_entries (branch, entry_date, voucher_type, entry_kind, account_name, cash_in)
    VALUES ('ZZ Cash Test', current_date, 'RCPT', 'manual', 'x', 1);
    RAISE EXCEPTION 'ASSERT direct insert should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.cash_book_sync_source('bodyshop_settlement_lines', 1);
    RAISE EXCEPTION 'ASSERT internal sync should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.cash_book_cash_in_hand('ZZ Cash Test');
    RAISE EXCEPTION 'ASSERT internal balance fn should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  EXECUTE 'RESET ROLE';
END $$;

-- ---------------------------------------------------------------------------
-- 7. Voucher series settings
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r jsonb;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  PERFORM pg_temp.eq('max used = receipts so far', public.cash_book_max_used_voucher_no('ZZ Cash Test', 'RCPT/26-27/ZZC/'),
    (SELECT count(DISTINCT voucher_no) FROM public.cash_book_entries WHERE branch = 'ZZ Cash Test' AND voucher_no LIKE 'RCPT/26-27/ZZC/%'));
  PERFORM pg_temp.expect_error('SELECT public.cash_book_save_voucher_series(''ZZ Cash Test'', ''RCPT'', ''RCPT/26-27/ZZC/'', 2, 0)',
    'above ' || public.cash_book_max_used_voucher_no('ZZ Cash Test', 'RCPT/26-27/ZZC/'));
  r := public.cash_book_save_voucher_series('ZZ Cash Test', 'RCPT', 'RCPT/26-27/ZZC/', 500, 4);
  PERFORM pg_temp.ok('series preview', r ->> 'next_voucher' = 'RCPT/26-27/ZZC/0500');
  PERFORM pg_temp.expect_error('SELECT public.cash_book_save_voucher_series(''ZZ Cash Test'', ''PYMT'', ''RCPT/26-27/ZZC/'', 1, 0)', 'already used');
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'cash'));
  r := public.cash_book_post_receipt('ZZ Cash Test', (SELECT id FROM public.cash_receipt_sources WHERE name = 'Other'),
                                     'A', '9829012399', 'misc', 10, public.cash_book_today());
  PERFORM pg_temp.ok('new series used', r ->> 'voucher_no' = 'RCPT/26-27/ZZC/0500');
END $$;

-- ---------------------------------------------------------------------------
-- 8. Tally import (dry run, closing check, duplicate protection)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t date := public.cash_book_today();
  rows jsonb;
  r jsonb;
  v_before numeric;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  v_before := public.cash_book_cash_in_hand('ZZ Cash Test', t - 11);
  PERFORM pg_temp.eq('nothing before cut-over yet', v_before, 100000);
  rows := jsonb_build_array(
    jsonb_build_object('date', t - 30, 'type', 'Rcpt', 'voucher_no', 'RApp/26-27/0447', 'account', 'RAM BABOO-ZZ CASH TEST RJ60CK3813', 'debit', 510),
    jsonb_build_object('date', t - 30, 'type', 'Pymt', 'voucher_no', 'PYMT/26-27/11299', 'account', 'FUEL EXPENSES -ZZ Cash Test', 'credit', 2000, 'narration', 'FUEL FILLING CUSTOMER PAID RJ20CJ5398'),
    jsonb_build_object('date', t - 29, 'type', 'Pymt', 'voucher_no', 'PYMT/26-27/11381', 'account', 'STAFF MOHAN LAL PRAJAPAT', 'credit', 900, 'narration', 'OLD PART REPAIR'),
    jsonb_build_object('date', t - 29, 'type', 'Pymt', 'voucher_no', 'PYMT/26-27/11999', 'account', 'SOME NEW LEDGER', 'credit', 100),
    jsonb_build_object('date', t - 28, 'type', 'Cntr', 'voucher_no', '748', 'account', 'STATE BANK OF INDIA-760445', 'credit', 50000)
  );
  r := public.cash_book_import_tally('ZZ Cash Test', 'test.xlsx', rows, 47510, true);
  PERFORM pg_temp.ok('dry run closing matches', (r ->> 'closing_matches')::boolean AND (r ->> 'valid_rows')::int = 5);
  PERFORM pg_temp.ok('unmatched ledger listed', (r -> 'unmatched_payment_accounts' -> 0 ->> 'account') = 'SOME NEW LEDGER');
  PERFORM pg_temp.eq('dry run writes nothing', public.cash_book_cash_in_hand('ZZ Cash Test', t - 11), 100000);
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_import_tally(''ZZ Cash Test'', ''t'', %L::jsonb, 47000, false)', rows),
    'does not match');
  r := public.cash_book_import_tally('ZZ Cash Test', 'test.xlsx', rows, 47510, false);
  PERFORM pg_temp.eq('imported', (r ->> 'imported')::numeric, 5);
  PERFORM pg_temp.eq('closing after import', public.cash_book_cash_in_hand('ZZ Cash Test', t - 11), 47510);
  PERFORM pg_temp.ok('fuel head mapped + vehicle', EXISTS (
    SELECT 1 FROM public.cash_book_entries e JOIN public.cash_book_heads h ON h.id = e.head_id
     WHERE e.branch = 'ZZ Cash Test' AND e.entry_kind = 'import' AND h.name = 'FUEL EXPENSES' AND e.vehicle_reg_no = 'RJ20CJ5398'));
  PERFORM pg_temp.ok('staff ledger → salary head', EXISTS (
    SELECT 1 FROM public.cash_book_entries e JOIN public.cash_book_heads h ON h.id = e.head_id
     WHERE e.branch = 'ZZ Cash Test' AND h.kind = 'salary' AND e.party_name = 'Mohan Lal Prajapat' AND e.employee_code IS NULL));
  r := public.cash_book_import_tally('ZZ Cash Test', 'test.xlsx', rows, NULL, true);
  PERFORM pg_temp.eq('re-import all duplicates', (r ->> 'already_imported')::numeric, 5);
  r := public.cash_book_import_tally('ZZ Cash Test', 't', jsonb_build_array(
         jsonb_build_object('date', t, 'type', 'Rcpt', 'voucher_no', 'X1', 'account', 'A', 'debit', 1),
         jsonb_build_object('date', t - 25, 'type', 'Jrnl', 'voucher_no', 'X2', 'account', 'A', 'debit', 1)), NULL, true);
  PERFORM pg_temp.ok('row after cut-over rejected', r -> 'errors' -> 0 ->> 'error' LIKE 'on/after the cut-over%');
  PERFORM pg_temp.ok('journal type rejected', r -> 'errors' -> 1 ->> 'error' = 'unsupported voucher type');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_import_tally(''ZZ Cash Test'', ''t'', %L::jsonb, NULL, false)',
    jsonb_build_array(jsonb_build_object('date', t, 'type', 'Rcpt', 'voucher_no', 'X1', 'account', 'A', 'debit', 1))),
    'row error');
END $$;

-- ---------------------------------------------------------------------------
-- 9. Ledger running balance / day book agree with cash in hand
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  l jsonb;
  last_bal numeric;
  d record;
BEGIN
  PERFORM pg_temp.cb_as((SELECT v::uuid FROM cbt WHERE k = 'admin'));
  l := public.cash_book_ledger('ZZ Cash Test', NULL, NULL, NULL, false, NULL, NULL, NULL, NULL, 20000, 0);
  last_bal := (l -> 'rows' -> (jsonb_array_length(l -> 'rows') - 1) ->> 'balance')::numeric;
  PERFORM pg_temp.eq('ledger last balance = cash in hand', last_bal, public.cash_book_cash_in_hand('ZZ Cash Test'));
  SELECT * INTO d FROM public.cash_book_daily('ZZ Cash Test', NULL, NULL) ORDER BY day DESC LIMIT 1;
  PERFORM pg_temp.eq('day book closing = cash in hand', d.closing, public.cash_book_cash_in_hand('ZZ Cash Test'));
  PERFORM pg_temp.eq('summary closing',
    (public.cash_book_summary('ZZ Cash Test', NULL, NULL) ->> 'closing')::numeric, public.cash_book_cash_in_hand('ZZ Cash Test'));
  PERFORM pg_temp.ok('auto-only filter', ((public.cash_book_ledger('ZZ Cash Test', NULL, NULL, NULL, true)) ->> 'total')::int > 0
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.cash_book_ledger('ZZ Cash Test', NULL, NULL, NULL, true, NULL, NULL, NULL, NULL, 1000) -> 'rows') x
                     WHERE x ->> 'entry_kind' <> 'auto'));
END $$;

SELECT 'cash_book_assertions_ok' AS status;
ROLLBACK;
