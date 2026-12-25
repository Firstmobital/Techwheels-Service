-- DBL-0278: customer discount mechanical + validation
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;

DO $prereq$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = '00000000-0000-4000-a000-000000000002') THEN
    RAISE EXCEPTION 'Run supabase/tests/accounts_desk/00_seed_synthetic.sql first (local only).';
  END IF;
END $prereq$;

SELECT plan(8);

CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');

CREATE TEMP TABLE fx (k text PRIMARY KEY, rid bigint) ON COMMIT DROP;
WITH cand AS (
  SELECT DISTINCT ON (e.id) e.id
    FROM public.service_reception_entries e
    JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = e.id
   WHERE i.billed_amount = 10990
     AND NOT EXISTS (SELECT 1 FROM public.accounts_mechanical_payment_lines l WHERE l.reception_entry_id = e.id)
   LIMIT 1
)
INSERT INTO fx SELECT 'case', id FROM cand;

UPDATE public.accounts_mechanical_invoices SET billed_amount = 10990, payment_status = 'pending', amount_received = NULL
 WHERE reception_entry_id = (SELECT rid FROM fx);

SELECT lives_ok(
  $$SELECT public.accounts_capture_payment((SELECT rid FROM fx), '[{"mode":"cash","amount":10500}]'::jsonb)$$,
  'capture partial payment'
);

SELECT lives_ok(
  $$SELECT public.accounts_apply_customer_discount('mechanical', (SELECT rid FROM fx), 490, 'Manager Name', 'Mgmt approved waiver', 'test-key-1')$$,
  'apply discount to clear balance'
);

SELECT is(
  (SELECT payment_status FROM public.accounts_mechanical_invoices WHERE reception_entry_id = (SELECT rid FROM fx)),
  'received',
  'payment_status received after discount'
);

SELECT is(
  public.accounts_mechanical_remaining_amount(10990, 10500, 0, 490),
  0::numeric,
  'remaining formula'
);

SELECT is(
  (SELECT (public.accounts_apply_customer_discount('mechanical', (SELECT rid FROM fx), 490, 'Manager Name', 'Mgmt approved waiver', 'test-key-1')->>'duplicate')::boolean),
  true,
  'idempotency duplicate'
);

SELECT throws_ok(
  $$SELECT public.accounts_apply_customer_discount('mechanical', (SELECT rid FROM fx), 1, 'A', 'too much', 'test-key-2')$$,
  '23514',
  NULL,
  'discount cannot exceed outstanding'
);

SELECT throws_ok(
  $$SELECT public.accounts_apply_customer_discount('mechanical', (SELECT rid FROM fx), 10, '', 'missing approver', 'test-key-3')$$,
  '23514',
  NULL,
  'approver required'
);

SELECT lives_ok(
  $$SELECT public.accounts_reverse_customer_discount(
      (SELECT id FROM public.accounts_customer_discounts WHERE idempotency_key = 'test-key-1'),
      'Entered wrong amount'
    )$$,
  'reverse discount'
);

SELECT isnt(
  (SELECT payment_status FROM public.accounts_mechanical_invoices WHERE reception_entry_id = (SELECT rid FROM fx)),
  'received',
  'status reopens after reversal'
);

SELECT * FROM finish();
ROLLBACK;