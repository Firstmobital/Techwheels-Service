-- DBL-0399, after 20_reply_utr_amount.test.sql
CREATE OR REPLACE FUNCTION pg_temp.ok(c boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF c IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; END $$;
DELETE FROM insurance_recon_events;
-- one reply on case 1, which owes p_due of p_do; gives the lines that were written
CREATE FUNCTION pg_temp.go(p_payments jsonb, p_do numeric, p_due numeric, p_excerpt text DEFAULT 'x', p_gmail bigint DEFAULT 2) RETURNS text LANGUAGE plpgsql AS $$
DECLARE i bigint; BEGIN
  TRUNCATE public.test_events; DELETE FROM public.bodyshop_settlement_lines; DELETE FROM public.payment_inbox_disbursement_actions;
  UPDATE public.bodyshop_settlements SET do_amount = p_do, insurance_due_amount = p_due WHERE repair_card_id = 1;
  IF p_do > p_due THEN INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, reference)
    SELECT id, 1, 'insurance', 'do_component', 'MAIN', p_do - p_due, 'OLD' FROM public.bodyshop_settlements WHERE repair_card_id = 1; END IF;
  UPDATE public.bodyshop_recovery_replies SET post_checked_at = now();
  UPDATE public.bodyshop_recovery_replies SET status = 'waiting', post_checked_at = NULL WHERE gmail_id = p_gmail RETURNING id INTO i;
  PERFORM public.bodyshop_recovery_reply_finish(i, jsonb_build_object('outcome', 'paid', 'summary', 's', 'excerpt', p_excerpt, 'payments', p_payments));
  PERFORM public.bodyshop_recovery_post_payments(); PERFORM public.bodyshop_recovery_post_payments();
  RETURN (SELECT string_agg(component || ' ' || trim_scale(amount) || ' ' || coalesce(reference, '-'), ', ' ORDER BY id) FROM public.bodyshop_settlement_lines WHERE reference IS DISTINCT FROM 'OLD'); END $$;
CREATE FUNCTION pg_temp.att() RETURNS text LANGUAGE sql AS $$ SELECT coalesce(attention, 'none') FROM public.bodyshop_recovery_replies WHERE gmail_id = 2 $$;
CREATE FUNCTION pg_temp.due() RETURNS numeric LANGUAGE sql AS $$ SELECT insurance_due_amount FROM public.bodyshop_settlements WHERE repair_card_id = 1 $$;

SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":480,"tds":20,"utr":"SBIN123456789012","sure":false,"basis":"file"}]', 500, 500) = 'MAIN 480 SBIN123456789012, TDS 20 SBIN123456789012', 'posted once, main and TDS');
SELECT pg_temp.ok(pg_temp.due() = 0 AND pg_temp.att() = 'none' AND (SELECT summary FROM bodyshop_recovery_replies WHERE gmail_id = 2) LIKE 'Posted on the card: ₹500%', 'the case is paid and says so');
SELECT pg_temp.ok((SELECT txn_date = (now() AT TIME ZONE 'Asia/Kolkata')::date AND remarks LIKE '%No payment date%' FROM bodyshop_settlement_lines WHERE component = 'MAIN'), 'date of the mail when there is none');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":480,"utr":"SBIN123456789012","sure":false,"basis":"text"}]', 500, 500, 'x', 5) IS NULL, 'the surveyor''s word posts nothing');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":506.5,"utr":"SBIN123456789012","sure":false,"basis":"text"}]', 500, 500) = 'MAIN 506.5 SBIN123456789012', 'rounding of the DO');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":600,"utr":"SBIN123456789012","sure":false,"basis":"text"}]', 500, 500) IS NULL AND pg_temp.att() LIKE '%more than%', 'more than is due');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":480,"utr":"SBIN123456789012","sure":false,"basis":"text"}]', NULL, NULL) IS NULL AND pg_temp.att() LIKE '%no DO amount', 'no DO');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":100,"utr":"SBIN123456789012","sure":false,"basis":"text"}]', 300, 200) IS NULL AND pg_temp.att() LIKE '%already on a file', 'the same amount is there');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":100,"utr":"629614454922","sure":false,"basis":"text"},{"kind":"main","net":200,"utr":"628316477923","sure":false,"basis":"text"}]', 310, 310) = 'MAIN 100 629614454922, MAIN 200 628316477923' AND pg_temp.due() = 10, 'two payments');
-- one total, two UTRs, one of them known (card 1: 30891 + TDS 632, GST 5674)
UPDATE test_inbox SET card_id = 1;
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":37197,"utr":"SCBLN1","sure":false,"basis":"text"},{"kind":"main","net":37197,"utr":"SCBLN2","sure":false,"basis":"text"}]', 37197, 5674) = 'GST 5674 SCBLN2', 'the GST');
UPDATE test_inbox SET gst_amount = NULL;
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":37197,"utr":"SCBLN1","sure":false,"basis":"text"},{"kind":"main","net":37197,"utr":"SCBLN2","sure":false,"basis":"text"}]', 37197, 5674) = 'MAIN 5674 SCBLN2', 'exactly what is due');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":37197,"utr":"SCBLN1","sure":false,"basis":"text"},{"kind":"main","net":37197,"utr":"SCBLN2","sure":false,"basis":"text"}]', 37197, 9000) IS NULL AND pg_temp.att() LIKE 'One amount%', 'anything else is asked');
-- without a UTR
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":23853,"utr":null,"paid_on":"2026-11-28","sure":false}]', 23853, 23853, 'A payment of ₹ 23,853 was made on 28/11/2026.') = 'MAIN 23853 -', 'amount and date, exactly what is due');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":23853,"utr":null,"paid_on":"2026-11-28","sure":false}]', 23853, 23853, 'Already paid.') IS NULL, 'the amount is not in their words');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":23000,"utr":null,"paid_on":"2026-11-28","sure":false}]', 23853, 23853, 'Paid 23000') IS NULL, 'another amount');
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":23853,"utr":null,"paid_on":null,"sure":false}]', 23853, 23853, 'Paid 23853') IS NULL, 'neither UTR nor date');
UPDATE insurance_recon_settings SET value = 'off' WHERE key = 'recovery_reply_post';
SELECT pg_temp.ok(pg_temp.go('[{"kind":"main","net":480,"utr":"SBIN123456789012","sure":false,"basis":"text"}]', 500, 500) IS NULL, 'switched off');
