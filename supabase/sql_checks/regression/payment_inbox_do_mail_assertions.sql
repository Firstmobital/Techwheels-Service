-- DBL-0343 on made-up data. Local or test database only: psql -v ON_ERROR_STOP=1 -f this file. Everything is rolled back.
BEGIN;
\ir payment_inbox_seed.inc.sql
SELECT pg_temp.file(900001, 'RJ99ZZ0001', 'TCLM9000001', 'Test Insurer', 49300, 60000);   -- applied mail, same amount, an older revision
SELECT pg_temp.file(900002, 'RJ99ZZ0002', 'TCLM9000002', 'Test Insurer', 20000, 30000);   -- typed wrong
SELECT pg_temp.file(900003, 'RJ99ZZ0003', 'TCLM9000003', 'Test Insurer', 15000, 18000);   -- no mail
SELECT pg_temp.file(900004, 'RJ99ZZ0004', 'TCLM9000004', 'Test Insurer', NULL, 18000);    -- a mail without a readable amount
SELECT pg_temp.do_mail(9100001, 'RJ99ZZ0001', 'TCLM9000001', 'Test Insurer', 49300, 5, '{"less_tds_inr": -304, "tds_rate_percent": 2, "do_amount": 49300}');
SELECT pg_temp.do_mail(9100002, 'RJ99ZZ0001', 'TCLM9000001', 'Test Insurer', 48000, 9);
SELECT pg_temp.do_mail(9100003, 'RJ99ZZ0002', 'TCLM9000002', 'Test Insurer', 21500, 5);
SELECT pg_temp.do_mail(9100004, 'RJ88YY0009', 'TCLM8800009', 'Test Insurer', 15000, 5);   -- no file: can be tied to 900003
INSERT INTO public.bodyshop_step_checklist_items (repair_card_id, step, item_key, done, file_url) VALUES (900003, 8, 'do_copy', true, 'TEST/do_copy.pdf');
SET LOCAL session_replication_role = origin;

DO $t$
DECLARE v jsonb; v_do numeric;
BEGIN
  PERFORM pg_temp.sign_in('a2');
  v := public.payment_inbox_file_do_mail(900001);
  PERFORM pg_temp.ok('the newest DO mail of the claim is found', (v #>> '{mail,event_id}')::bigint = 9100001);
  PERFORM pg_temp.ok('the amount is the same as on the file', (v #>> '{mail,same}')::boolean AND v->>'how' = 'matched');
  PERFORM pg_temp.ok('the TDS that the DO took off is read, the rate is not', v #> '{mail,tds}' = '[304]'::jsonb);
  PERFORM pg_temp.ok('the older DO mail is listed', v #>> '{mail,older,0,event_id}' = '9100002' AND jsonb_array_length(v #> '{mail,older}') = 1);
  v := public.payment_inbox_file_do_mail(900002);
  PERFORM pg_temp.ok('a DO typed wrong shows as different', NOT (v #>> '{mail,same}')::boolean AND (v #>> '{mail,amount}')::numeric = 21500 AND (v->>'do_amount')::numeric = 20000);
  v := public.payment_inbox_file_do_mail(900003);
  PERFORM pg_temp.ok('no mail: the uploaded DO copy is offered', jsonb_typeof(v->'mail') = 'null' AND v->>'copy_path' = 'TEST/do_copy.pdf' AND jsonb_typeof(v->'how') = 'null');
  v := public.payment_inbox_do_mail_search(900003);
  PERFORM pg_temp.ok('a mail of the same amount is suggested', v #>> '{0,event_id}' = '9100004' AND v #>> '{0,reasons,0}' = 'DO amount');
  v := public.payment_inbox_do_mail_search(900003, 'tclm9000002');
  PERFORM pg_temp.ok('search by claim no. names the other file', jsonb_array_length(v) = 1 AND v #>> '{0,other_file}' = 'RJ99ZZ0002');
  PERFORM pg_temp.refused('a mail with the claim no. of another file cannot be tied', 'SELECT public.payment_inbox_link_do_mail(900003, 9100003)', 'claim no. of another file');
  PERFORM pg_temp.refused('an event that is not a DO mail cannot be tied', 'SELECT public.payment_inbox_link_do_mail(900003, 1)', 'not found');
  v := public.payment_inbox_link_do_mail(900003, 9100004);
  SELECT s.do_amount INTO v_do FROM public.bodyshop_settlements s WHERE s.repair_card_id = 900003;
  PERFORM pg_temp.ok('tied by hand', v->>'how' = 'linked' AND v #>> '{mail,event_id}' = '9100004' AND v_do = 15000);
  v := public.payment_inbox_unlink_do_mail(900003);
  PERFORM pg_temp.ok('link removed, its history kept', jsonb_typeof(v->'mail') = 'null' AND (SELECT count(*) FROM public.payment_inbox_do_mail_links WHERE repair_card_id = 900003 AND removed_by IS NOT NULL) = 1);
  v := public.payment_inbox_file_do_mail(900004);
  PERFORM pg_temp.ok('a file without a DO works', jsonb_typeof(v->'do_amount') = 'null');
  PERFORM pg_temp.sign_in('a4');
  v := public.payment_inbox_file_do_mail(900001);
  PERFORM pg_temp.ok('view right can read', NOT (v->>'can_modify')::boolean);
  PERFORM pg_temp.refused('view right cannot tie', 'SELECT public.payment_inbox_link_do_mail(900003, 9100004)', 'permission denied');
  PERFORM pg_temp.sign_in('a3');
  PERFORM pg_temp.refused('no Accounts right: nothing is shown', 'SELECT public.payment_inbox_file_do_mail(900001)', 'permission denied');
  PERFORM pg_temp.refused('no direct access to the table', 'SET LOCAL ROLE authenticated; SELECT count(*) FROM public.payment_inbox_do_mail_links', 'permission denied');
END $t$;
ROLLBACK;
