-- Accounts desk v2, Phase 2: process rules and RPCs.
-- Prerequisites (LOCAL ONLY — never run this file against production or linked prod):
--   1. Apply Accounts desk v2 migrations through 20261214110000 (and DBL-0245 if testing auto-close).
--   2. Load the synthetic seed once on that database:
--        psql "$DB_URL" -X -f supabase/tests/accounts_desk/00_seed_synthetic.sql
--   3. Run this file:
--        psql "$DB_URL" -X -f supabase/tests/accounts_desk/30_process_rpcs.test.sql
-- Everything runs in one transaction and is rolled back at the end.
-- Without the seed, persona UUIDs (e.g. …000003) are missing from public.users and permission
-- inserts fail with user_module_permissions_user_id_fkey.
--
-- Covers: round-off at the boundary (exactly 2% and exactly ₹500), over-bill block and override,
-- reference validation, double gatepass blocked, duplicate print numbering, approver ≠ requester,
-- senior approval over limit, no charge, void, auto-close, follow-ups, legacy wrappers, audit rows
-- for every action, audit log insert-only, cached status = live status.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;

DO $prereq$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users u
     WHERE u.id = '00000000-0000-4000-a000-000000000002'
       AND u.email = 'accounts@test.local'
  ) THEN
    RAISE EXCEPTION
      'Accounts desk test seed not loaded: public.users is missing persona accounts@test.local (…000002). '
      'On a LOCAL database only, run supabase/tests/accounts_desk/00_seed_synthetic.sql first. '
      'Do not run this test file on production.';
  END IF;
END $prereq$;

SELECT * FROM no_plan();

-- helpers --------------------------------------------------------------------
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

-- personas (00_seed_synthetic.sql)
--   ACC  …02 accounts:modify            APPR …04 accounts:modify + credit_approve
--   SNR  …03 accounts:view (+ credit_approve, credit_senior granted below)
--   SA   …05 service_advisor:modify      ADMIN …01
CREATE TEMP TABLE who (k text PRIMARY KEY, uid uuid) ON COMMIT DROP;
INSERT INTO who VALUES
  ('acc',   '00000000-0000-4000-a000-000000000002'),
  ('snr',   '00000000-0000-4000-a000-000000000003'),
  ('appr',  '00000000-0000-4000-a000-000000000004'),
  ('sa',    '00000000-0000-4000-a000-000000000005'),
  ('admin', '00000000-0000-4000-a000-000000000001'),
  ('none',  '00000000-0000-4000-a000-00000000000b');
GRANT SELECT ON who TO PUBLIC;

INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify)
SELECT '00000000-0000-4000-a000-000000000003', m.id, true, true FROM public.modules m
 WHERE m.name IN ('accounts_credit_approve', 'accounts_credit_senior')
ON CONFLICT (user_id, module_id) DO UPDATE SET can_view = true, can_modify = true;
INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify)
SELECT '00000000-0000-4000-a000-000000000004', m.id, true, true FROM public.modules m
 WHERE m.name IN ('accounts_credit_approve', 'accounts_override')
ON CONFLICT (user_id, module_id) DO UPDATE SET can_view = true, can_modify = true;

-- fixtures: untouched Mark-Done cases with an invoice number, distinct valid phones
CREATE TEMP TABLE fx (k text PRIMARY KEY, rid bigint) ON COMMIT DROP;
WITH cand AS (
  SELECT DISTINCT ON (public.cash_book_normalize_mobile(e.owner_phone)) e.id
    FROM public.service_reception_entries e
    JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = e.id
   WHERE i.invoice_number IS NOT NULL
     AND public.cash_book_normalize_mobile(e.owner_phone) IS NOT NULL
     AND NULLIF(btrim(e.sa_employee_code), '') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.accounts_mechanical_payment_lines l WHERE l.reception_entry_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM public.accounts_credit_requests r WHERE r.reception_entry_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM public.accounts_gatepasses g WHERE g.reception_entry_id = e.id)
   ORDER BY public.cash_book_normalize_mobile(e.owner_phone), e.id
), numbered AS (
  SELECT id, row_number() OVER (ORDER BY id) n FROM cand
)
INSERT INTO fx
SELECT (ARRAY['a', 'a2', 'b', 'b2', 'c', 'd', 'e', 'nc', 'ref', 'old'])[n], id FROM numbered WHERE n <= 10;
GRANT SELECT ON fx TO PUBLIC;

-- e shares d's phone (same customer)
UPDATE public.service_reception_entries SET owner_phone = (SELECT owner_phone FROM public.service_reception_entries WHERE id = (SELECT rid FROM fx WHERE k = 'd'))
 WHERE id = (SELECT rid FROM fx WHERE k = 'e');

