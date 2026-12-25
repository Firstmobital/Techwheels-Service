-- DBL-0290 regression assertions. LOCAL / synthetic database only; everything is rolled back.
-- Run after DBL-0278 and DBL-0290: psql -v ON_ERROR_STOP=1 -f <this file>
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
INSERT INTO auth.users (id, email) VALUES ('00000000-0000-4000-a000-0000000000a5', 'approver@t.test'), ('00000000-0000-4000-a000-0000000000a6', 'senior@t.test');
INSERT INTO public.users (id, email, full_name, role, is_active) VALUES ('00000000-0000-4000-a000-0000000000a5', 'approver@t.test', 'Appr T', 'staff', true), ('00000000-0000-4000-a000-0000000000a6', 'senior@t.test', 'Senior T', 'staff', true);
INSERT INTO public.modules (id, name, label, sort_order, is_active) VALUES (9003, 'accounts_credit_senior', 'Senior', 1, true), (9004, 'accounts_credit_approve', 'Approve', 1, true) ON CONFLICT DO NOTHING;
INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify)
SELECT '00000000-0000-4000-a000-0000000000a5'::uuid, id, true, false FROM public.modules WHERE name = 'accounts_ajmer_road_credit'
UNION ALL SELECT '00000000-0000-4000-a000-0000000000a6', id, true, false FROM public.modules WHERE name IN ('accounts_ajmer_road_credit', 'accounts_credit_senior')
UNION ALL SELECT '00000000-0000-4000-a000-0000000000a4', id, true, true FROM public.modules WHERE name = 'accounts_credit_approve'
UNION ALL SELECT '00000000-0000-4000-a000-0000000000a2', id, true, true FROM public.modules WHERE name = 'accounts_ajmer_road_credit';
INSERT INTO public.accounts_credit_limits (customer_type, limit_amount, max_days) VALUES ('corporate', 6000, 30), ('individual', NULL, NULL), ('insurance', NULL, NULL)
  ON CONFLICT (customer_type) DO UPDATE SET limit_amount = excluded.limit_amount, max_days = excluded.max_days;
