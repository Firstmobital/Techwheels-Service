-- DBL-0346 on made-up data. Local or test database only: psql -v ON_ERROR_STOP=1 -f this file. Everything is rolled back.
-- With -v old=1 on a database without DBL-0346 the same steps must book by themselves: it shows that the test can fail.
\if :{?old}
\else
\set old 0
\endif
BEGIN;
\ir payment_inbox_seed.inc.sql
INSERT INTO public.insurance_recon_settings (key, value) VALUES ('production_automation_suspended', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true';
SELECT set_config('test.old', :'old', true);
SELECT pg_temp.file(900001, 'RJ99ZZ0001', 'TCLM9000001', 'Test Insurer', 49300, 60000);  -- box opened, nothing posted yet
SELECT pg_temp.file(900002, 'RJ99ZZ0002', 'TCLM9000002', 'Test Insurer', 20000, 30000);  -- receipt saved
SELECT pg_temp.file(900003, 'RJ99ZZ0003', 'OLD9000003', 'Test Insurer', 15000, 18000);   -- claim no. filled by a claim report
SELECT pg_temp.file(900004, 'RJ99ZZ0004', 'TCLM9000004', 'Test Insurer', 10000, 12000);  -- staff typed another amount than the mail
SELECT pg_temp.file(900005, 'RJ99ZZ0005', 'TCLM9000005', 'Test Insurer', 30000, 33000);  -- 6 am posting
SELECT pg_temp.pay(9100001, 'RJ99ZZ0001', 'TCLM9000001', 'Test Insurer', 48000, 0, 1300, 'TESTUTR0000001');
SELECT pg_temp.pay(9100002, 'RJ99ZZ0002', 'TCLM9000002', 'Test Insurer', 19600, 0, 400, 'TESTUTR0000002');
SELECT pg_temp.pay(9100003, 'RJ99ZZ0003', 'TCLM9000003', 'Test Insurer', 14700, 0, 300, 'TESTUTR0000003');
SELECT pg_temp.pay(9100004, 'RJ99ZZ0004', 'TCLM9000004', 'Test Insurer', 9800, 0, 200, 'TESTUTR0000004');
SELECT pg_temp.pay(9100005, 'RJ99ZZ0005', 'TCLM9000005', 'Test Insurer', 29400, 0, 600, 'TESTUTR0000005');
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.auto(p_card integer) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM public.bodyshop_settlement_lines WHERE repair_card_id = p_card AND actor_email = 'insurance-recon-auto@system' $$;
CREATE FUNCTION pg_temp.quiet(p_what text, p_card integer) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.ok(p_what || CASE WHEN current_setting('test.old') = '1' THEN ': booked by itself before' ELSE ': nothing booked by itself' END,
                    (pg_temp.auto(p_card) > 0) = (current_setting('test.old') = '1')) $$;

DO $t$
DECLARE v jsonb; v_old boolean := current_setting('test.old') = '1'; v_ids bigint[];
BEGIN
  PERFORM pg_temp.sign_in('a1');
  -- the payment box of a file is opened
  v := public.sync_bodyshop_insurance_recon_for_card(900001, false, true);
  PERFORM pg_temp.quiet('payment box opened', 900001);
  PERFORM pg_temp.ok('the mail is still matched to the file', EXISTS (SELECT 1 FROM public.insurance_recon_claim_status k WHERE k.repair_card_id = 900001 AND k.match_key = 'Test Insurer|TCLM9000001'));
  IF NOT v_old THEN
    PERFORM pg_temp.ok('the answer says why', v ->> 'outcome' = 'automation_suspended');
    v := public.sync_bodyshop_insurance_recon_for_card(900001, true, false);
    PERFORM pg_temp.ok('a dry run still tells the gap', (v #>> '{gaps,main}')::numeric = 48000 AND (v #>> '{gaps,tds}')::numeric = 1300);
    PERFORM pg_temp.ok('the DO is unchanged', (SELECT do_amount FROM public.bodyshop_settlements WHERE repair_card_id = 900001) = 49300);
  END IF;
  -- a customer receipt is saved
  PERFORM public.add_bodyshop_settlement_line(p_repair_card_id := 900002, p_party := 'customer', p_line_type := 'payment', p_amount := 1077, p_payment_mode := 'cash', p_txn_date := current_date);
  PERFORM pg_temp.quiet('customer receipt saved', 900002);
  PERFORM pg_temp.ok('the receipt itself is there', EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines WHERE repair_card_id = 900002 AND party = 'customer' AND amount = 1077));
  -- a claim report fills the claim no.
  UPDATE public.bodyshop_repair_cards SET claim_intimation_no = 'TCLM9000003' WHERE id = 900003;
  PERFORM pg_temp.quiet('claim no. filled', 900003);
  -- staff type an amount that differs from the mail, then the box is opened again
  PERFORM public.add_bodyshop_settlement_line(p_repair_card_id := 900004, p_txn_date := current_date, p_reference := 'TESTUTR0000004', p_main_amount := 9000, p_gst_amount := 0, p_tds_amount := 200);
  SELECT array_agg(id) INTO v_ids FROM public.bodyshop_settlement_lines WHERE repair_card_id = 900004 AND party = 'insurance' AND NOT is_reversed AND actor_email <> 'insurance-recon-auto@system';
  PERFORM public.sync_bodyshop_insurance_recon_for_card(900004, false, true);
  PERFORM pg_temp.quiet('staff entry that differs from the mail', 900004);
  IF NOT v_old THEN
    PERFORM pg_temp.ok('the staff entry stays as typed', (SELECT sum(amount) FROM public.bodyshop_settlement_lines WHERE repair_card_id = 900004 AND party = 'insurance' AND NOT is_reversed) = 9200
      AND (SELECT count(*) FROM public.bodyshop_settlement_lines WHERE id = ANY (v_ids) AND NOT is_reversed) = 2);
    -- the Payment Inbox: a person posts, and its own 6 am run
    PERFORM public.payment_inbox_post_disbursement(9100001, 900001, 48000, 0, 1300, current_date, 'TESTUTR0000001');
    PERFORM pg_temp.ok('staff can post in the Payment Inbox', (SELECT sum(amount) FROM public.bodyshop_settlement_lines WHERE repair_card_id = 900001 AND NOT is_reversed) = 49300 AND pg_temp.auto(900001) = 0);
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM public._payment_inbox_apply_clear(ARRAY[900005], true);
    PERFORM pg_temp.ok('the 6 am posting of clear matches works as before', (SELECT sum(amount) FROM public.bodyshop_settlement_lines WHERE repair_card_id = 900005 AND actor_email = 'payment-inbox-auto@system') = 30000);
    -- the switch turned back on: the old posting runs again
    UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'production_automation_suspended';
    PERFORM pg_temp.sign_in('a1');
    PERFORM public.sync_bodyshop_insurance_recon_for_card(900003, false, true);
    PERFORM pg_temp.ok('only the switch decides', pg_temp.auto(900003) > 0);
  END IF;
  RAISE NOTICE 'PASS old auto posting';
END $t$;
ROLLBACK;