UPDATE public.accounts_mechanical_invoices i SET billed_amount = v.billed
  FROM (VALUES ('a', 10000.00), ('a2', 10000.00), ('b', 30000.00), ('b2', 30000.00), ('c', 1000.00),
               ('d', 50000.00), ('e', 20000.00), ('nc', 0.00), ('ref', 5000.00), ('old', 8000.00)) v(k, billed)
  JOIN fx ON fx.k = v.k
 WHERE i.reception_entry_id = fx.rid;

SELECT is((SELECT count(*) FROM fx), 10::bigint, 'fixtures: 10 untouched cases');

CREATE OR REPLACE FUNCTION pg_temp.rid(p_k text) RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT rid FROM fx WHERE k = p_k $$;
-- Status as the database sees it (read as postgres, then back to the current persona).
CREATE OR REPLACE FUNCTION pg_temp.st(p_k text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_role text := current_setting('role');
  v jsonb;
BEGIN
  PERFORM set_config('role', 'postgres', true);
  v := public.accounts_status_json(pg_temp.rid(p_k));
  PERFORM set_config('role', v_role, true);
  RETURN v;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.phone(p_k text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_role text := current_setting('role');
  v text;
BEGIN
  PERFORM set_config('role', 'postgres', true);
  SELECT owner_phone INTO v FROM public.service_reception_entries WHERE id = pg_temp.rid(p_k);
  PERFORM set_config('role', v_role, true);
  RETURN v;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.u(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT uid FROM who WHERE k = p_k $$;

-- ── Round-off boundaries ─────────────────────────────────────────────────────
SELECT pg_temp.act_as(pg_temp.u('acc'));

-- billed 10,000 → limit = min(2% = 200, 500) = 200
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('a'), '[{"mode":"cash","amount":9800}]') $$,
  'capture ₹9,800 on ₹10,000 bill');
SELECT is(pg_temp.st('a')->>'status', 'settled_round_off', 'gap exactly 2% (₹200) → settled_round_off');
SELECT is((pg_temp.st('a')->>'round_off')::numeric, 200.00, 'auto round-off line of ₹200 booked');
SELECT is((pg_temp.st('a')->>'round_off_limit')::numeric, 200.00, 'round-off limit is 2% of bill');

SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('a2'), '[{"mode":"cash","amount":9799.99}]') $$,
  'capture ₹9,799.99 on ₹10,000 bill');
SELECT is(pg_temp.st('a2')->>'status', 'part_paid', 'gap ₹200.01 (just over 2%) → part_paid');
SELECT is((pg_temp.st('a2')->>'round_off')::numeric, 0::numeric, 'no round-off booked over the limit');

-- billed 30,000 → 2% = 600, capped at 500
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('b'), '[{"mode":"upi","amount":29500,"reference":"UTR1"}]') $$,
  'capture ₹29,500 on ₹30,000 bill');
SELECT is(pg_temp.st('b')->>'status', 'settled_round_off', 'gap exactly ₹500 (the cap) → settled_round_off');
SELECT is((pg_temp.st('b')->>'round_off_limit')::numeric, 500.00, 'limit capped at ₹500');
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('b2'), '[{"mode":"upi","amount":29499.99,"reference":"UTR2"}]') $$,
  'capture ₹29,499.99 on ₹30,000 bill');
SELECT is(pg_temp.st('b2')->>'status', 'part_paid', 'gap ₹500.01 → part_paid');

-- invoice row is kept in step by the trigger
SELECT pg_temp.act_reset();
SELECT is((SELECT row(amount_received, round_off_amount, payment_status, desk_status::text)::text
             FROM public.accounts_mechanical_invoices WHERE reception_entry_id = pg_temp.rid('a')),
          row(9800.00, 200.00, 'received', 'settled_round_off')::text,
          'amount_received excludes round-off; payment_status received; desk_status cached');

-- ── Over-bill capture (DBL-0240: reason required; no Accounts Override permission) ─
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('c'), '[{"mode":"cash","amount":1200}]') $$,
  '%override reason is required%', 'over-bill without reason refused');
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('c'), '[{"mode":"cash","amount":1200}]', 'customer paid extra') $$,
  'accounts user may capture over-bill with a reason');
SELECT is((SELECT override_reason FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('c') AND voided_at IS NULL),
  'customer paid extra', 'override reason stored on the line');
SELECT is(pg_temp.st('c')->>'status', 'settled', 'over-paid case is settled');

