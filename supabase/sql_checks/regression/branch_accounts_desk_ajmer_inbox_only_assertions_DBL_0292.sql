-- DBL-0292 regression: the DBL-0278 checks under the rule "UPI and card only from the Payment Inbox". LOCAL / synthetic database only; everything is rolled back.
-- Run after DBL-0278, DBL-0290 and DBL-0292: psql -v ON_ERROR_STOP=1 -f <this file>. It replaces the DBL-0278 checks from here on.
\set ON_ERROR_STOP 1
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO public.modules (id, name, label, sort_order, is_active) VALUES (9001, 'cash_book', 'Cash Book', 1, true), (9002, 'accounts', 'Accounts', 1, true) ON CONFLICT DO NOTHING;
INSERT INTO auth.users (id, email) VALUES ('00000000-0000-4000-a000-0000000000a1', 'admin@t.test'), ('00000000-0000-4000-a000-0000000000a2', 'ajmer@t.test'),
  ('00000000-0000-4000-a000-0000000000a3', 'ajmerview@t.test'), ('00000000-0000-4000-a000-0000000000a4', 'sitapura@t.test');
INSERT INTO public.users (id, email, full_name, role, is_active) VALUES
 ('00000000-0000-4000-a000-0000000000a1', 'admin@t.test', 'Admin T', 'admin', true), ('00000000-0000-4000-a000-0000000000a2', 'ajmer@t.test', 'Ajmer T', 'staff', true),
 ('00000000-0000-4000-a000-0000000000a3', 'ajmerview@t.test', 'View T', 'staff', true), ('00000000-0000-4000-a000-0000000000a4', 'sitapura@t.test', 'Sita T', 'staff', true);
INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify)
SELECT '00000000-0000-4000-a000-0000000000a2'::uuid, id, true, true FROM public.modules WHERE name = 'accounts_ajmer_road'
UNION ALL SELECT '00000000-0000-4000-a000-0000000000a3', id, true, false FROM public.modules WHERE name = 'accounts_ajmer_road'
UNION ALL SELECT '00000000-0000-4000-a000-0000000000a4', id, true, true FROM public.modules WHERE name = 'accounts';
INSERT INTO public.accounts_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
UPDATE public.accounts_settings SET round_off_pct = 2, round_off_cap = 500;
UPDATE public.branch_desks SET start_date = public.accounts_today() - 20;
INSERT INTO public.psf_revenue_dms (branch, location, portal, invoice_number, invoice_date, first_name, invoice_status, total_invoice_amount, job_card_number, vehicle_registration_number, contact_cell_phone)
SELECT x.b, x.b, 'PV', x.i, public.accounts_today() - 1, 'CUST ' || x.i, x.s, x.a, 'JC-' || x.i, x.r, '9800000001'
  FROM (VALUES ('Ajmer Road', 'A1', 'New', 5000.0, 'RJ14AA0001'), ('Ajmer Road', 'A2', 'New', 2000, 'RJ14AA0002'), ('Ajmer Road', 'A3', 'New', 0, 'RJ14AA0003'), ('Ajmer Road', 'A4', 'Cancelled', 900, 'RJ14AA0004'),
               ('Ajmer Road', 'A5', 'New', 1000, 'RJ14AA0005'), ('Ajmer Road', 'A6', 'New', 3000, 'RJ14AA0006'), ('Ajmer Road', 'A7', 'New', 700, 'RJ14AA0007'), ('Sitapura', 'S1', 'New', 8000, 'RJ14SS0001')) x(b, i, s, a, r);
