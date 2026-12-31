\set QUIET 1
SET client_min_messages = warning;
CREATE FUNCTION pg_temp.ok(p boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
INSERT INTO settings_insurance_companies VALUES (1, 'New India', 'ch33@newindia.co.in, noreply@newindia.co.in', NULL), (2, 'Tata AIG', '', 'claims@tataaig.com'), (3, 'NoMail', NULL, NULL);
INSERT INTO settings_bodyshop_surveyors (surveyor_name, surveyor_contact_number, surveyor_email) VALUES
  ('Ram Lal', '9876543210', 'Ram@Survey.in'), ('Shyam Das', '9000000001', 'shyam1@x.in'), ('Shyam Das', '9000000002', 'shyam2@x.in');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, insurance_company, claim_intimation_no, surveyor_name, surveyor_contact, overall_status) VALUES
  (1, 'JC1', 'RJ14AA0001', 'New India', 'NI/1111', 'Ram Lal', '+91 98765 43210', 'delivered'), (2, 'JC2', 'RJ14AA0002', 'New India', 'NI/2222', 'Shyam Das', NULL, 'delivered'),
  (3, 'JC3', 'RJ14AA0003', 'New India', 'NI/3333', NULL, NULL, 'delivered'), (4, 'JC4', 'RJ14AA0004', 'Tata AIG', 'TP44444', NULL, NULL, 'delivered'),
  (5, 'JC5', 'RJ14AA0005', 'NoMail', 'X55555', NULL, NULL, 'delivered'), (6, 'JC6', 'RJ14AA0006', 'New India', 'NI/6666', NULL, NULL, 'cancelled'),
  (7, 'JC7', 'RJ14AA0007', NULL, 'TP77777', NULL, NULL, 'delivered'), (8, 'JC8', 'RJ14AA0008', 'New India', 'NI/8888', NULL, NULL, 'delivered');
INSERT INTO bodyshop_insurer_identity VALUES (7, 2);
INSERT INTO bodyshop_settlements (repair_card_id, invoice_number, invoice_date, do_amount, insurance_due_amount)
SELECT i, 'INV' || i, (now() AT TIME ZONE 'Asia/Kolkata')::date - CASE i WHEN 1 THEN 31 WHEN 3 THEN 30 WHEN 4 THEN 46 ELSE 60 END, 1000, CASE i WHEN 8 THEN 0.03 ELSE 500 END FROM generate_series(1, 8) i;

-- permission
DO $$ BEGIN PERFORM bodyshop_recovery_bulk_queue(ARRAY[1]); RAISE EXCEPTION 'FAILED: no permission check'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
SET test.uid = '00000000-0000-0000-0000-000000000001'; SET test.may = 'yes';

-- preview
CREATE TEMP TABLE pv AS SELECT * FROM jsonb_to_recordset(bodyshop_recovery_bulk_preview(ARRAY[1,2,3,4,5,6,7,8], 31)) AS x(repair_card_id integer, skip text, to_emails jsonb, cc_emails jsonb, insurance_company text);
SELECT pg_temp.ok((SELECT array_agg(repair_card_id ORDER BY repair_card_id) FROM pv WHERE skip IS NULL) = ARRAY[1,2,4,7], 'above 30 days: 31 yes, 30 no, no email / cancelled / rounding no');
SELECT pg_temp.ok((SELECT to_emails = '["ch33@newindia.co.in"]' AND cc_emails = '["ram@survey.in"]' FROM pv WHERE repair_card_id = 1), 'insurer in To, surveyor found by mobile in CC, no-reply left out');
SELECT pg_temp.ok((SELECT cc_emails = '[]' FROM pv WHERE repair_card_id = 2), 'two surveyors with one name: none is used');
SELECT pg_temp.ok((SELECT to_emails = '["claims@tataaig.com"]' AND insurance_company = 'Tata AIG' FROM pv WHERE repair_card_id = 7), 'insurer from the identity list');
SELECT pg_temp.ok((SELECT array_agg((x->>'repair_card_id')::int ORDER BY (x->>'repair_card_id')::int) FROM jsonb_array_elements(bodyshop_recovery_bulk_preview(ARRAY[1,2,4], 46)) x WHERE x->>'skip' IS NULL) = ARRAY[2,4], 'above 45 days');