-- ── Reference-number validation ──────────────────────────────────────────────
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"upi","amount":100}]') $$,
  '%reference number is required for UPI%', 'UPI without reference refused');
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"card","amount":100,"reference":"  "}]') $$,
  '%reference number is required for CARD%', 'blank card reference refused');
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"neft","amount":100}]') $$,
  '%reference number is required for NEFT%', 'NEFT without reference refused');
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"cheque","amount":100}]') $$,
  '%reference number is required for CHEQUE%', 'cheque without reference refused');
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"round_off","amount":100}]') $$,
  '%mode must be cash, upi, card, neft or cheque%', 'round_off cannot be captured by hand');
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"cash","amount":100},{"mode":"upi","amount":50}]') $$,
  '%line 2: reference number is required%', 'one bad line rejects the whole capture');
SELECT is((SELECT count(*) FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('ref')), 0::bigint,
  'nothing written when a line is invalid');
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"cash","amount":100,"reference":"ignored"},{"mode":"neft","amount":200,"reference":"NEFT123"}]') $$,
  'cash + NEFT with reference accepted');
SELECT is((SELECT array_agg(COALESCE(reference, '∅') ORDER BY payment_mode) FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('ref')),
  ARRAY['∅', 'NEFT123'], 'cash reference dropped, NEFT reference kept');
SELECT pg_temp.act_reset();
SELECT throws_ok($$ INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, payment_received_date)
                    SELECT reception_entry_id, id, 10, 'upi', current_date FROM public.accounts_mechanical_invoices WHERE reception_entry_id = pg_temp.rid('ref') $$,
  '23514', NULL, 'table CHECK refuses a new UPI line without reference');

-- ── Lines are immutable; void is the only edit ───────────────────────────────
SELECT throws_like($$ UPDATE public.accounts_mechanical_payment_lines SET amount = amount + 1 WHERE reception_entry_id = pg_temp.rid('ref') $$,
  '%cannot be edited%', 'direct edit of a line refused');
SELECT throws_like($$ DELETE FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('ref') $$,
  '%cannot be deleted%', 'direct delete of a line refused');
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT throws_ok($$ INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, payment_received_date)
                    VALUES (pg_temp.rid('ref'), 1, 10, 'cash', current_date) $$,
  '42501', NULL, 'app users cannot insert lines directly');

-- void a real payment on b → its round-off is voided too
SELECT throws_like($$ SELECT public.accounts_void_payment_line((SELECT id FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('b') AND payment_mode = 'upi'), '  ') $$,
  '%reason is required%', 'void needs a reason');
SELECT lives_ok($$ SELECT public.accounts_void_payment_line((SELECT id FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('b') AND payment_mode = 'upi'), 'wrong UTR') $$,
  'void the UPI line on b');
SELECT is((SELECT count(*) FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('b') AND voided_at IS NULL), 0::bigint,
  'round-off line voided with it');
SELECT is(pg_temp.st('b')->>'status', 'awaiting_payment', 'b is awaiting payment again');
SELECT throws_like($$ SELECT public.accounts_void_payment_line((SELECT id FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('b') AND payment_mode = 'upi'), 'again') $$,
  '%already voided%', 'cannot void twice');
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('b'), '[{"mode":"upi","amount":29600,"reference":"UTR1-CORRECT"}]') $$,
  'recapture after void');
SELECT is(pg_temp.st('b')->>'status', 'settled_round_off', 're-captured: round-off booked again');
SELECT is((pg_temp.st('b')->>'round_off')::numeric, 400.00, 'new round-off is the new gap');

-- ── Gatepass: one per JC, numbering, duplicate prints, cancel ────────────────
SELECT throws_like($$ SELECT public.accounts_issue_gatepass(pg_temp.rid('a2')) $$,
  '%gatepass not allowed: status is part_paid%', 'no gatepass while part paid');
SELECT lives_ok($$ SELECT public.accounts_issue_gatepass(pg_temp.rid('a')) $$, 'issue gatepass for a (round-off)');
SELECT matches((SELECT gp_number FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL),
  '^GP-[0-9]{4}-[0-9]{6}$', 'GP number like GP-2627-004812');
SELECT pg_temp.act_reset();
SELECT is((SELECT gp_number FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL),
  'GP-' || public.accounts_fy_code(now()) || '-' || lpad((SELECT last_no FROM public.accounts_gatepass_counters WHERE fy = public.accounts_fy_code(now()))::text, 6, '0'),
  'GP number uses the current financial year series');
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT is((SELECT issued_reason::text FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL),
  'round_off', 'release reason round_off');
SELECT throws_ok($$ SELECT public.accounts_issue_gatepass(pg_temp.rid('a')) $$, '23505', NULL, 'second gatepass for the same JC blocked');
SELECT is(pg_temp.st('a')->>'can_gatepass', 'false', 'can_gatepass false once issued');
SELECT is(pg_temp.st('a')->>'can_reprint', 'true', 'can_reprint true once issued');
SELECT pg_temp.act_reset();
SELECT is((SELECT row(gate_pass_issued, gate_pass_number)::text FROM public.service_reception_entries WHERE id = pg_temp.rid('a')),
  (SELECT row(true, gp_number)::text FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL),
  'job card gate_pass_* still written for the customer app');