INSERT INTO public.payment_inbox_payments (id, source, method, inbox_status, reference_no, source_ref, amount, received_at, payer_name, auth_code, inbox_updated_at)
SELECT ('00000000-0000-4000-b000-00000000000' || x.n)::uuid, CASE x.m WHEN 'CARD' THEN 'CARD_POS' ELSE 'PHONEPE_QR' END, x.m, x.st, x.ref, NULL, x.a, now() - interval '1 day', 'PAYER ' || x.n, x.auth, now()
  FROM (VALUES (1, 'UPI', 'UNLINKED', 'T2612310000000000000001', 5000.0, NULL), (2, 'UPI', 'UNLINKED', 'T2612310000000000000002', 3000, NULL), (3, 'CARD', 'UNLINKED', '612345678901', 1000, 'AB12CD'),
               (4, 'UPI', 'LINKED', 'T2612310000000000000004', 700, NULL), (5, 'UPI', 'UNLINKED', 'T2612310000000000000005', 700, NULL)) x(n, m, st, ref, a, auth);
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.act(p text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-a000-0000000000' || p, 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-0000000000' || p, true) $$;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok - %', m; END $$;
CREATE FUNCTION pg_temp.fails(q text, pat text, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN BEGIN EXECUTE q; EXCEPTION WHEN others THEN IF SQLERRM ~* pat THEN RAISE NOTICE 'ok - %', m; RETURN; END IF; RAISE EXCEPTION 'FAILED: % (got: %)', m, SQLERRM; END; RAISE EXCEPTION 'FAILED: % (no error)', m; END $$;
CREATE FUNCTION pg_temp.bill(k text) RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$ SELECT id FROM public.branch_desk_bills WHERE invoice_key = k $$;
CREATE FUNCTION pg_temp.st(k text) RETURNS jsonb LANGUAGE sql AS $$ SELECT j FROM jsonb_array_elements(public.branch_desk_bills('Ajmer Road', p_limit => 500, p_force => true) -> 'rows') j WHERE j ->> 'invoice_number' = k $$;
CREATE FUNCTION pg_temp.cap(k text, l jsonb, why text DEFAULT NULL) RETURNS bigint LANGUAGE sql AS $$ SELECT (public.branch_desk_capture('Ajmer Road', gen_random_uuid(), l, pg_temp.bill(k), NULL, why) #>> '{receipt_ids,0}')::bigint $$;
CREATE FUNCTION pg_temp.vf(p bigint) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT verify FROM public._branch_desk_receipt_rows('Ajmer Road') WHERE id = p $$;
CREATE FUNCTION pg_temp.cash() RETURNS numeric LANGUAGE sql SECURITY DEFINER AS $$ SELECT COALESCE(sum(cash_in - cash_out), 0) FROM public.cash_book_entries WHERE branch = 'Ajmer Road' $$;

-- access
SELECT pg_temp.act('a4');
SELECT pg_temp.fails($$SELECT public.branch_desk_bills('Ajmer Road')$$, 'permission denied', 'Sitapura accounts user cannot open the Ajmer desk');
SELECT pg_temp.act('a3');
SELECT pg_temp.ok((public.branch_desk_bills('Ajmer Road', p_force => true) ->> 'total')::int = 7, 'view user sees the 7 Ajmer bills, not Sitapura');
SELECT pg_temp.ok(NOT public.accounts_can_access(), 'Ajmer user has no Sitapura Accounts access');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A1', '[{"mode":"cash","amount":1}]')$$, 'permission denied', 'view user cannot capture');
SELECT pg_temp.ok(NOT has_table_privilege('authenticated', 'public.branch_desk_receipts', 'select'), 'tables are closed to the API');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public._branch_desk_receipt_rows(text)', 'execute') AND NOT has_function_privilege('anon', 'public.branch_desk_bills(text,text,date,date,text,integer,integer,boolean)', 'execute'), 'internal functions and anon are closed');

SELECT pg_temp.act('a2');
SELECT pg_temp.ok(pg_temp.st('A3') ->> 'status' = 'no_charge' AND pg_temp.st('A4') ->> 'status' = 'cancelled', '₹0 = no charge, cancelled stays cancelled');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A4', '[{"mode":"cash","amount":900}]')$$, 'cancelled', 'no money on a cancelled bill');

-- cash before the cash book is open, then the admin opens it
SELECT pg_temp.cap('A2', '[{"mode":"cash","amount":500}]') AS cash1 \gset
SELECT pg_temp.ok(pg_temp.cash() = 0, 'no cash book branch: nothing posted yet');
SELECT pg_temp.act('a1');
SELECT pg_temp.fails($$INSERT INTO public.cash_book_branches (branch, opening_balance, opening_date, auto_post_from, receipt_source) VALUES ('Ajmer Road', 0, current_date - 9, current_date - 9, 'dms_capture')$$, 'own Accounts desk', 'Ajmer cash book cannot use the second DMS capture');
INSERT INTO public.cash_book_branches (branch, opening_balance, opening_date, auto_post_from) VALUES ('Ajmer Road', 100, public.accounts_today() - 9, public.accounts_today() - 9);
SELECT pg_temp.act('a2');
SELECT pg_temp.ok(pg_temp.st('A2') ->> 'status' = 'part_paid' AND pg_temp.cash() = 500, 'earlier cash posts by itself once the branch opens');
SELECT pg_temp.cap('A2', '[{"mode":"cash","amount":1000}]') AS cash2 \gset
SELECT pg_temp.ok(pg_temp.cash() = 1500, 'cash capture posts to the Ajmer cash book');
SELECT public.branch_desk_void('Ajmer Road', :cash2, 'typed twice');
SELECT pg_temp.ok(pg_temp.cash() = 500, 'void reverses the cash book entry');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_void('Ajmer Road', %s, 'again')$$, :cash2), 'already voided', 'a receipt is voided once');
SELECT pg_temp.cap('A2', '[{"mode":"cash","amount":1470}]');
SELECT pg_temp.ok(pg_temp.st('A2') ->> 'status' = 'round_off', 'short by 30 of 2000 = round-off');