-- queue: one row per case, never twice
SELECT pg_temp.ok(bodyshop_recovery_bulk_queue(ARRAY[1,2,3,4,5,6,7,8]) = '{"queued": 4}', 'four cases, four mails');
SELECT pg_temp.ok(bodyshop_recovery_bulk_queue(ARRAY[1,2,3,4,5,6,7,8]) = '{"queued": 0}', 'a second click queues nothing');
UPDATE bodyshop_settlements SET insurance_due_amount = 0 WHERE repair_card_id = 2; -- paid meanwhile
CREATE TEMP TABLE job AS SELECT * FROM jsonb_to_recordset(bodyshop_recovery_bulk_take()) AS x(id bigint, repair_card_id integer, to_emails jsonb);
SELECT pg_temp.ok((SELECT array_agg(repair_card_id ORDER BY repair_card_id) FROM job) = ARRAY[1,4,7], 'each case is its own mail; a case paid meanwhile is left out');
SELECT pg_temp.ok(bodyshop_recovery_bulk_take() = '[]', 'one run at a time');
SELECT bodyshop_recovery_bulk_finish(id, 'sent', '{"to":["ch33@newindia.co.in"],"cc":["ram@survey.in"],"subject":"Payment Pending – Claim No. NI/1111 – Vehicle No. RJ14AA0001","text":"t","message_id":"<m1@gmail.com>"}') FROM job WHERE repair_card_id = 1;
SELECT bodyshop_recovery_bulk_finish(id, 'retry', '{}', 'login') FROM job WHERE repair_card_id = 4;
UPDATE bodyshop_recovery_mail_queue SET taken_at = now() - interval '11 minutes' WHERE status = 'sending';
SELECT pg_temp.ok((SELECT array_agg((x->>'repair_card_id')::int) FROM jsonb_array_elements(bodyshop_recovery_bulk_take()) x) = ARRAY[4], 'login failure is tried again, a lost run is not');
SELECT pg_temp.ok((SELECT status FROM bodyshop_recovery_mail_queue WHERE repair_card_id = 7) = 'unsure', 'a lost run is unsure');
SELECT pg_temp.ok((SELECT count(*) FROM jsonb_array_elements(bodyshop_recovery_bulk_preview(ARRAY[1,7], 31)) x WHERE x->>'skip' LIKE 'Mailed on%') = 2, 'not mailed again within 7 days');
SELECT bodyshop_recovery_bulk_finish(id, 'failed', '{"to":["claims@tataaig.com"],"cc":[],"subject":"s","text":"t"}', 'refused') FROM job WHERE repair_card_id = 4;
SELECT pg_temp.ok((SELECT status FROM bodyshop_recovery_mail_queue WHERE repair_card_id = 4) = 'failed', 'refused');
UPDATE insurance_recon_settings SET value = '2' WHERE key = 'recovery_mail_daily_cap';
SELECT bodyshop_recovery_bulk_queue(ARRAY[4]);
SELECT pg_temp.ok(bodyshop_recovery_bulk_take() = '[]', 'daily limit');
SELECT pg_temp.ok(bodyshop_recovery_bulk_cancel() = 1, 'stop');

-- replies
UPDATE bodyshop_surveyor_emails SET created_at = now() - interval '2 hours';
INSERT INTO gmail_messages (gmail_message_id, gmail_thread_id, rfc_message_id, from_address, subject, received_at, is_sent) VALUES ('00000000000000a1', '00000000000000a1', '<m1@gmail.com>', 'bodyshop.techwheels@gmail.com', 'Payment Pending', now() - interval '2 hours', true);
INSERT INTO gmail_messages (gmail_message_id, gmail_thread_id, rfc_message_id, from_name, from_address, to_addresses, cc_addresses, subject, received_at, body_text) VALUES
  ('00000000000000a2', '00000000000000a1', '<r1@newindia>', 'A Officer', 'Officer@newindia.co.in', '[{"address":"bodyshop.techwheels@gmail.com"}]', '[{"address":"ram@survey.in"},{"address":"noreply@x.in"}]', 'Re: Payment Pending – Claim No. NI/1111', now() - interval '1 hour', 'Paid'),
  ('00000000000000a3', '00000000000000b1', '<r2@newindia>', NULL, 'desk@newindia.co.in', '[]', '[]', 'Ticket 5: Payment Pending – Claim No. NI/1111', now() - interval '50 minutes', 'Send bill'),
  ('00000000000000a4', '00000000000000c1', '<r3@evil>', NULL, 'someone@evil.com', '[]', '[]', 'Payment Pending – Claim No. NI/1111', now() - interval '40 minutes', 'x'),
  ('00000000000000a5', '00000000000000a1', '<r4@survey>', NULL, 'ram@survey.in', '[]', '[]', 'Re: Payment Pending', now() - interval '30 minutes', 'paid, I think');