SELECT pg_temp.act_as(pg_temp.u('acc'));

SELECT is((SELECT row(r->>'copy_no', r->>'is_duplicate')::text FROM (SELECT public.accounts_print_gatepass((SELECT id FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL)) r) x),
  row('1', 'false')::text, 'first print is copy 1, original');
SELECT is((SELECT row(r->>'copy_no', r->>'is_duplicate')::text FROM (SELECT public.accounts_print_gatepass((SELECT id FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL)) r) x),
  row('2', 'true')::text, 'second print is copy 2, DUPLICATE');
SELECT is((SELECT (r->>'copy_no')::int FROM (SELECT public.accounts_print_gatepass((SELECT id FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL)) r) x),
  3, 'third print is copy 3');

SELECT throws_ok($$ SELECT public.accounts_cancel_gatepass((SELECT id FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL), 'wrong vehicle') $$,
  '42501', NULL, 'Accounts user cannot cancel a gatepass');
SELECT pg_temp.act_as(pg_temp.u('appr'));
SELECT lives_ok($$ SELECT public.accounts_cancel_gatepass((SELECT id FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') AND cancelled_at IS NULL), 'printed on wrong JC') $$,
  'manager cancels the gatepass');
SELECT throws_like($$ SELECT public.accounts_print_gatepass((SELECT id FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a') ORDER BY id LIMIT 1)) $$,
  '%cancelled%', 'cancelled gatepass cannot be printed');
SELECT is(pg_temp.st('a')->>'can_gatepass', 'true', 'can issue again after cancel');
SELECT lives_ok($$ SELECT public.accounts_issue_gatepass(pg_temp.rid('a')) $$, 're-issue after cancel');
SELECT is((SELECT count(DISTINCT gp_number) FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a')), 2::bigint,
  're-issued gatepass has a new number');

-- ── Credit: senior needed over limit (individual has no limit) ───────────────
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT throws_like($$ SELECT public.accounts_request_credit(pg_temp.rid('a2'), 200.01, 'customer_pays_later', 'pays Friday', public.accounts_today() - 1) $$,
  '%cannot be before today%', 'expected date in the past refused');
SELECT throws_like($$ SELECT public.accounts_request_credit(pg_temp.rid('a2'), 200.01, 'customer_pays_later', '', public.accounts_today() + 3) $$,
  '%note is required%', 'note required');
SELECT throws_like($$ SELECT public.accounts_request_credit(pg_temp.rid('a2'), 500, 'customer_pays_later', 'x', public.accounts_today() + 3) $$,
  '%at most the remaining%', 'credit amount cannot exceed the gap');
SELECT throws_like($$ SELECT public.accounts_request_credit(pg_temp.rid('a'), 10, 'other', 'x', public.accounts_today()) $$,
  '%credit cannot be requested%', 'no credit request on a settled case');
SELECT lives_ok($$ SELECT public.accounts_request_credit(pg_temp.rid('a2'), 200.01, 'customer_pays_later', 'pays Friday', public.accounts_today() + 3) $$,
  'request credit on a2');
SELECT is(pg_temp.st('a2')->>'status', 'credit_requested', 'a2 → credit_requested');
SELECT is(pg_temp.st('a2')->>'credit_needs_senior', 'true', 'individual customer (no limit) needs senior');
SELECT throws_like($$ SELECT public.accounts_request_credit(pg_temp.rid('a2'), 100, 'other', 'again', public.accounts_today()) $$,
  '%credit cannot be requested%', 'only one open request per job card');
SELECT throws_ok($$ SELECT public.accounts_decide_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('a2') AND status = 'requested'), true, NULL) $$,
  '42501', NULL, 'Accounts user without Credit Approve cannot decide');
SELECT pg_temp.act_as(pg_temp.u('appr'));
SELECT throws_like($$ SELECT public.accounts_decide_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('a2') AND status = 'requested'), true, NULL) $$,
  '%needs a senior manager%', 'manager cannot approve a request that needs senior');
SELECT pg_temp.act_as(pg_temp.u('snr'));
SELECT lives_ok($$ SELECT public.accounts_decide_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('a2') AND status = 'requested'), true, 'ok, known customer') $$,
  'senior manager approves');
SELECT is(pg_temp.st('a2')->>'status', 'on_credit', 'a2 → on_credit');
SELECT is(pg_temp.st('a2')->>'can_gatepass', 'true', 'on credit → gatepass allowed');
SELECT pg_temp.act_reset();
SELECT is((SELECT keep_on_credit FROM public.accounts_mechanical_invoices WHERE reception_entry_id = pg_temp.rid('a2')), true,
  'old keep_on_credit column mirrors the approval');
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT lives_ok($$ SELECT public.accounts_issue_gatepass(pg_temp.rid('a2')) $$, 'gatepass on credit');
SELECT is((SELECT issued_reason::text FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('a2')), 'on_credit', 'release reason on_credit');