-- typed UPI ID that is in the inbox with the same amount
SELECT pg_temp.cap('A1', '[{"mode":"upi","amount":5000,"reference":"t26123100 00000000000001"}]') AS u1 \gset
SELECT pg_temp.ok(pg_temp.vf(:u1) = 'verified' AND pg_temp.st('A1') ->> 'status' = 'settled' AND pg_temp.st('A1') ->> 'verify' = 'verified', 'ID and amount agree: verified at once');
SELECT pg_temp.ok((SELECT state = 'matched' AND used_kind = 'branch_desk' FROM public._payment_inbox_payment_rows() WHERE id = '00000000-0000-4000-b000-000000000001'), 'Sitapura Payment Inbox shows it as used');
SELECT pg_temp.ok(public._payment_inbox_target_json('branch_desk', :u1) ->> 'invoice_number' = 'A1', 'and shows the Ajmer bill');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A6', '[{"mode":"upi","amount":3000,"reference":"T2612310000000000000001"}]')$$, 'already used', 'same ID cannot be typed on a second bill');

-- wrong amount, void, then split one payment over two bills
SELECT pg_temp.fails($$SELECT pg_temp.cap('A6', '[{"mode":"upi","amount":2500,"reference":"T2612310000000000000002"}]')$$, 'payment of ₹3000', 'right ID, wrong amount: not saved');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A6', '[{"mode":"upi","amount":3000}]')$$, 'pick the payment', 'UPI without an ID is not saved');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A6', '[{"mode":"card","amount":3000,"reference":"ZZ99ZZ"}]')$$, 'not in the Payment Inbox', 'unknown card code is not saved');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A6', '[{"mode":"cash","amount":10},{"mode":"upi","amount":20,"reference":"T999999999999"}]')$$, 'not in the Payment Inbox', 'one missing payment stops the whole entry');
SELECT pg_temp.ok(pg_temp.st('A6') ->> 'received' = '0', 'and nothing of it is saved');
SELECT pg_temp.cap('A6', '[{"mode":"upi","amount":2300,"payment_id":"00000000-0000-4000-b000-000000000002"}]') AS u3 \gset
SELECT pg_temp.ok(pg_temp.vf(:u3) = 'verified', 'picked payment is verified');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A7', '[{"mode":"upi","amount":800,"payment_id":"00000000-0000-4000-b000-000000000002"}]', 'x')$$, 'is left', 'a split cannot pass the payment');
SELECT pg_temp.cap('A7', '[{"mode":"upi","amount":700,"payment_id":"00000000-0000-4000-b000-000000000002"}]') AS u4 \gset
SELECT pg_temp.ok(pg_temp.vf(:u4) = 'verified' AND pg_temp.vf(:u3) = 'verified', 'the rest goes on the second bill');
SELECT pg_temp.ok(jsonb_array_length(public.branch_desk_inbox_options('Ajmer Road', 'upi', 700)) = 1, 'options: same amount, still free, not the sales one');
SELECT pg_temp.ok(jsonb_array_length(public.branch_desk_inbox_options('Ajmer Road', 'upi', NULL)) = 0, 'options: no browsing without an amount or search');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A5', '[{"mode":"upi","amount":700,"payment_id":"00000000-0000-4000-b000-000000000004"}]')$$, 'already used', 'a payment linked in Sales cannot be picked');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A1', '[{"mode":"cash","amount":50}]')$$, 'more than the bill', 'over the bill needs a reason');

