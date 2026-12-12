-- Accounts desk v2, Phase 4: clean-up report.
--   psql "$DB_URL" -X -f supabase/tests/accounts_desk/40_cleanup_report.test.sql
-- Needs 00_seed_synthetic.sql and the Phase 1–4 migrations. One transaction, rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;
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

-- Old lines without a reference exist in production; the CHECK is NOT VALID, so drop it here
-- (rolled back) to create one.
ALTER TABLE public.accounts_mechanical_payment_lines DROP CONSTRAINT accounts_mechanical_payment_lines_reference_check;

CREATE TEMP TABLE fx (k text PRIMARY KEY, rid bigint, inv_id bigint) ON COMMIT DROP;
WITH cand AS (
  SELECT e.id, i.id AS inv_id, row_number() OVER (ORDER BY e.id) n
    FROM public.service_reception_entries e
    JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = e.id
   WHERE i.invoice_number IS NOT NULL AND i.billed_amount > 0
     AND NOT EXISTS (SELECT 1 FROM public.accounts_mechanical_payment_lines l WHERE l.reception_entry_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM public.accounts_credit_requests r WHERE r.reception_entry_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM public.accounts_gatepasses g WHERE g.reception_entry_id = e.id)
)
INSERT INTO fx
SELECT (ARRAY['over', 'paisa', 'noinv', 'zero', 'zero_nc', 'old2pct', 'gp', 'ro', 'legacy', 'noref', 'clean'])[n], id, inv_id
  FROM cand WHERE n <= 11;
SELECT is((SELECT count(*) FROM fx), 11::bigint, 'fixtures: 11 untouched cases');
GRANT SELECT ON fx TO PUBLIC;

UPDATE public.accounts_mechanical_invoices i SET billed_amount = v.billed
  FROM (VALUES ('over', 1000.00), ('paisa', 1000.00), ('noinv', 2000.00), ('zero', 0.00), ('zero_nc', 0.00),
               ('old2pct', 50000.00), ('gp', 10000.00), ('ro', 10000.00), ('legacy', 3000.00),
               ('noref', 4000.00), ('clean', 5000.00)) v(k, billed)
  JOIN fx ON fx.k = v.k
 WHERE i.id = fx.inv_id;
UPDATE public.accounts_mechanical_invoices SET invoice_number = NULL WHERE id = (SELECT inv_id FROM fx WHERE k = 'noinv');
UPDATE public.accounts_mechanical_invoices SET no_charge_reason = 'free_service' WHERE id = (SELECT inv_id FROM fx WHERE k = 'zero_nc');

INSERT INTO public.accounts_mechanical_payment_lines
  (reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference, legacy_mode, payment_received_date, posted_by)
SELECT fx.rid, fx.inv_id, v.amount, v.mode, v.ref, v.legacy, current_date - 3, 'test@local'
  FROM (VALUES
    ('over',    1500.00, 'cash',      NULL,       NULL),
    ('paisa',   1000.40, 'cash',      NULL,       NULL),
    ('noinv',    500.00, 'cash',      NULL,       NULL),
    ('old2pct', 49000.00, 'cash',     NULL,       NULL),
    ('old2pct',  1000.00, 'round_off', 'DISCOUNT', 'cash'),   -- old rule: paid in full; new: gap ₹1000 > ₹500
    ('gp',       5000.00, 'cash',      NULL,       NULL),
    ('ro',       9900.00, 'cash',      NULL,       NULL),     -- gap ₹100 ≤ ₹200 limit, no round-off yet
    ('legacy',   2000.00, 'cash',      NULL,       NULL),
    ('legacy',   1000.00, 'legacy',    'cheque 4411', 'other'),
    ('noref',    4000.00, 'upi',       NULL,       NULL),
    ('clean',    5000.00, 'cash',      NULL,       NULL)
  ) v(k, amount, mode, ref, legacy)
  JOIN fx ON fx.k = v.k;

-- a voided legacy line on the clean case must not be listed
INSERT INTO public.accounts_mechanical_payment_lines
  (reception_entry_id, mechanical_invoice_id, amount, payment_mode, legacy_mode, payment_received_date, posted_by,
   voided_at, voided_by_name, void_reason)