-- follow-up and ageing
SELECT lives_ok($$ SELECT public.accounts_log_followup((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('a2') AND status = 'approved'), 'called, pays Friday', NULL) $$,
  'log a follow-up');
SELECT is((SELECT next_followup_date FROM public.accounts_credit_followups ORDER BY id DESC LIMIT 1), public.accounts_today() + 3,
  'next follow-up defaults to every 3 days');
SELECT is((SELECT r->>'bucket' FROM jsonb_array_elements(public.list_accounts_credit_ageing(NULL, false, 500, 0)->'rows') r
            WHERE (r->>'reception_entry_id')::bigint = pg_temp.rid('a2')), '0_7', 'ageing: new credit in the 0–7 bucket');
SELECT is((SELECT r->>'last_followup_note' FROM jsonb_array_elements(public.list_accounts_credit_ageing('0_7', false, 500, 0)->'rows') r
            WHERE (r->>'reception_entry_id')::bigint = pg_temp.rid('a2')), 'called, pays Friday', 'ageing shows the last follow-up');

-- collect in full → request closed automatically
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('a2'), '[{"mode":"cash","amount":200.01}]') $$, 'collect the credit');
SELECT is((SELECT status::text FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('a2')), 'closed', 'credit request closed automatically');
SELECT is(pg_temp.st('a2')->>'status', 'settled', 'a2 settled');
SELECT throws_like($$ SELECT public.accounts_log_followup((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('a2')), 'x', NULL) $$,
  '%approved and open%', 'no follow-up on closed credit');

-- ── Credit: corporate limit, approver ≠ requester, reject ────────────────────
SELECT pg_temp.act_reset();
INSERT INTO public.accounts_customers (phone, display_name, customer_type)
VALUES (pg_temp.phone('d'), 'D individual', 'individual')
ON CONFLICT (phone) DO NOTHING;
SELECT pg_temp.act_as(pg_temp.u('snr'));
SELECT lives_ok($$ SELECT public.accounts_set_customer(pg_temp.phone('d'), 'corporate', 'Test Fleet Pvt Ltd', '08ABCDE1234F1Z5') $$,
  'senior sets the customer to corporate');
SELECT pg_temp.act_as(pg_temp.u('appr'));
SELECT is(public.accounts_credit_check(pg_temp.rid('d'), 50000, public.accounts_today() + 10)->>'needs_senior', 'false',
  'corporate ₹50,000 for 10 days is within limit');
SELECT is(public.accounts_credit_check(pg_temp.rid('d'), 50000, public.accounts_today() + 31)->'senior_reasons', '["beyond_max_days"]'::jsonb,
  'beyond 30 days needs senior');
SELECT is(public.accounts_credit_check(pg_temp.rid('d'), 200000.01, public.accounts_today() + 5)->'senior_reasons', '["over_limit"]'::jsonb,
  'over ₹2,00,000 needs senior');
SELECT lives_ok($$ SELECT public.accounts_request_credit(pg_temp.rid('d'), 50000, 'corporate_billing_cycle', 'monthly bill', public.accounts_today() + 10) $$,
  'manager raises a request (as requester)');
SELECT throws_like($$ SELECT public.accounts_decide_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('d') AND status = 'requested'), true, NULL) $$,
  '%cannot decide a credit request you raised%', 'approver cannot be the requester');
SELECT pg_temp.act_as(pg_temp.u('snr'));
SELECT lives_ok($$ SELECT public.accounts_decide_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('d') AND status = 'requested'), true, NULL) $$,
  'another manager approves');
SELECT pg_temp.act_as(pg_temp.u('appr'));
SELECT is(public.accounts_credit_check(pg_temp.rid('e'), 150000, public.accounts_today() + 5)->>'already_on_credit', '50000.00',
  'same customer: other open credit counts toward the limit');
SELECT is(public.accounts_credit_check(pg_temp.rid('e'), 150000.01, public.accounts_today() + 5)->'senior_reasons', '["over_limit"]'::jsonb,
  'open credit + this request over the limit needs senior');

SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT lives_ok($$ SELECT public.accounts_request_credit(pg_temp.rid('e'), 1000, 'customer_pays_later', 'will pay next week', public.accounts_today() + 7) $$,
  'request credit on e');
SELECT is((SELECT needs_senior FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('e') AND status = 'requested'), false,
  'within corporate limit: manager can decide');
