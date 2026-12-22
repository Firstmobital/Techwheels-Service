-- DBL-0247: BUSY ledger import workflow (local regression).
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;

DO $prereq$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounts_busy_payment_ledger_import_preview') THEN
    RAISE EXCEPTION 'DBL-0247 migration not applied';
  END IF;
END $prereq$;

SELECT plan(4);

CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;

SELECT has_table('public', 'accounts_busy_payment_ledger_imports', 'ledger imports table exists');

SELECT has_function('public', 'accounts_busy_payment_pending_export_eligible', ARRAY['text', 'date', 'date', 'text']);

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');

SELECT ok(
  (SELECT accounts_busy_payment_pending_export_eligible('cash', DATE '2026-09-02', DATE '2030-12-31') IS NOT NULL),
  'pending export eligible returns json'
);

SELECT ok(
  (SELECT jsonb_typeof(accounts_busy_payment_list_ledger_imports(5)) = 'array'),
  'list ledger imports returns json array'
);

SELECT finish();
ROLLBACK;