SELECT rid, inv_id, 50.00, 'legacy', 'other', current_date - 3, 'test@local', now(), 'test', 'duplicate'
  FROM fx WHERE k = 'clean';

INSERT INTO public.accounts_gatepasses (gp_number, reception_entry_id, billed_amount, issued_by_name, issued_at, is_legacy)
SELECT 'GP-OLD-1', rid, 10000.00, 'legacy', now() - interval '2 days', true FROM fx WHERE k = 'gp';

-- run as Accounts (modify) ------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
CREATE TEMP TABLE rep ON COMMIT DROP AS
SELECT r.*, fx.k FROM public.accounts_cleanup_report() r JOIN fx ON fx.rid = r.reception_entry_id;
SELECT pg_temp.act_reset();

SELECT is((SELECT string_agg(category, ',' ORDER BY category) FROM rep WHERE k = 'over'), 'received_over_billed', 'over: received ₹1500 on ₹1000');
SELECT is((SELECT detail FROM rep WHERE k = 'over'), 'Received ₹1500.00 against a bill of ₹1000.00 (₹500.00 over).', 'over: detail text');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'paisa'), 'received_over_billed_paisa', 'paisa: 40 paise over is its own category');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'noinv'), 'money_no_invoice_number', 'noinv: money, no invoice number');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'zero'), 'zero_bill_no_reason', 'zero: billed ₹0, no reason');
SELECT is((SELECT count(*) FROM rep WHERE k = 'zero_nc'), 0::bigint, 'zero_nc: ₹0 with a reason is not listed');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'old2pct'), 'gatepass_gap_over_limit', 'old2pct: old rule allowed, new gap above limit');
SELECT is((SELECT gap || '/' || round_off_limit FROM rep WHERE k = 'old2pct'), '1000.00/500.00', 'old2pct: gap and limit');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'gp'), 'gatepass_gap_over_limit', 'gp: gatepass out with ₹5000 unpaid');
SELECT ok((SELECT detail LIKE '%gatepass GP-OLD-1 already issued%' FROM rep WHERE k = 'gp'), 'gp: detail names the gatepass');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'ro'), 'round_off_not_booked', 'ro: within limit, round-off not booked');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'legacy'), 'legacy_payment_line', 'legacy: one row for the legacy line');
SELECT is((SELECT line_amount::text || ' ' || line_original_mode || ' ' || line_reference FROM rep WHERE k = 'legacy'), '1000.00 other cheque 4411', 'legacy: line details');
SELECT is((SELECT string_agg(category, ',') FROM rep WHERE k = 'noref'), 'missing_reference', 'noref: UPI line without reference');
SELECT is((SELECT count(*) FROM rep WHERE k = 'clean'), 0::bigint, 'clean: paid in full, voided legacy line ignored');
SELECT ok((SELECT bool_and(suggested_action IS NOT NULL AND category_label IS NOT NULL) FROM rep), 'every row has a label and an action');

-- an approved credit takes a job card off the gatepass list
INSERT INTO public.accounts_credit_requests (reception_entry_id, amount, reason_code, note, expected_date, status,
  requested_by_name, decided_by_name, decided_at, is_legacy)
SELECT rid, 5000.00, 'other', 'test', current_date + 7, 'approved', 'test', 'test', now(), true FROM fx WHERE k = 'gp';
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000003');
SELECT is((SELECT count(*) FROM public.accounts_cleanup_report() r JOIN fx ON fx.rid = r.reception_entry_id WHERE fx.k = 'gp'),
          0::bigint, 'gp: listed no more once credit is approved (accounts view can run it)');
SELECT pg_temp.act_reset();

-- permissions
SELECT pg_temp.act_as('00000000-0000-4000-a000-00000000000b');
SELECT throws_ok('SELECT count(*) FROM public.accounts_cleanup_report()', '42501', NULL, 'no accounts access: refused');
SELECT pg_temp.act_reset();
SELECT ok(NOT has_function_privilege('anon', 'public.accounts_cleanup_report()', 'EXECUTE'), 'anon cannot execute');

SELECT * FROM finish();
ROLLBACK;