UPDATE public.psf_revenue_dms SET contact_cell_phone = '9800000002' WHERE invoice_number IN ('A5', 'A6', 'A7');
UPDATE public.psf_revenue_dms SET invoice_date = public.accounts_today() - 12 WHERE invoice_number = 'A7';
INSERT INTO public.accounts_customers (phone, display_name, customer_type) VALUES ('9800000002', 'Corp', 'corporate');
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.act(p text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-a000-0000000000' || p, 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-0000000000' || p, true) $$;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok - %', m; END $$;
CREATE FUNCTION pg_temp.fails(q text, pat text, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN BEGIN EXECUTE q; EXCEPTION WHEN others THEN IF SQLERRM ~* pat THEN RAISE NOTICE 'ok - %', m; RETURN; END IF; RAISE EXCEPTION 'FAILED: % (got: %)', m, SQLERRM; END; RAISE EXCEPTION 'FAILED: % (no error)', m; END $$;
CREATE FUNCTION pg_temp.bill(k text) RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$ SELECT id FROM public.branch_desk_bills WHERE invoice_key = k $$;
CREATE FUNCTION pg_temp.st(k text) RETURNS jsonb LANGUAGE sql AS $$ SELECT j FROM jsonb_array_elements(public.branch_desk_bills('Ajmer Road', p_limit => 500, p_force => true) -> 'rows') j WHERE j ->> 'invoice_number' = k $$;
CREATE FUNCTION pg_temp.cap(k text, l jsonb, why text DEFAULT NULL) RETURNS bigint LANGUAGE sql AS $$ SELECT (public.branch_desk_capture('Ajmer Road', gen_random_uuid(), l, pg_temp.bill(k), NULL, why) #>> '{receipt_ids,0}')::bigint $$;
CREATE FUNCTION pg_temp.vf(p bigint) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT verify FROM public._branch_desk_receipt_rows('Ajmer Road') WHERE id = p $$;
CREATE FUNCTION pg_temp.cash() RETURNS numeric LANGUAGE sql SECURITY DEFINER AS $$ SELECT COALESCE(sum(cash_in - cash_out), 0) FROM public.cash_book_entries WHERE branch = 'Ajmer Road' $$;


CREATE FUNCTION pg_temp.credit(k text, a numeric, d integer DEFAULT 7) RETURNS bigint LANGUAGE sql AS $$ SELECT (public.branch_desk_request_credit('Ajmer Road', pg_temp.bill(k), a, 'customer_pays_later', 'will pay', public.accounts_today() + d) ->> 'id')::bigint $$;
CREATE FUNCTION pg_temp.out(b text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.branch_desk_outstanding('Ajmer Road', b) $$;

-- access
SELECT pg_temp.act('a4');
SELECT pg_temp.fails($$SELECT pg_temp.out(NULL)$$, 'permission denied', 'Sitapura credit approver has nothing here');
SELECT pg_temp.act('a5');
SELECT pg_temp.ok((public.branch_desk_bills('Ajmer Road', p_force => true) ->> 'can_approve_credit')::boolean, 'credit approver can open the desk');
SELECT pg_temp.ok(NOT (public.branch_desk_bills('Ajmer Road') ->> 'can_modify')::boolean, 'but not capture');
SELECT pg_temp.fails($$SELECT pg_temp.cap('A1', '[{"mode":"cash","amount":1}]')$$, 'permission denied', 'capture is refused for a credit approver');
SELECT pg_temp.fails($$SELECT pg_temp.credit('A1', 100)$$, 'permission denied', 'so is a credit request');
SELECT pg_temp.ok(NOT has_table_privilege('authenticated', 'public.branch_desk_credits', 'select') AND NOT has_function_privilege('authenticated', 'public._branch_desk_due(bigint)', 'execute') AND NOT has_function_privilege('anon', 'public.branch_desk_refunds(text,text,text,integer,integer)', 'execute'), 'tables, helpers and anon are closed');

-- request rules
SELECT pg_temp.act('a2');
SELECT pg_temp.fails($$SELECT pg_temp.credit('A1', 5001)$$, 'at most the balance', 'credit cannot pass the balance');
SELECT pg_temp.fails($$SELECT pg_temp.credit('A1', 100, -1)$$, 'today or later', 'nor a past date');
SELECT pg_temp.fails($$SELECT pg_temp.credit('A3', 1)$$, 'Nothing is owed', 'no credit on a zero bill');
SELECT pg_temp.credit('A1', 5000) AS c1 \gset
SELECT pg_temp.fails($$SELECT pg_temp.credit('A1', 10)$$, 'already has an open', 'one open request per bill');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_decide_credit('Ajmer Road', %s, true)$$, :c1), 'request you raised', 'nobody approves their own request, even with the permission');
SELECT pg_temp.act('a3');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_decide_credit('Ajmer Road', %s, true)$$, :c1), 'Credit Approve', 'view user cannot decide');
SELECT pg_temp.act('a5');
SELECT pg_temp.ok(public.branch_desk_credit_requests('Ajmer Road') #>> '{rows,0,cannot_decide}' = 'Needs a senior manager', 'individual without a limit: the list says senior');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_decide_credit('Ajmer Road', %s, true)$$, :c1), 'senior manager', 'and the server refuses');
SELECT pg_temp.act('a6');
SELECT public.branch_desk_decide_credit('Ajmer Road', :c1, true, 'ok');
SELECT pg_temp.ok(pg_temp.st('A1') #>> '{credit,status}' = 'approved' AND (pg_temp.st('A1') ->> 'due')::numeric = 5000, 'senior approves; the money is still owed');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_decide_credit('Ajmer Road', %s, false, 'x')$$, :c1), 'already approved', 'decided once');

-- corporate limit counts the customer's other bills
SELECT pg_temp.act('a2');
SELECT pg_temp.credit('A6', 3000) AS c2 \gset
SELECT pg_temp.credit('A5', 1000, 45) AS c3 \gset
SELECT pg_temp.ok(public.branch_desk_credit_check('Ajmer Road', pg_temp.bill('A7'), 700, public.accounts_today()) ->> 'already_on_credit' = '4000.00', 'open credit on other bills is counted');
SELECT pg_temp.ok((public.branch_desk_credit_check('Ajmer Road', pg_temp.bill('A7'), 2500, public.accounts_today()) -> 'senior_reasons') = '["over_limit"]', 'over the limit needs a senior');
SELECT pg_temp.act('a5');
SELECT public.branch_desk_decide_credit('Ajmer Road', :c2, true);
SELECT pg_temp.ok(pg_temp.st('A6') #>> '{credit,status}' = 'approved', 'within the limit a plain approver is enough');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_decide_credit('Ajmer Road', %s, true)$$, :c3), 'senior', '45 days is beyond the 30 allowed');
SELECT pg_temp.fails(format($$SELECT public.branch_desk_decide_credit('Ajmer Road', %s, false)$$, :c3), 'Write why', 'reject needs a note');
SELECT public.branch_desk_decide_credit('Ajmer Road', :c3, false, 'collect it');
SELECT pg_temp.ok(pg_temp.st('A5') #>> '{credit,decision_note}' = 'collect it', 'the reason shows on the bill');

-- outstanding: every unpaid bill, aged from the bill date
SELECT pg_temp.ok((pg_temp.out(NULL) ->> 'total')::int = 5 AND (pg_temp.out(NULL) ->> 'amount')::numeric = 11700, 'all five unpaid bills are listed');
SELECT pg_temp.ok((pg_temp.out('no_credit') ->> 'amount')::numeric = 3700, 'A2, A5 and A7 have no approved credit');
SELECT pg_temp.ok(pg_temp.out('8_30') #>> '{rows,0,invoice_number}' = 'A7' AND (pg_temp.out('8_30') #>> '{rows,0,age_days}')::int = 12, 'A7 is 12 days old');
SELECT pg_temp.ok(pg_temp.out('followup_due') #>> '{rows,0,invoice_number}' = 'A7' AND (pg_temp.out('followup_due') ->> 'total')::int = 1, 'and is due for a call');
SELECT pg_temp.act('a2');
SELECT public.branch_desk_log_followup('Ajmer Road', pg_temp.bill('A7'), 'pays Friday');
SELECT pg_temp.ok((pg_temp.out('followup_due') ->> 'total')::int = 0 AND pg_temp.out('8_30') #>> '{rows,0,last_followup_note}' = 'pays Friday', 'follow-up moves it out of today''s list');
SELECT pg_temp.ok((public.branch_desk_bills('Ajmer Road', 'on_credit') ->> 'total')::int = 2, 'on credit filter');

-- closing
SELECT pg_temp.cap('A6', '[{"mode":"cash","amount":1000}]');
SELECT pg_temp.ok(pg_temp.st('A6') #>> '{credit,status}' = 'approved', 'part payment keeps the credit open');
SELECT pg_temp.cap('A6', '[{"mode":"cash","amount":1990}]') AS last \gset
SELECT pg_temp.ok((public.branch_desk_credit_requests('Ajmer Road', 'closed') #>> '{rows,0,closed_reason}') = 'paid', 'settled (round-off) closes the credit by itself');
SELECT public.branch_desk_void('Ajmer Road', :last, 'bounced');
SELECT pg_temp.ok(pg_temp.st('A6') #>> '{credit,status}' IS NULL AND (pg_temp.st('A6') ->> 'due')::numeric = 2000, 'payment voided: owed again, new credit needed');
SELECT pg_temp.act('a5');
SELECT public.branch_desk_revoke_credit('Ajmer Road', :c1, 'changed mind');
SELECT pg_temp.ok(pg_temp.st('A1') #>> '{credit,status}' = 'revoked', 'revoke');
SELECT pg_temp.act('a2');
SELECT pg_temp.credit('A7', 700) AS c4 \gset
UPDATE public.psf_revenue_dms SET invoice_status = 'Cancelled' WHERE invoice_number = 'A7';
SELECT pg_temp.st('A7') IS NOT NULL;
SELECT pg_temp.ok((public.branch_desk_credit_requests('Ajmer Road', 'closed') #>> '{rows,0,closed_reason}') = 'bill cancelled in DMS', 'a cancelled bill closes its request');

-- excess refunds
SELECT pg_temp.cap('A5', '[{"mode":"cash","amount":1400}]', 'extra');
SELECT pg_temp.ok((public.branch_desk_refunds('Ajmer Road') ->> 'total')::int = 0 AND (public.branch_desk_bills('Ajmer Road') #>> '{summary,attention}')::int = 0, '400 more is under the 500 line');
SELECT pg_temp.cap('A5', '[{"mode":"cash","amount":200}]', 'extra');
SELECT pg_temp.ok(public.branch_desk_refunds('Ajmer Road') #>> '{rows,0,excess}' = '600.00' AND (public.branch_desk_bills('Ajmer Road') #>> '{summary,attention}')::int = 1, '600 more is listed');
SELECT pg_temp.fails($$SELECT public.branch_desk_decide_refund('Ajmer Road', pg_temp.bill('A5'), true, 400)$$, 'now ₹600', 'an old screen cannot decide');
SELECT pg_temp.fails($$SELECT public.branch_desk_decide_refund('Ajmer Road', pg_temp.bill('A5'), false, 600)$$, 'Write why', 'deny needs a reason');
SELECT public.branch_desk_decide_refund('Ajmer Road', pg_temp.bill('A5'), true, 600);
SELECT pg_temp.ok(public.branch_desk_refunds('Ajmer Road', 'approved') ->> 'approved_amount' = '600.00' AND (public.branch_desk_bills('Ajmer Road') #>> '{summary,attention}')::int = 0, 'approved and off the attention list');
SELECT pg_temp.fails($$SELECT public.branch_desk_decide_refund('Ajmer Road', pg_temp.bill('A5'), true, 600)$$, 'no excess', 'decided once');
SELECT pg_temp.cap('A5', '[{"mode":"cash","amount":100}]', 'more');
SELECT pg_temp.ok(public.branch_desk_refunds('Ajmer Road') #>> '{rows,0,excess}' = '700.00', 'a bigger excess comes back');
SELECT public.branch_desk_decide_refund('Ajmer Road', pg_temp.bill('A5'), true, 700);
SELECT public.branch_desk_reopen_refund('Ajmer Road', (public.branch_desk_refunds('Ajmer Road', 'approved') #>> '{rows,0,decision_id}')::bigint, 'wrong');
SELECT pg_temp.ok((public.branch_desk_refunds('Ajmer Road') #>> '{counts,pending}')::int = 1, 'reopen');
SELECT pg_temp.cap('A2', '[{"mode":"cash","amount":2000}]');
UPDATE public.psf_revenue_dms SET invoice_status = 'Cancelled' WHERE invoice_number = 'A2';
SELECT pg_temp.ok(pg_temp.st('A2') ->> 'refund_pending' = 'true', 'money on a cancelled bill is a refund');
UPDATE public.psf_revenue_dms SET invoice_number = 'A2X', invoice_status = 'New' WHERE invoice_number = 'A2';
SELECT pg_temp.ok(pg_temp.st('A2') ->> 'refund_pending' = 'false' AND pg_temp.st('A2') ->> 'flag' = 'missing_paid', 'on a re-invoiced bill it is not');
SELECT pg_temp.ok(jsonb_array_length(public.branch_desk_bill_detail('Ajmer Road', pg_temp.bill('A1')) -> 'credits') = 1, 'bill shows its credit history');
ROLLBACK;