SELECT pg_temp.ok((SELECT array_agg(gmail_id ORDER BY gmail_id) FROM bodyshop_recovery_reply_new()) = ARRAY[2,3,5]::bigint[], 'same conversation, or the insurer with our subject; strangers are not read');
SELECT pg_temp.ok(jsonb_array_length(bodyshop_recovery_reply_take()) = 3, 'three to read');
\set paid '{"outcome":"paid","summary":"Paid on 30 Dec.","excerpt":"Dear Sir, paid","payments":[{"kind":"main","net":480,"gst":70,"tds":20,"utr":"SBIN123456789012","paid_on":"2026-12-30","sure":true}]}'
SELECT bodyshop_recovery_reply_finish(r.id, replace(:'paid', '2026-12-30', (current_date - 1)::text)::jsonb) FROM bodyshop_recovery_replies r WHERE gmail_id IN (2, 5);
SELECT bodyshop_recovery_reply_finish(r.id, '{"outcome":"needs_documents","summary":"They ask for the bill.","needs":["Tax invoice"]}') FROM bodyshop_recovery_replies r WHERE gmail_id = 3;
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(payload->>'event_type' = 'mailbox_evidence' AND payload->>'claim_raw' = 'NI/1111' AND payload->>'insurer' = 'New India'
  AND payload->>'source_event_id' = '00000000000000a1:00000000000000a2:recovery_reply_1' AND payload#>>'{extracted_payment,source_facts,utr}' = 'SBIN123456789012'
  AND payload#>>'{extracted_payment,source_facts,net_paid_inr}' = '480') FROM test_events), 'only the insurer''s own mail reaches the Payment Inbox');
SELECT pg_temp.ok((SELECT attention FROM bodyshop_recovery_replies WHERE gmail_id = 5) = 'The sender is not at the insurance company', 'a surveyor''s word on money goes to a person');
SELECT pg_temp.ok((SELECT do_recovery_remark LIKE 'Mail reply %: They ask for the bill.' FROM bodyshop_settlements WHERE repair_card_id = 1), 'remark');
UPDATE bodyshop_settlements SET do_recovery_remark = 'Called them' WHERE repair_card_id = 1;
SELECT pg_temp.ok((SELECT count(*) FROM bodyshop_recovery_reply_new()) = 0, 'read once');
SELECT pg_temp.ok((SELECT x->>'excerpt' = 'Dear Sir, paid' AND (x->>'can_reply')::boolean AND x->'reply_cc' = '["ram@survey.in"]' AND x->>'from_name' = 'A Officer'
  FROM jsonb_array_elements(bodyshop_recovery_replies_list(ARRAY[1])) x WHERE x->>'from_address' = 'officer@newindia.co.in'), 'what the case shows');
SELECT pg_temp.ok((SELECT c->'to' = '["officer@newindia.co.in"]' AND c->>'message_id' = '<r1@newindia>' AND c->>'references' = '<m1@gmail.com> <r1@newindia>' AND c->>'subject' LIKE 'Re: Payment%' AND c->>'subject' NOT LIKE 'Re: Re:%'
  FROM (SELECT bodyshop_recovery_reply_context((SELECT id FROM bodyshop_recovery_replies WHERE gmail_id = 2)) c) q), 'answer in the same conversation');
SELECT bodyshop_recovery_reply_answered(id) FROM bodyshop_recovery_replies WHERE gmail_id = 3;
SELECT pg_temp.ok((SELECT handled_at IS NOT NULL FROM bodyshop_recovery_replies WHERE gmail_id = 3), 'answered = handled');
SELECT bodyshop_recovery_worker_tick();
SET ROLE authenticated;
DO $$ BEGIN PERFORM public.bodyshop_recovery_bulk_take(); RAISE EXCEPTION 'FAILED: take is open'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
DO $$ BEGIN PERFORM 1 FROM public.bodyshop_recovery_replies; RAISE EXCEPTION 'FAILED: table is open'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
SELECT public.bodyshop_recovery_bulk_status() IS NOT NULL AS x \gset
RESET ROLE;