SELECT pg_temp.act_as(pg_temp.u('appr'));
SELECT throws_like($$ SELECT public.accounts_decide_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('e') AND status = 'requested'), false, '  ') $$,
  '%note is required to reject%', 'reject needs a note');
SELECT lives_ok($$ SELECT public.accounts_decide_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('e') AND status = 'requested'), false, 'customer has old dues') $$,
  'manager rejects');
SELECT is(pg_temp.st('e')->>'status', 'credit_rejected', 'e → credit_rejected');
SELECT is(pg_temp.st('e')->>'can_request_credit', 'true', 'can request again after rejection');
SELECT pg_temp.act_reset();
SELECT is((SELECT count(*) FROM public.staff_tasks t JOIN public.service_reception_entries e ON upper(btrim(e.sa_employee_code)) = t.assigned_to_employee_code
            WHERE e.id = pg_temp.rid('e') AND t.linked_job_card_no = upper(btrim(e.jc_number)) AND t.source_type = 'system_auto'
              AND t.title LIKE 'Credit rejected:%'), 1::bigint,
  'rejection creates a Task for the job card''s SA');

-- revoke
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT throws_ok($$ SELECT public.accounts_revoke_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('d') AND status = 'approved'), 'x') $$,
  '42501', NULL, 'Accounts user cannot revoke credit');
SELECT pg_temp.act_as(pg_temp.u('appr'));
SELECT lives_ok($$ SELECT public.accounts_revoke_credit((SELECT id FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('d') AND status = 'approved'), 'customer stopped paying') $$,
  'manager revokes credit');
SELECT is(pg_temp.st('d')->>'status', 'awaiting_payment', 'revoked credit → awaiting payment');

-- ── No charge ────────────────────────────────────────────────────────────────
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT throws_ok($$ SELECT public.accounts_set_no_charge(pg_temp.rid('nc'), 'warranty') $$, '42501', NULL, 'Accounts user cannot set No charge');
SELECT is(pg_temp.st('nc')->>'status', 'awaiting_payment', 'billed ₹0 without a reason → awaiting_payment');
SELECT is(pg_temp.st('nc')->>'can_capture', 'false', 'nothing to capture on ₹0 bill');
SELECT pg_temp.act_as(pg_temp.u('sa'));
SELECT throws_like($$ SELECT public.accounts_set_no_charge(pg_temp.rid('ref'), 'warranty') $$, '%billed = ₹0%', 'No charge only when billed is 0');
SELECT throws_like($$ SELECT public.accounts_set_no_charge(pg_temp.rid('nc'), 'free_lunch') $$, '%must be free_service, warranty, goodwill or internal%', 'unknown reason refused');
SELECT lives_ok($$ SELECT public.accounts_set_no_charge(pg_temp.rid('nc'), 'warranty') $$, 'SA sets No charge');
SELECT is(pg_temp.st('nc')->>'status', 'no_charge', 'nc → no_charge');
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT throws_like($$ SELECT public.accounts_capture_payment(pg_temp.rid('nc'), '[{"mode":"cash","amount":10}]') $$, '%No charge%', 'no capture on a No charge case');
SELECT lives_ok($$ SELECT public.accounts_issue_gatepass(pg_temp.rid('nc')) $$, 'gatepass for No charge');
SELECT is((SELECT issued_reason::text FROM public.accounts_gatepasses WHERE reception_entry_id = pg_temp.rid('nc')), 'no_charge', 'release reason no_charge');
SELECT pg_temp.act_reset();
UPDATE public.accounts_mechanical_invoices SET billed_amount = 100 WHERE reception_entry_id = pg_temp.rid('nc');
SELECT is((SELECT no_charge_reason FROM public.accounts_mechanical_invoices WHERE reception_entry_id = pg_temp.rid('nc')), NULL,
  'No charge reason cleared if billed changes from 0');

-- ── Old screens' RPCs on the new rules ───────────────────────────────────────
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT lives_ok($$ SELECT public.add_accounts_mechanical_payment(pg_temp.rid('old'), 7000, 'bank', 'IMPS9', public.accounts_today(), NULL) $$,
  'old add RPC still works');
SELECT is((SELECT payment_mode FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('old')), 'neft', 'bank stored as neft');
SELECT throws_like($$ SELECT public.add_accounts_mechanical_payment(pg_temp.rid('old'), 7000, 'cash', NULL, public.accounts_today(), NULL) $$,
  '%override reason is required%', 'old add RPC is blocked from over-billing without a reason');
SELECT throws_like($$ SELECT public.set_accounts_mechanical_keep_on_credit(pg_temp.rid('old'), true, 'x') $$,
  '%replaced by Request credit%', 'old one-step Keep on Credit is gone');