-- card by approval code; payment that arrives after the entry; hand match
SELECT pg_temp.cap('A5', '[{"mode":"card","amount":1000,"reference":"ab12cd"}]') AS c1 \gset
SELECT pg_temp.ok(pg_temp.vf(:c1) = 'verified', 'card approval code + amount + day: verified');
SELECT public.branch_desk_void('Ajmer Road', :u4, 'redo');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A7', '[{"mode":"upi","amount":700,"reference":"412345678901"}]')$$, 'not in the Payment Inbox', '12-digit UTR is not saved');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A7', '[{"mode":"upi","amount":700,"reference":"T2612310000000000000009"}]')$$, 'not in the Payment Inbox', 'payment that has not arrived is not saved');
INSERT INTO public.payment_inbox_payments (id, source, method, inbox_status, reference_no, amount, received_at, inbox_updated_at) VALUES ('00000000-0000-4000-b000-000000000009', 'PHONEPE_QR', 'UPI', 'UNLINKED', 'T2612310000000000000009', 700, now() - interval '1 day', now());
SELECT pg_temp.cap('A7', '[{"mode":"upi","amount":700,"reference":"T2612310000000000000009"}]') AS u6 \gset
SELECT pg_temp.ok(pg_temp.vf(:u6) = 'verified' AND (SELECT received_date = public.accounts_today() - 1 FROM public.branch_desk_receipts WHERE id = :u6), 'saved and verified once it is there, with the inbox date');
SELECT pg_temp.ok(jsonb_array_length(public.branch_desk_inbox_options('Ajmer Road', 'upi', 700, public.accounts_today() - 60)) = 2, 'options: payments long after an old bill date are listed (one free, one with 700 left)');
SELECT pg_temp.ok(jsonb_array_length(public.branch_desk_inbox_options('Ajmer Road', 'upi', 700, public.accounts_today() + 30)) = 0, 'options: not one long before it');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_unverify('Ajmer Road', %s, 'wrong person')$$, :u6), 'Void the receipt', 'a receipt cannot be turned back into an unverified one');

-- NEFT, repeat click, edits
SELECT pg_temp.cap('A6', '[{"mode":"neft","amount":700,"reference":"UTR1"}]') AS n1 \gset
SELECT pg_temp.ok(pg_temp.vf(:n1) = 'bank_pending', 'NEFT waits for the bank statement');
SELECT public.branch_desk_verify_bank('Ajmer Road', :n1, 'SBI statement 24 Dec');
SELECT pg_temp.ok(pg_temp.vf(:n1) = 'verified', 'NEFT verified by hand');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_verify_bank('Ajmer Road', %s, 'x')$$, :u6), 'only an open NEFT', 'UPI cannot be verified by hand');
SELECT pg_temp.fails(format($$UPDATE public.branch_desk_receipts SET amount = 1 WHERE id = %s$$, :n1), 'cannot be edited', 'amounts cannot be edited');
SELECT pg_temp.fails(format($$DELETE FROM public.branch_desk_receipts WHERE id = %s$$, :n1), 'never deleted', 'receipts cannot be deleted');

