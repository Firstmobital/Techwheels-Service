-- DBL-0200 Cash Book branch admin — regression assertions (create branch with series, delete branch).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
--
-- Safe on any environment: runs in one transaction that is ROLLED BACK. Uses its own users and
-- branch names ("ZZ Branch Admin A/B"); never touches real branches.
-- Expected final output: status = cash_book_branch_admin_assertions_ok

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

CREATE FUNCTION pg_temp.series(p_code text, p_r bigint DEFAULT 1, p_p bigint DEFAULT 1, p_c bigint DEFAULT 1) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('voucher_type', 'RCPT', 'prefix', 'RCPT/26-27/' || p_code || '/', 'next_no', p_r, 'pad_width', 0),
    jsonb_build_object('voucher_type', 'PYMT', 'prefix', 'PYMT/26-27/' || p_code || '/', 'next_no', p_p, 'pad_width', 3),
    jsonb_build_object('voucher_type', 'CNTR', 'prefix', 'CNTR/26-27/' || p_code || '/', 'next_no', p_c, 'pad_width', 0))
$$;

DO $$
DECLARE
  v_admin uuid := '00000000-0000-4000-8000-00000000cba1';
  v_staff uuid := '00000000-0000-4000-8000-00000000cba2';
  t date := public.cash_book_today();
  r jsonb;
  v_head bigint;
BEGIN
  INSERT INTO auth.users (id, email) VALUES (v_admin, 'cba-admin@cb.test'), (v_staff, 'cba-staff@cb.test');
  INSERT INTO public.users (id, email, full_name, role, is_active) VALUES
    (v_admin, 'cba-admin@cb.test', 'CBA Admin', 'admin', true),
    (v_staff, 'cba-staff@cb.test', 'CBA Staff', 'staff', true)
  ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = true;

  -- non-admin refused
  PERFORM pg_temp.cb_as(v_staff);
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, pg_temp.series('ZBA')), 'admin only');
  PERFORM pg_temp.expect_error('SELECT public.cash_book_delete_branch(''Sitapura'', ''x'')', 'admin only');

  PERFORM pg_temp.cb_as(v_admin);

  -- validation
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, (pg_temp.series('ZBA') - 2)), 'required for receipts, payments and bank deposits');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, jsonb_set(pg_temp.series('ZBA'), '{1,prefix}', to_jsonb('RCPT/26-27/ZBA/'::text))), 'used for two voucher types');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, jsonb_set(pg_temp.series('ZBA'), '{1,voucher_type}', '"RCPT"')), 'given twice');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, jsonb_set(pg_temp.series('ZBA'), '{0,next_no}', '0')), 'whole number of 1 or more');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, jsonb_set(pg_temp.series('ZBA'), '{0,pad_width}', '9')), 'zero padding');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, -1, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, pg_temp.series('ZBA')), 'opening cash must be 0 or more');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t - 1, pg_temp.series('ZBA')), 'start date cannot be before');
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'ZZ Branch Admin A', t, t, jsonb_set(pg_temp.series('ZBA'), '{0,prefix}', to_jsonb((SELECT prefix FROM public.cash_book_voucher_series LIMIT 1)))),
    'already used by another branch');

  -- create with chosen series
  r := public.cash_book_create_branch('  ZZ Branch   Admin A ', 25000, t - 5, t, 90000, '', pg_temp.series('ZBA', 101, 7, 1));
  PERFORM pg_temp.ok('branch name tidied', r ->> 'branch' = 'ZZ Branch Admin A');
  PERFORM pg_temp.ok('default bank applied', r ->> 'default_bank_account' = 'STATE BANK OF INDIA-760445');
  PERFORM pg_temp.ok('three series', jsonb_array_length(r -> 'voucher_series') = 3);
  PERFORM pg_temp.ok('RCPT starts at 101',
    EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'voucher_series') x WHERE x ->> 'next_voucher' = 'RCPT/26-27/ZBA/101'));
  PERFORM pg_temp.ok('PYMT padded',
    EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'voucher_series') x WHERE x ->> 'next_voucher' = 'PYMT/26-27/ZBA/007'));
  PERFORM pg_temp.ok('audit written', EXISTS (SELECT 1 FROM public.audit_logs WHERE action = 'cash_book_branch_created' AND resource_id = 'ZZ Branch Admin A'));
  PERFORM pg_temp.ok('context entry_count 0',
    EXISTS (SELECT 1 FROM jsonb_array_elements(public.cash_book_context() -> 'branches') x
             WHERE x ->> 'branch' = 'ZZ Branch Admin A' AND (x ->> 'entry_count')::int = 0));

  -- duplicate name / same location key refused
  PERFORM pg_temp.expect_error(format('SELECT public.cash_book_create_branch(%L, 0, %L, %L, 150000, NULL, %L::jsonb)',
    'zz branch admin a', t, t, pg_temp.series('ZBX')), 'already exists');

  -- the first voucher posted uses the chosen number
  SELECT id INTO v_head FROM public.cash_book_heads WHERE kind = 'expense' AND NOT is_vehicle_related AND is_active ORDER BY id LIMIT 1;
  r := public.cash_book_post_payment('ZZ Branch Admin A', v_head, 'Tea stall', 'Tea', 100, false, NULL, NULL);
  PERFORM pg_temp.ok('first payment voucher = PYMT/26-27/ZBA/007', r ->> 'voucher_no' = 'PYMT/26-27/ZBA/007');

  -- delete refused once there is history; deactivate instead
  PERFORM pg_temp.expect_error('SELECT public.cash_book_delete_branch(''ZZ Branch Admin A'', ''test'')', 'cannot be deleted');
  PERFORM pg_temp.ok('context entry_count 1',
    EXISTS (SELECT 1 FROM jsonb_array_elements(public.cash_book_context() -> 'branches') x
             WHERE x ->> 'branch' = 'ZZ Branch Admin A' AND (x ->> 'entry_count')::int = 1));

  -- delete a branch with no history
  PERFORM public.cash_book_create_branch('ZZ Branch Admin B', 0, t, t, 150000, NULL, pg_temp.series('ZBB'));
  PERFORM pg_temp.expect_error('SELECT public.cash_book_delete_branch(''ZZ Branch Admin B'', ''  '')', 'reason is required');
  r := public.cash_book_delete_branch('ZZ Branch Admin B', 'added by mistake');
  PERFORM pg_temp.ok('deleted', r ->> 'deleted' = 'ZZ Branch Admin B');
  PERFORM pg_temp.ok('branch gone', NOT EXISTS (SELECT 1 FROM public.cash_book_branches WHERE branch = 'ZZ Branch Admin B'));
  PERFORM pg_temp.ok('series gone', NOT EXISTS (SELECT 1 FROM public.cash_book_voucher_series WHERE branch = 'ZZ Branch Admin B'));
  PERFORM pg_temp.ok('delete audited', EXISTS (SELECT 1 FROM public.audit_logs WHERE action = 'cash_book_branch_deleted'
                                                  AND resource_id = 'ZZ Branch Admin B' AND details ->> 'reason' = 'added by mistake'));
  PERFORM pg_temp.expect_error('SELECT public.cash_book_delete_branch(''ZZ Branch Admin B'', ''again'')', 'not found');

  -- its prefixes are free again
  PERFORM public.cash_book_create_branch('ZZ Branch Admin B', 0, t, t, 150000, NULL, pg_temp.series('ZBB'));
END $$;

SELECT 'cash_book_branch_admin_assertions_ok' AS status;
ROLLBACK;