SELECT lives_ok($$ SELECT public.add_accounts_mechanical_payment(pg_temp.rid('old'), 1000, 'cash', NULL, public.accounts_today(), NULL) $$, 'pay the rest');
SELECT is((SELECT r1->>'gate_pass_no' = r2->>'gate_pass_no' FROM (SELECT public.issue_accounts_mechanical_gatepass(pg_temp.rid('old')) r1) a,
                                                                  (SELECT public.issue_accounts_mechanical_gatepass(pg_temp.rid('old')) r2) b),
  true, 'old issue RPC returns the same gatepass on a second call');
SELECT pg_temp.act_as(pg_temp.u('admin'));
SELECT lives_ok($$ SELECT public.delete_accounts_mechanical_payment((SELECT id FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('old') AND payment_mode = 'cash')) $$,
  'old delete RPC (admin)');
SELECT is((SELECT voided_at IS NOT NULL FROM public.accounts_mechanical_payment_lines WHERE reception_entry_id = pg_temp.rid('old') AND payment_mode = 'cash'), true,
  'old delete now voids the line (row kept)');

-- ── Permissions ──────────────────────────────────────────────────────────────
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000003');  -- accounts:view only (credit perms granted above)
SELECT throws_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('ref'), '[{"mode":"cash","amount":1}]') $$, '42501', NULL,
  'view-only Accounts user cannot capture');
SELECT pg_temp.act_as(pg_temp.u('none'));
SELECT throws_ok($$ SELECT public.accounts_row_status(pg_temp.rid('ref')) $$, '42501', NULL, 'no Accounts access → status refused');
SELECT throws_ok($$ SELECT public.list_accounts_credit_requests() $$, '42501', NULL, 'no Accounts access → approvals queue refused');
SELECT pg_temp.act_reset();
SELECT ok(NOT has_function_privilege('authenticated', 'public.accounts_row_status_internal(bigint)', 'EXECUTE'), 'internal status function not callable by the app');
SELECT ok(NOT has_function_privilege('authenticated', 'public.accounts_audit(text,text,bigint,text,jsonb,jsonb)', 'EXECUTE'), 'audit writer not callable by the app');
SELECT ok(NOT has_function_privilege('anon', 'public.accounts_capture_payment(bigint,jsonb,text)', 'EXECUTE'), 'anon cannot capture');

-- ── Audit: every action wrote a row; the log is insert-only ──────────────────
SELECT is(
  (SELECT array_agg(a ORDER BY a) FROM unnest(ARRAY[
     'capture', 'capture_override', 'auto_round_off', 'void', 'void_round_off',
     'issue', 'print', 'reprint', 'cancel',
     'request', 'approve', 'reject', 'revoke', 'auto_close', 'followup',
     'set_no_charge']) a
    WHERE NOT EXISTS (SELECT 1 FROM public.accounts_audit_log l
                       WHERE l.action = a AND (l.reception_entry_id IN (SELECT rid FROM fx)))),
  NULL, 'audit rows written for every action on the test job cards');
SELECT is((SELECT count(*) FROM public.accounts_audit_log WHERE action = 'update' AND entity = 'customer'), 1::bigint, 'customer change audited');
SELECT ok((SELECT bool_and(actor IS NOT NULL AND actor_name IS NOT NULL)
             FROM public.accounts_audit_log WHERE reception_entry_id IN (SELECT rid FROM fx) AND action <> 'auto_close'),
  'audit rows carry the actor');
SELECT throws_like($$ UPDATE public.accounts_audit_log SET action = 'x' WHERE id = (SELECT max(id) FROM public.accounts_audit_log) $$,
  '%insert-only%', 'audit log: UPDATE refused even for the table owner');
SELECT throws_like($$ DELETE FROM public.accounts_audit_log WHERE id = (SELECT max(id) FROM public.accounts_audit_log) $$,
  '%insert-only%', 'audit log: DELETE refused even for the table owner');
SELECT pg_temp.act_as(pg_temp.u('admin'));
SELECT throws_ok($$ DELETE FROM public.accounts_audit_log $$, '42501', NULL, 'audit log: admin cannot delete');
SELECT throws_ok($$ INSERT INTO public.accounts_audit_log (entity, action) VALUES ('x', 'x') $$, '42501', NULL, 'audit log: app cannot insert directly');
SELECT pg_temp.act_reset();

-- ── Partial + full payment while credit still awaiting approval (DBL-0245) ────
INSERT INTO fx (k, rid)
SELECT 'cp', e.id
  FROM public.service_reception_entries e
  JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = e.id
 WHERE i.invoice_number IS NOT NULL
   AND e.id NOT IN (SELECT rid FROM fx)
   AND NOT EXISTS (SELECT 1 FROM public.accounts_mechanical_payment_lines l WHERE l.reception_entry_id = e.id)
   AND NOT EXISTS (SELECT 1 FROM public.accounts_credit_requests r WHERE r.reception_entry_id = e.id)
 ORDER BY e.id
 LIMIT 1;