-- money before the bill
SELECT public.branch_desk_capture('Ajmer Road', '00000000-0000-4000-c000-000000000001', '[{"mode":"cash","amount":1200}]', NULL, '{"reg_number":"rj14 bb 0009","customer_name":"Early"}') #>> '{receipt_ids,0}' AS e1 \gset
SELECT pg_temp.ok((public.branch_desk_capture('Ajmer Road', '00000000-0000-4000-c000-000000000001', '[{"mode":"cash","amount":1200}]', NULL, '{"reg_number":"RJ14BB0009"}') ->> 'repeat')::boolean, 'double click saves once');
SELECT pg_temp.ok(pg_temp.cash() = 500 + 1470 + 1200, 'cash before the bill is in the cash book the same day');
SELECT pg_temp.ok((public.branch_desk_bills('Ajmer Road') ->> 'awaiting_bill')::int = 1, 'listed as waiting for its bill');
INSERT INTO public.psf_revenue_dms (branch, location, portal, invoice_number, invoice_date, first_name, invoice_status, total_invoice_amount, job_card_number, vehicle_registration_number)
VALUES ('Ajmer Road', 'Ajmer Road', 'PV', 'A9', public.accounts_today(), 'EARLY', 'New', 1200, 'JC-A9', 'RJ14BB0009');
SELECT pg_temp.ok(pg_temp.st('A9') ->> 'status' = 'settled' AND pg_temp.cash() = 3170, 'the bill arrives and joins the receipt; cash is not posted twice');

-- DMS changes after capture
UPDATE public.psf_revenue_dms SET total_invoice_amount = 1500 WHERE invoice_number = 'A9';
SELECT pg_temp.ok(pg_temp.st('A9') ->> 'flag' = 'amount_changed' AND (pg_temp.st('A9') ->> 'due')::numeric = 300, 'changed bill amount is flagged and 300 is due');
SELECT public.branch_desk_accept_bill_amount('Ajmer Road', pg_temp.bill('A9'));
SELECT pg_temp.ok(pg_temp.st('A9') ->> 'flag' IS NULL, 'flag clears after it is accepted');
UPDATE public.psf_revenue_dms SET invoice_status = 'Cancelled' WHERE invoice_number = 'A9';
SELECT pg_temp.ok(pg_temp.st('A9') ->> 'flag' = 'cancelled_paid', 'paid bill cancelled in DMS is flagged');
UPDATE public.psf_revenue_dms SET invoice_number = 'A9X', invoice_status = 'New' WHERE invoice_number = 'A9';
SELECT pg_temp.ok(pg_temp.st('A9') ->> 'flag' = 'missing_paid' AND pg_temp.st('A9X') ->> 'status' = 'awaiting', 're-invoiced: old bill flagged, new one waits');
SELECT public.branch_desk_attach('Ajmer Road', :e1, pg_temp.bill('A9X'));
SELECT pg_temp.ok((pg_temp.st('A9X') ->> 'received')::numeric = 1200 AND pg_temp.st('A9') IS NULL, 'receipt moved to the new bill');
SELECT pg_temp.fails($$SELECT public.branch_desk_save_settings('Ajmer Road', current_date, '{}')$$, 'admin only', 'settings are admin only');
SELECT pg_temp.act('a1');
SELECT pg_temp.fails($$SELECT public.branch_desk_save_settings('Ajmer Road', current_date + 5, '{}')$$, 'already captured', 'start date cannot jump over captured bills');
SELECT pg_temp.ok((SELECT count(DISTINCT voucher_no) = count(*) AND min(voucher_no) ~ '^JAJM/[0-9]{2}-[0-9]{2}/0001$' FROM public.branch_desk_receipts), 'voucher numbers are unique per series');
ROLLBACK;
