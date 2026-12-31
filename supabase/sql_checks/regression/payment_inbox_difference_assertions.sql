-- DBL-0344 on made-up data. Local or test database only: psql -v ON_ERROR_STOP=1 -f this file. Everything is rolled back.
BEGIN;
\ir payment_inbox_seed.inc.sql
SELECT pg_temp.file(900001, 'RJ99ZZ0001', 'TCLM9000001', 'Test Insurer', 49300, 60000);
SELECT pg_temp.file(900002, 'RJ99ZZ0002', 'TCLM9000002', 'Test Insurer', 20000, 30000);
SELECT pg_temp.file(900003, 'RJ99ZZ0003', 'TCLM9000003', 'Other Assurance', 15000, 18000);
SELECT pg_temp.file(900004, 'RJ99ZZ0004', 'TCLM9000004', 'Test Insurer', NULL, 18000);
SELECT pg_temp.file(900005, 'RJ99ZZ0005', 'TCLM9000005', 'Test Insurer', 10000, 12000, 'cancelled');
SELECT pg_temp.file(900006, 'RJ99ZZ0006', 'TCLM9000006', 'Test Insurer', 10000, 12000);
SELECT pg_temp.file(900007, 'RJ99ZZ0007', 'TCLM9000007', 'Test Insurer', 40000, 45000);
SELECT pg_temp.file(900008, 'RJ99ZZ0008', 'TCLM9000008', 'Test Insurer', 5000, 6000);
SELECT pg_temp.pay(9200004, 'RJ99ZZ0008', 'TCLM9000008', 'Test Insurer', 5000, 0, 0, 'TESTUTR0000004');
SELECT pg_temp.pay(9200001, 'RJ99ZZ0001', 'TCLM9000001', 'Test Insurer', 49506.76, 0, 96.24, 'TESTUTR0000001');  -- 303 more than the DO
SELECT pg_temp.pay(9200002, 'RJ99ZZ0006', 'TCLM9000006', 'Test Insurer', 9950, 0, 0, 'TESTUTR0000002');           -- 50 less than the DO
SELECT pg_temp.pay(9200003, 'RJ99ZZ0007', 'TCLM9000007', 'Test Insurer', 52000, 0, 0, 'TESTUTR0000003');          -- 12,000 more
SELECT pg_temp.file(900009, 'RJ99ZZ0009', 'TCLM9000009', 'Test Insurer', 7000, 9000);
SELECT pg_temp.file(900010, 'RJ99ZZ0010', 'TCLM9000010', 'Test Insurer', 6000, 9000);
SELECT pg_temp.file(900011, 'RJ99ZZ0011', 'TCLM9000011', 'Test Insurer', 8000, 9000);
SELECT pg_temp.pay(9200005, 'RJ99ZZ0011', 'TCLM9000011', 'Test Insurer', 8250, 0, 0, 'TESTUTR0000005');
SELECT pg_temp.file(900012, 'RJ99ZZ0012', 'TCLM9000012', 'Test Insurer', 24217, 26000);  -- two payments, only one row of each was posted
SELECT pg_temp.pay(9200006, 'RJ99ZZ0012', 'TCLM9000012', 'Test Insurer', 20111, 0, 412, 'TESTUTR0000006');
SELECT pg_temp.pay(9200007, 'RJ99ZZ0012', 'TCLM9000012', 'Test Insurer', 3694, 3694, 0, 'TESTUTR0000007');
-- a payment that only an attached file has: its event_id is -9300001
INSERT INTO public.payment_inbox_attachment_mails (message_id, mailbox, subject, mail_at, status) VALUES ('00000000000000a1', 'test@example.invalid', 'Paid statement', now() - interval '2 days', 'done');
INSERT INTO public.payment_inbox_attachments (id, message_id, file_no, name, status) OVERRIDING SYSTEM VALUE VALUES (9300001, '00000000000000a1', 1, 'paid.xlsx', 'read');
INSERT INTO public.payment_inbox_attachment_payments (id, attachment_id, message_id, insurer, claim_no, claim_norm, vehicle, net_amount, tds_amount, utr, paid_on)
OVERRIDING SYSTEM VALUE VALUES (9300001, 9300001, '00000000000000a1', 'Test Insurer', 'TCLM9000009', public.normalize_insurance_claim_no('TCLM9000009'), 'RJ99ZZ0009', 7500, 0, 'TESTUTR0009301', current_date - 2);
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.st(p_event bigint) RETURNS record LANGUAGE sql AS $$ SELECT r FROM public._payment_inbox_disbursement_rows() r WHERE r.event_id = p_event $$;
CREATE FUNCTION pg_temp.paid(p_card integer) RETURNS numeric LANGUAGE sql AS $$
  SELECT coalesce(sum(amount), 0) FROM public.bodyshop_settlement_lines WHERE repair_card_id = p_card AND party = 'insurance' AND line_type IN ('do_component', 'waiver') AND NOT is_reversed $$;
