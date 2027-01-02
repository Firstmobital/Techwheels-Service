-- DBL-0398, after 10_recovery_mail.test.sql
CREATE OR REPLACE FUNCTION pg_temp.ok(c boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF c IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; END $$;
TRUNCATE test_events;
-- reads the insurer's reply once more with these payments, and gives what reached the inbox
CREATE FUNCTION pg_temp.again(p_payments jsonb, p_gmail bigint DEFAULT 2) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb; i bigint; BEGIN
  TRUNCATE public.test_events;
  UPDATE public.bodyshop_recovery_replies SET status = 'waiting' WHERE gmail_id = p_gmail RETURNING id INTO i;
  PERFORM public.bodyshop_recovery_reply_finish(i, jsonb_build_object('outcome', 'paid', 'summary', 's', 'payments', p_payments));
  SELECT coalesce(jsonb_agg((payload#>'{extracted_payment,source_facts}') || jsonb_strip_nulls(jsonb_build_object('person', payload->'needs_person', 'claim', payload->'claim_raw')) ORDER BY id), '[]') INTO v FROM public.test_events;
  RETURN v; END $$;
CREATE FUNCTION pg_temp.att() RETURNS text LANGUAGE sql AS $$ SELECT attention FROM public.bodyshop_recovery_replies WHERE gmail_id = 2 $$;

SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":480,"utr":"628012248897","paid_on":null,"sure":false,"basis":"text"}]')
  = '[{"utr":"628012248897","net_paid_inr":480,"person":true,"claim":"NI/1111"}]', 'no date: in the inbox, for a person');
SELECT pg_temp.ok(pg_temp.att() LIKE 'In the Payment Inbox: a person%no payment date', 'says so on the case');
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":480,"utr":"628012248897","paid_on":null,"sure":false,"basis":"text"}]', 5) = '[]', 'not from the insurer: not in the inbox');
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":480,"utr":"628012248897","paid_on":null,"sure":false,"basis":null}]') = '[]', 'not confirmed: not in the inbox');
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":null,"utr":"628012248897","sure":false}]') = '[]' AND pg_temp.att() LIKE '%missing', 'UTR without amount');
SELECT pg_temp.ok(jsonb_array_length(pg_temp.again('[{"kind":"main","net":1,"utr":"629614454922","sure":false,"basis":"text"},{"kind":"main","net":2,"utr":"628316477923","sure":false,"basis":"text"}]')) = 2, 'two payments, each with its amount');
SELECT pg_temp.ok(pg_temp.again(jsonb_build_array(jsonb_build_object('kind', 'main', 'net', 480, 'utr', 'SBIN123456789012', 'paid_on', current_date - 1, 'sure', true, 'basis', 'text')))->0->'person' IS NULL, 'with its date as before');
-- one total, several UTRs
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":37197,"utr":"SCBLN1","sure":false,"basis":"text"},{"kind":"main","net":37197,"utr":"SCBLN2","sure":false,"basis":"text"}]') = '[]'
  AND pg_temp.att() LIKE 'One amount for several UTRs: 37197%', 'the total is never the amount of each');
INSERT INTO test_inbox VALUES ('SCBLN1', 1, 30891, 5674, 632);
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":37197,"utr":"SCBLN1","sure":false,"basis":"text"},{"kind":"main","net":37197,"utr":"SCBLN2","sure":false,"basis":"text"}]')
  = '[{"utr":"SCBLN2","gst_inr":5674,"person":true,"claim":"NI/1111"}]', 'the rest is exactly the GST');
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":37000,"utr":"SCBLN1","sure":false,"basis":"text"},{"kind":"main","net":37000,"utr":"SCBLN2","sure":false,"basis":"text"}]') = '[]', 'the rest is another figure');
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":37197,"utr":"SCBLN1","sure":false,"basis":"text"}]') = '[]' AND pg_temp.att() IS NULL, 'already in the inbox');
UPDATE test_inbox SET card_id = 9;
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":37197,"utr":"SCBLN1","sure":false,"basis":"text"},{"kind":"main","net":37197,"utr":"SCBLN2","sure":false,"basis":"text"}]') = '[]', 'the known payment is of another car');
-- no claim number
UPDATE bodyshop_repair_cards SET claim_intimation_no = NULL WHERE id = 1;
SELECT pg_temp.ok(pg_temp.again('[{"kind":"main","net":480,"utr":"628012248897","sure":false,"basis":"text"}]') = '[{"utr":"628012248897","net_paid_inr":480,"person":true}]', 'by the car number');
-- the 6 am run
INSERT INTO insurance_recon_events VALUES (1, '{}'), (2, '{"needs_person":true}'), (3, '{"needs_person":true}');
INSERT INTO test_clear VALUES (1, 'post', current_date, 1), (2, 'post', current_date, 1), (3, 'on_file', NULL, 1);
SELECT pg_temp.ok((SELECT array_agg(x ORDER BY x) FROM _payment_inbox_clear_matches(false) x) = ARRAY[1,3]::bigint[], 'waits for a person');