UPDATE public.accounts_mechanical_invoices SET billed_amount = 5000.00
 WHERE reception_entry_id = pg_temp.rid('cp');
SELECT pg_temp.act_as(pg_temp.u('acc'));
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('cp'), '[{"mode":"cash","amount":1000}]') $$,
  'initial part-pay on cp');
SELECT lives_ok($$ SELECT public.accounts_request_credit(pg_temp.rid('cp'), 4000, 'customer_pays_later', 'balance next week', public.accounts_today() + 7) $$,
  'credit requested on cp with ₹4,000 still outstanding');
SELECT is(pg_temp.st('cp')->>'status', 'credit_requested', 'cp → credit_requested');
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('cp'), '[{"mode":"upi","amount":1000,"reference":"UTR-CP-PART"}]') $$,
  'second part-pay while credit request is still requested');
SELECT is(pg_temp.st('cp')->>'status', 'credit_requested', 'partial pay → still credit_requested');
SELECT is((SELECT status::text FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('cp')),
  'requested', 'credit row stays requested after partial payment');
SELECT is((SELECT decided_at IS NULL FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('cp')),
  true, 'partial payment does not set decided_at on pending credit');

-- Full settlement on an existing part-paid + pending-credit case (production JC pattern)
SELECT lives_ok($$ SELECT public.accounts_request_credit(pg_temp.rid('b2'), 500.01, 'customer_pays_later', 'will pay balance soon', public.accounts_today() + 5) $$,
  'credit requested on part-paid b2 while manager has not decided');
SELECT is(pg_temp.st('b2')->>'status', 'credit_requested', 'b2 → credit_requested');
-- b2 already has ₹29,499.99 received; remaining gap is within the ₹500 round-off cap so any further
-- capture auto-books round-off. Full-balance capture below is the production case for DBL-0245.
SELECT lives_ok($$ SELECT public.accounts_capture_payment(pg_temp.rid('b2'), '[{"mode":"cash","amount":500.01}]') $$,
  'collect remaining balance while credit request is still requested');
SELECT is((SELECT status::text FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('b2')), 'closed',
  'pending credit auto-closed on full payment');
SELECT is((SELECT decided_at IS NOT NULL AND decided_by IS NULL FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('b2')),
  true, 'auto-close sets decided_at without a manager decided_by');
SELECT is((SELECT closed_reason FROM public.accounts_credit_requests WHERE reception_entry_id = pg_temp.rid('b2')),
  'paid in full before a decision', 'closed_reason documents pre-approval settlement');
SELECT is(pg_temp.st('b2')->>'status', 'settled', 'b2 settled');
SELECT is(pg_temp.st('b2')->>'can_gatepass', 'true', 'settled → gatepass allowed');

-- ── Backfill and cache ───────────────────────────────────────────────────────
SELECT pg_temp.act_reset();
SELECT is((SELECT count(*) FROM public.accounts_credit_requests WHERE is_legacy AND status = 'approved'),
          (SELECT count(*) FROM public.accounts_mechanical_invoices i
            WHERE i.keep_on_credit AND EXISTS (SELECT 1 FROM public.accounts_credit_requests r WHERE r.reception_entry_id = i.reception_entry_id AND r.is_legacy AND r.status = 'approved')),
  'every migrated approved credit still has keep_on_credit set');
SELECT is((SELECT count(*) FROM public.accounts_mechanical_payment_lines WHERE payment_mode IN ('bank', 'other')), 0::bigint,
  'no bank / other modes left (backfilled to neft / legacy)');
SELECT is((SELECT count(*) FROM public.accounts_mechanical_payment_lines WHERE lower(btrim(COALESCE(reference, ''))) = 'discount' AND payment_mode <> 'round_off'), 0::bigint,
  'DISCOUNT lines are round_off lines');
SELECT is((SELECT count(*) FROM public.accounts_mechanical_invoices i, LATERAL public.accounts_row_status_internal(i.reception_entry_id) s
            WHERE i.desk_status IS DISTINCT FROM s.status), 0::bigint,
  'cached desk_status equals accounts_row_status for every invoice row');
SELECT is((SELECT count(*) FROM public.accounts_mechanical_invoices i
            WHERE COALESCE(i.amount_received, 0) <> COALESCE((SELECT sum(amount) FROM public.accounts_mechanical_payment_lines l
                                                               WHERE l.reception_entry_id = i.reception_entry_id AND l.voided_at IS NULL AND l.payment_mode <> 'round_off'), 0)),
  0::bigint, 'amount_received = sum of live non-round-off lines for every row');

SELECT * FROM finish();
ROLLBACK;