CREATE FUNCTION pg_temp.split(p_event bigint, p_card integer, p_main numeric, p_tds numeric, p_parts text, p_hold numeric, p_reason text DEFAULT 'test reason', p_confirm boolean DEFAULT false, p_off text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$ SELECT public.payment_inbox_post_split(p_event, p_card, p_main, 0, p_tds, current_date - 2, 'TESTUTR' || lpad((p_event - 9200000)::text, 7, '0'), p_reason, NULL, p_parts::jsonb, p_hold, p_off, p_confirm) $$;

DO $t$
DECLARE v jsonb; r record; v_group uuid; v_id bigint; v_held bigint;
BEGIN
  PERFORM pg_temp.sign_in('a2');
  PERFORM pg_temp.ok('before: open on its own file', (SELECT state = 'not_posted' AND card_id = 900001 FROM public._payment_inbox_disbursement_rows() WHERE event_id = 9200001));

  -- refusals
  PERFORM pg_temp.refused('no reason', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900002,"amount":303}]', 0, NULL)$$, 'Write a reason');
  PERFORM pg_temp.refused('parts do not add up', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900002,"amount":200}]', 0)$$, 'The parts make');
  PERFORM pg_temp.refused('same file twice', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900002,"amount":200},{"card_id":900002,"amount":103}]', 0)$$, 'chosen twice');
  PERFORM pg_temp.refused('own file as another file', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900001,"amount":303}]', 0)$$, 'own file');
  PERFORM pg_temp.refused('a file without a DO', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900004,"amount":303}]', 0)$$, 'no DO amount');
  PERFORM pg_temp.refused('a cancelled file', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900005,"amount":303}]', 0)$$, 'not found');
  PERFORM pg_temp.refused('another insurer needs an admin', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900003,"amount":303}]', 0)$$, 'another insurer');
  PERFORM pg_temp.refused('above the limit needs an admin', $$SELECT pg_temp.split(9200003, 900007, 40000, 0, '[{"card_id":900002,"amount":12000}]', 0)$$, 'needs an admin');
  PERFORM pg_temp.refused('only holding', $$SELECT pg_temp.split(9200001, 900001, 0, 0, '[]', 49506.76)$$, 'at least a part');
  PERFORM pg_temp.refused('the own file stays guarded', $$SELECT pg_temp.split(9200001, 900001, 49506.75, 96.24, '[{"card_id":900002,"amount":0.01}]', 0)$$, 'owes only');
  PERFORM pg_temp.ok('nothing was posted by the refusals', pg_temp.paid(900001) = 0 AND pg_temp.paid(900002) = 0 AND NOT EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions WHERE event_id IN (9200001, 9200003)));

  -- the difference on another file
  v := pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900002,"amount":303}]', 0);
  SELECT * INTO r FROM public._payment_inbox_disbursement_rows() x WHERE x.event_id = 9200001;
  PERFORM pg_temp.ok('split: own file is exactly paid, the other file has 303', pg_temp.paid(900001) = 49300 AND pg_temp.paid(900002) = 303);
  PERFORM pg_temp.ok('split: the payment shows as posted on its own file', r.state = 'posted' AND r.card_id = 900001 AND r.posted_amount = 49506.76);
  PERFORM pg_temp.ok('split: DO and customer share are unchanged', (SELECT do_amount = 49300 AND customer_diff_amount = 10700 FROM public.bodyshop_settlements WHERE repair_card_id = 900001)
                     AND (SELECT do_amount = 20000 AND insurance_due_amount = 19697 FROM public.bodyshop_settlements WHERE repair_card_id = 900002));
  v := public.payment_inbox_file_detail(900002);
  PERFORM pg_temp.ok('the other file says where the money came from', v #>> '{insurance_lines,0,note}' LIKE 'Part of the payment for RJ99ZZ0001%test reason');
  v := public.payment_inbox_list_disbursements('all', 'TESTUTR0000001', 50, 0, true);
  PERFORM pg_temp.ok('the list names the other file', v #>> '{rows,0,parts,0,reg_number}' = 'RJ99ZZ0002' AND (v #>> '{rows,0,held_amount}')::numeric = 0 AND (v #>> '{split,admin_above}')::numeric = 5000 AND NOT (v #> '{rows,0}') ? 'pay_key');
  PERFORM pg_temp.refused('no second posting', $$SELECT pg_temp.split(9200001, 900001, 49203.76, 96.24, '[{"card_id":900002,"amount":303}]', 0, 'again', true)$$, 'already on the file');
  PERFORM public.payment_inbox_undo_disbursement(r.action_id, 'test undo');
  SELECT * INTO r FROM public._payment_inbox_disbursement_rows() x WHERE x.event_id = 9200001;
  PERFORM pg_temp.ok('undo takes back both files', pg_temp.paid(900001) = 0 AND pg_temp.paid(900002) = 0 AND r.state = 'not_posted' AND r.posted_amount = 0);

  -- on hold, then posted in two steps
  v := pg_temp.split(9200001, 900001, 49203.76, 96.24, '[]', 303);
  v_group := (v->>'split_group')::uuid;
  SELECT * INTO r FROM public._payment_inbox_disbursement_rows() x WHERE x.event_id = 9200001;
  PERFORM pg_temp.ok('hold: the payment stays visible as held', r.state = 'held' AND r.posted_amount = 49203.76 AND pg_temp.paid(900001) = 49300);
  PERFORM pg_temp.refused('held: cannot be closed as already on the file', 'SELECT public.payment_inbox_disbursement_on_file(9200001, ''x'')', 'on hold');
  PERFORM pg_temp.refused('held: cannot be posted again', $$SELECT public.payment_inbox_post_disbursement(9200001, 900001, 303, 0, 0, current_date, 'X', 'reason')$$, 'on hold');
  PERFORM pg_temp.ok('held: the 6 am posting leaves it alone', NOT EXISTS (SELECT 1 FROM public._payment_inbox_clear_matches() m WHERE m.event_id = 9200001));
  v := public.payment_inbox_list_disbursements('held', NULL, 50, 0, true);
  v_held := (v #>> '{rows,0,held_action_id}')::bigint;
  PERFORM pg_temp.ok('held: filter and amount', (v->>'total')::int = 1 AND (v #>> '{rows,0,held_amount}')::numeric = 303);
  PERFORM pg_temp.refused('held: more than is held', format('SELECT public.payment_inbox_post_held(%s, 900002, 304, ''x'')', v_held), 'up to');
  PERFORM public.payment_inbox_post_held(v_held, 900002, 200, 'found the car');
  v := public.payment_inbox_list_disbursements('held', NULL, 50, 0, true);
  PERFORM pg_temp.ok('held: the rest stays held', (v #>> '{rows,0,held_amount}')::numeric = 103 AND pg_temp.paid(900002) = 200);
  PERFORM pg_temp.refused('held: the same row cannot be used twice', format('SELECT public.payment_inbox_post_held(%s, 900002, 100, ''x'')', v_held), 'no longer on hold');
  v_held := (v #>> '{rows,0,held_action_id}')::bigint;
  PERFORM pg_temp.refused('held: on the own file above its DO needs a tick', format('SELECT public.payment_inbox_post_held(%s, 900001, 103, ''x'')', v_held), 'owes only');
  PERFORM public.payment_inbox_post_held(v_held, 900001, 103, 'TDS of this car', true);
  SELECT * INTO r FROM public._payment_inbox_disbursement_rows() x WHERE x.event_id = 9200001;
  PERFORM pg_temp.ok('held: all posted', r.state = 'posted' AND r.card_id = 900001 AND r.posted_amount = 49506.76 AND pg_temp.paid(900001) = 49403);
  v := public.payment_inbox_list_splits((now() AT TIME ZONE 'Asia/Kolkata')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  PERFORM pg_temp.ok('list for Busy: 3 rows of one split', jsonb_array_length(v) = 3 AND v #>> '{0,role}' = 'main' AND (SELECT sum((x->>'main')::numeric) FROM jsonb_array_elements(v) x) = 49506.76);
  PERFORM public.payment_inbox_undo_disbursement(r.action_id, 'test undo');
  PERFORM pg_temp.ok('undo after holding takes back everything', pg_temp.paid(900001) = 0 AND pg_temp.paid(900002) = 0
                     AND NOT EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions WHERE split_group = v_group AND undone_at IS NULL));

  -- posted without the difference before: the rest can still go somewhere
  PERFORM public.payment_inbox_post_disbursement(9200001, 900001, 49300, 0, 0, current_date - 2, 'TESTUTR0000001');
  v := public.payment_inbox_list_disbursements('all', 'TESTUTR0000001', 50, 0, true);
  PERFORM pg_temp.ok('rest: a payment that shows as posted names what is on no file', v #>> '{rows,0,state}' = 'posted' AND (v #>> '{rows,0,rest_amount}')::numeric = 206.76);
  PERFORM pg_temp.refused('rest: needs a reason', $$SELECT public.payment_inbox_post_disbursement(9200001, 900001, 206.76, 0, 96.24, current_date - 2, 'TESTUTR0000001')$$, 'already on the file');
  PERFORM pg_temp.split(9200001, 900001, 0, 0, '[{"card_id":900002,"amount":206.76}]', 0);
  PERFORM pg_temp.ok('rest: on another file', pg_temp.paid(900002) = 206.76 AND pg_temp.paid(900001) = 49300);
  PERFORM public.payment_inbox_undo_disbursement((SELECT max(id) FROM public.payment_inbox_disbursement_actions WHERE event_id = 9200001), 'x');
  PERFORM pg_temp.ok('rest: its undo leaves the first posting', pg_temp.paid(900002) = 0 AND pg_temp.paid(900001) = 49300);
  PERFORM public.payment_inbox_post_disbursement(9200001, 900001, 206.76, 0, 96.24, current_date - 2, 'TESTUTR0000001', 'the DO had the TDS taken off');
  PERFORM pg_temp.ok('rest: on this file with its TDS', pg_temp.paid(900001) = 49603 AND (SELECT do_amount = 49300 FROM public.bodyshop_settlements WHERE repair_card_id = 900001));

  -- the desk had typed the payment without its UTR and only the missing part came from the inbox: nothing is left
  PERFORM public.add_bodyshop_settlement_line(p_repair_card_id := 900008, p_txn_date := current_date, p_reference := NULL, p_remarks := 'typed on the desk', p_main_amount := 4900);
  PERFORM public.payment_inbox_post_disbursement(9200004, 900008, 100, 0, 0, current_date - 2, 'TESTUTR0000004');
  v := public.payment_inbox_list_disbursements('all', 'TESTUTR0000004', 50, 0, true);
  PERFORM pg_temp.ok('no rest when the desk typed it before', v #>> '{rows,0,state}' = 'posted' AND (v #>> '{rows,0,posted_amount}')::numeric = 100 AND (v #>> '{rows,0,rest_amount}')::numeric = 0);
  PERFORM pg_temp.refused('no rest: a reason does not post it twice', $$SELECT public.payment_inbox_post_disbursement(9200004, 900008, 4900, 0, 0, current_date - 2, 'TESTUTR0000004', 'x')$$, 'already on the file');
  PERFORM pg_temp.refused('no rest: a split does not post it twice', $$SELECT pg_temp.split(9200004, 900008, 0, 0, '[{"card_id":900002,"amount":4900}]', 0, 'x', true)$$, 'already on the file');

  -- the UTR is on the other file already
  PERFORM public.add_bodyshop_settlement_line(p_repair_card_id := 900002, p_txn_date := current_date, p_reference := 'TESTUTR0000002', p_remarks := 'typed on the desk', p_main_amount := 50);
  PERFORM pg_temp.refused('double posting on the other file is blocked even with a tick', $$SELECT pg_temp.split(9200002, 900006, 9900, 0, '[{"card_id":900002,"amount":50}]', 0, 'x', true)$$, 'UTR is already on');

  -- less than the DO: write off
  PERFORM pg_temp.split(9200002, 900006, 9950, 0, '[]', 0, NULL, false, 'insurer deducted 50');
  PERFORM pg_temp.ok('write-off closes the file', (SELECT insurance_due_amount = 0 AND do_payment_status = 'received' AND do_amount = 10000 FROM public.bodyshop_settlements WHERE repair_card_id = 900006));
  PERFORM public.payment_inbox_undo_disbursement((SELECT max(id) FROM public.payment_inbox_disbursement_actions WHERE event_id = 9200002), 'x');
  PERFORM pg_temp.ok('undo takes the write-off back too', pg_temp.paid(900006) = 0 AND (SELECT insurance_due_amount = 10000 FROM public.bodyshop_settlements WHERE repair_card_id = 900006));

  -- two payments of one file, each posted only in part
  PERFORM public.payment_inbox_post_disbursement(9200006, 900012, 9162, 0, 187, current_date - 2, 'TESTUTR0000006');
  PERFORM public.payment_inbox_post_disbursement(9200007, 900012, 0, 1683, 0, current_date - 2, 'TESTUTR0000007');
  FOR r IN SELECT x.event_id, x.state, public._payment_inbox_rest(x.event_id, x.pay_key, x.card_id, 'posted', x.action, x.net_amount, x.gst_amount, x.posted_amount) AS rest
             FROM public._payment_inbox_disbursement_rows() x WHERE x.event_id IN (9200006, 9200007) LOOP
    PERFORM pg_temp.ok('rest of payment ' || r.event_id || ' is not mixed with the other one', r.rest = CASE r.event_id WHEN 9200006 THEN 10949 ELSE 2011 END);
  END LOOP;

  -- a payment read from an attached file
  PERFORM pg_temp.ok('a payment from an attached file is open on its file', (SELECT state = 'not_posted' AND card_id = 900009 FROM public._payment_inbox_disbursement_rows() WHERE event_id = -9300001));
  PERFORM public.payment_inbox_post_split(-9300001, 900009, 7000, 0, 0, current_date - 2, 'TESTUTR0009301', 'test reason', NULL, '[{"card_id":900010,"amount":300}]', 200);
  PERFORM pg_temp.ok('it can be split too', pg_temp.paid(900009) = 7000 AND pg_temp.paid(900010) = 300
    AND (SELECT state = 'held' FROM public._payment_inbox_disbursement_rows() WHERE event_id = -9300001));
  SELECT max(id) INTO v_held FROM public.payment_inbox_disbursement_actions WHERE event_id = -9300001 AND action = 'held';
  PERFORM public.payment_inbox_post_held(v_held, 900002, 200, 'found the car');
  PERFORM pg_temp.ok('its held amount goes on a file of the same insurer without an admin', EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines WHERE repair_card_id = 900002 AND amount = 200 AND NOT is_reversed));
  PERFORM pg_temp.ok('the Busy list has it with its insurer', (SELECT count(*) = 3 AND bool_and(x.v ->> 'insurer' = 'Test Insurer')
    FROM jsonb_array_elements(public.payment_inbox_list_splits(current_date - 1, current_date + 1)) x(v) WHERE x.v ->> 'utr' = 'TESTUTR0009301'));

  -- the old recon posting, with its switch turned on again
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'production_automation_suspended';
  PERFORM pg_temp.split(9200005, 900011, 8000, 0, '[{"card_id":900010,"amount":250}]', 0);
  PERFORM public.sync_bodyshop_insurance_recon_for_card(900011, false, true);
  PERFORM public.sync_bodyshop_insurance_recon_for_card(900010, false, true);
  PERFORM pg_temp.ok('the old recon posting leaves both files of a split alone', pg_temp.paid(900011) = 8000 AND pg_temp.paid(900010) = 550
    AND NOT EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines WHERE repair_card_id IN (900011, 900010) AND actor_email = 'insurance-recon-auto@system'));
  UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'production_automation_suspended';
  PERFORM public.payment_inbox_undo_disbursement((SELECT max(id) FROM public.payment_inbox_disbursement_actions WHERE event_id = 9200005 AND undone_at IS NULL), 'x');

  -- the limit
  PERFORM pg_temp.refused('the limit is changed only by an admin', 'SELECT public.payment_inbox_set_split_limit(9)', 'Only an admin');
  PERFORM pg_temp.split(9200003, 900007, 40000, 0, '[{"card_id":900002,"amount":4000}]', 8000);
  SELECT max(id) INTO v_held FROM public.payment_inbox_disbursement_actions WHERE event_id = 9200003 AND action = 'held';
  PERFORM pg_temp.refused('the limit counts all parts of one payment', format('SELECT public.payment_inbox_post_held(%s, 900006, 4000, ''x'')', v_held), 'needs an admin');
  PERFORM pg_temp.sign_in('a1');
  PERFORM public.payment_inbox_post_held(v_held, 900003, 8000, 'admin decision');
  PERFORM pg_temp.ok('an admin can go above the limit and to another insurer', pg_temp.paid(900003) = 8000);
  PERFORM public.payment_inbox_set_split_limit(2000);
  PERFORM pg_temp.ok('an admin changes the limit', (SELECT admin_above = 2000 FROM public.payment_inbox_split_settings));

  PERFORM pg_temp.sign_in('a4');
  PERFORM pg_temp.refused('view right cannot split', $$SELECT pg_temp.split(9200002, 900006, 9900, 0, '[]', 50)$$, 'permission denied');
  PERFORM pg_temp.refused('the inner functions are not open to users', 'SET LOCAL ROLE authenticated; SELECT public._payment_inbox_undo_split(gen_random_uuid(), ''x'')', 'permission denied');
END $t$;
ROLLBACK;
