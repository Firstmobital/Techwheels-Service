-- DBL-0306: default intimator, and the insurer's answer to a claim intimation. Which mail belongs to which car, only empty
-- boxes are filled, unknown senders and unsure values never reach the car.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;

CREATE TEMP TABLE _results (n serial, name text, passed boolean);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.be(p uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p)::text, true), set_config('request.jwt.claim.sub', p::text, true)
$$;

INSERT INTO public.users (id, role, full_name) VALUES ('87000000-0000-0000-0000-000000000003', 'admin', 'Boss');
SELECT pg_temp.be('87000000-0000-0000-0000-000000000003');
INSERT INTO public.settings_insurance_companies (display_name, intimation_email) VALUES ('Insurer 87', 'claims@insurer87.in'), ('Gmail 87', 'office87@gmail.com');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, customer_type, received_at, insurance_company, insurance_type, claim_intimation_no)
SELECT 870 + n, 'JC-MBTPLT-JP1-2627-0870' || n, 'RJ14 DB087' || n, 'Cust ' || n, 'JP87', 8, 'insurance', 'individual', 'individual', now() - interval '3 days',
       CASE n WHEN 4 THEN 'Gmail 87' ELSE 'Insurer 87' END, 'Non-TMI', CASE n WHEN 2 THEN 'BY MAIL' WHEN 3 THEN 'CL-999' END
  FROM generate_series(1, 5) n;
UPDATE bodyshop_repair_cards SET surveyor_name = 'Old Surveyor', surveyor_contact = '9000087001' WHERE id = 873;

-- default intimator
SELECT public.bodyshop_save_workshop_settings('JP87', '{"workshop_name":"W","email":"shop87@x.in"}');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_get(871)->'suggest'->>'intimator_name' = 'Boss', 'no fixed intimator: the person who is logged in');
SELECT public.bodyshop_save_workshop_settings('JP87', '{"workshop_name":"W","email":"shop87@x.in","intimator_name":"Fixed Person","intimator_mobile":"9000087002"}');
SELECT pg_temp.ok((SELECT s->>'intimator_name' = 'Fixed Person' AND s->>'intimator_mobile' = '9000087002' FROM (SELECT public.bodyshop_claim_intimation_get(871)->'suggest' s) q), 'fixed intimator is suggested');
SELECT public.bodyshop_save_workshop_settings('JP87', '{"workshop_name":"W2","email":"shop87@x.in"}');
SELECT pg_temp.ok((SELECT intimator_name = 'Fixed Person' AND workshop_name = 'W2' FROM bodyshop_workshop_settings WHERE branch = 'JP87'), 'a page opened before the update does not empty it');

-- which mail belongs to which car
INSERT INTO bodyshop_claim_intimations (repair_card_id, status, sent_at, message_id) SELECT 870 + n, 'sent', now() - interval '2 days', '<m' || n || '@x>' FROM generate_series(1, 4) n;
INSERT INTO gmail_messages (id, mailbox, gmail_thread_id, rfc_message_id, from_address, subject, body_text, is_sent, status, labels, received_at) VALUES
  (8701, 'shop87@x.in', 't1', '<m1@x>', 'shop87@x.in', 'CLAIM INTIMATION DETAILS OF RJ14DB0871', 'x', true, 'stored', '{SENT}', now() - interval '2 days'),
  (8702, 'shop87@x.in', 't2', '<m2@x>', 'shop87@x.in', 'CLAIM INTIMATION DETAILS OF RJ14DB0872', 'x', true, 'stored', '{SENT}', now() - interval '2 days'),
  (8703, 'shop87@x.in', 't3', '<m3@x>', 'shop87@x.in', 'CLAIM INTIMATION DETAILS OF RJ14DB0873', 'x', true, 'stored', '{SENT}', now() - interval '2 days'),
  (8711, 'shop87@x.in', 't1', '<a@y>', 'broker@any.in', 'Re: something', 'answer', false, 'stored', '{INBOX}', now() - interval '1 day'),
  (8712, 'shop87@x.in', 't9', '<b@y>', 'auto@insurer87.in', 'Claim registered RJ-14-DB-0872', 'answer', false, 'stored', '{INBOX}', now() - interval '1 day'),
  (8713, 'shop87@x.in', 't10', '<c@y>', 'stranger@gmail.com', 'Documents RJ 14 DB 0871', 'answer', false, 'stored', '{INBOX}', now() - interval '1 day'),
  (8714, 'shop87@x.in', 't3', '<d@y>', 'claims@insurer87.in', 'Re: x', 'answer', false, 'stored', '{INBOX}', now() - interval '1 day'),
  (8715, 'shop87@x.in', 't11', '<e@y>', 'other@gmail.com', 'About RJ14DB0874', 'answer', false, 'stored', '{INBOX}', now() - interval '1 day'),
  (8721, 'shop87@x.in', 't12', '<f@y>', 'claims@insurer87.in', 'RJ14DB0871 old', 'before', false, 'stored', '{INBOX}', now() - interval '5 days'),
  (8722, 'shop87@x.in', 't13', '<g@y>', 'claims@insurer87.in', 'RJ14DB0875 nothing sent', 'x', false, 'stored', '{INBOX}', now() - interval '1 day'),
  (8723, 'shop87@x.in', 't1', '<h@y>', 'claims@insurer87.in', 'Re', 'spam', false, 'stored', '{SPAM}', now() - interval '1 day'),
  (8724, 'shop87@x.in', 't1', '<i@y>', 'shop87@x.in', 'Re', 'ours', true, 'stored', '{SENT}', now() - interval '1 day');
SELECT pg_temp.ok((SELECT array_agg(gmail_id || ':' || repair_card_id || ':' || coalesce(trusted, false) ORDER BY gmail_id)
  = '{8711:871:true,8712:872:true,8713:871:false,8714:873:true,8715:874:false}' FROM public.bodyshop_claim_reply_new()),
  'same conversation or insurer domain is trusted; others only match by car number; old, own, spam and unsent cars are left out');
CREATE TEMP TABLE j AS SELECT public.bodyshop_claim_reply_take() v;
SELECT pg_temp.ok((SELECT jsonb_array_length(v) = 5 AND v->0 ? 'text' AND v->0->'names' ? 'Fixed Person' AND v->0->'emails' ? 'shop87@x.in' FROM j), 'mails are handed to the reader with our own names');
SELECT pg_temp.ok(public.bodyshop_claim_reply_take() = '[]'::jsonb AND NOT EXISTS (SELECT 1 FROM public.bodyshop_claim_reply_new()), 'no mail is read twice');
CREATE FUNCTION pg_temp.fin(p_gmail bigint, p jsonb) RETURNS void LANGUAGE sql AS $$
  SELECT public.bodyshop_claim_reply_finish((SELECT id FROM public.bodyshop_claim_replies WHERE gmail_id = p_gmail), p) $$;

-- writing on the car
SELECT pg_temp.fin(8713, '{"surveyor_name":{"value":"Evil","sure":true},"surveyor_email":{"value":"evil@x.in","sure":true}}');
SELECT pg_temp.ok((SELECT surveyor_name IS NULL AND surveyor_email IS NULL FROM bodyshop_repair_cards WHERE id = 871)
  AND (SELECT not_filled->0->>'why' = 'sender' AND filled = '[]' FROM bodyshop_claim_replies WHERE gmail_id = 8713), 'unknown sender: shown, never written');
SELECT pg_temp.fin(8711, '{"claim_no":{"value":"CL 123","sure":true},"surveyor_name":{"value":"Asha Rao","sure":true},"surveyor_contact":{"value":"9000087003","sure":true},"surveyor_email":{"value":"asha@x.in","sure":false}}');
SELECT pg_temp.ok((SELECT claim_intimation_no = 'CL 123' AND surveyor_name = 'Asha Rao' AND surveyor_contact = '9000087003' AND surveyor_email IS NULL FROM bodyshop_repair_cards WHERE id = 871)
  AND (SELECT jsonb_array_length(filled) = 3 AND not_filled->0->>'why' = 'check' FROM bodyshop_claim_replies WHERE gmail_id = 8711), 'empty boxes filled; an unsure value is only shown');
SELECT pg_temp.fin(8712, '{"claim_no":{"value":"C-777","sure":true}}');
SELECT pg_temp.ok((SELECT claim_intimation_no = 'C-777' FROM bodyshop_repair_cards WHERE id = 872)
  AND (SELECT filled->0->>'old' = 'BY MAIL' FROM bodyshop_claim_replies WHERE gmail_id = 8712), '"BY MAIL" is replaced by the real number, the old text is kept in the history');
SELECT pg_temp.fin(8714, '{"claim_no":{"value":"CL-1000","sure":true},"surveyor_name":{"value":"New Person","sure":true},"surveyor_contact":{"value":"9000087009","sure":true},"surveyor_email":{"value":"new@x.in","sure":true}}');
SELECT pg_temp.ok((SELECT claim_intimation_no = 'CL-999' AND surveyor_name = 'Old Surveyor' AND surveyor_contact = '9000087001' AND surveyor_email IS NULL FROM bodyshop_repair_cards WHERE id = 873)
  AND (SELECT jsonb_array_length(not_filled) = 4 AND filled = '[]' FROM bodyshop_claim_replies WHERE gmail_id = 8714), 'typed values stay, and another surveyor''s email is not mixed in');
INSERT INTO gmail_messages (id, mailbox, gmail_thread_id, from_address, subject, received_at) VALUES (8731, 'shop87@x.in', 't3', 'claims@insurer87.in', 'Re', now()), (8732, 'shop87@x.in', 't3', 'claims@insurer87.in', 'Re', now());
SELECT public.bodyshop_claim_reply_take();
SELECT pg_temp.fin(8731, '{"claim_no":{"value":"cl-999","sure":true},"surveyor_contact":{"value":"+91 90000 87001","sure":true},"surveyor_email":{"value":"old@x.in","sure":true}}');
SELECT pg_temp.ok((SELECT surveyor_email = 'old@x.in' AND surveyor_contact = '9000087001' FROM bodyshop_repair_cards WHERE id = 873)
  AND (SELECT not_filled = '[]' FROM bodyshop_claim_replies WHERE gmail_id = 8731), 'same surveyor by phone: missing email is added');
SELECT pg_temp.fin(8731, '{"claim_no":{"value":"CL-5555","sure":true}}');
SELECT pg_temp.ok((SELECT claim_intimation_no = 'CL-999' FROM bodyshop_repair_cards WHERE id = 873), 'a finished mail cannot be finished again');

-- failures
SELECT public.bodyshop_claim_reply_finish((SELECT id FROM bodyshop_claim_replies WHERE gmail_id = 8732), NULL, 'AI down');
SELECT pg_temp.ok((SELECT status = 'waiting' AND attempts = 1 FROM bodyshop_claim_replies WHERE gmail_id = 8732), 'a failure is tried again');
UPDATE bodyshop_claim_replies SET attempts = 3, taken_at = now() - interval '11 minutes' WHERE gmail_id = 8732;
SELECT public.bodyshop_claim_reply_take();
SELECT pg_temp.ok((SELECT status = 'failed' FROM bodyshop_claim_replies WHERE gmail_id = 8732), 'after three tries it is shown as failed');
UPDATE bodyshop_repair_cards SET overall_status = 'cancelled' WHERE id = 874;
UPDATE bodyshop_claim_replies SET trusted = true WHERE gmail_id = 8715;
SELECT pg_temp.fin(8715, '{"claim_no":{"value":"Z-1234","sure":true}}');
SELECT pg_temp.ok((SELECT claim_intimation_no IS NULL FROM bodyshop_repair_cards WHERE id = 874), 'a closed car is not changed');

-- trial, and who may do what
UPDATE bodyshop_step_config SET surveyor_mail = surveyor_mail || '{"reply_test":{"gmail_id":8711,"card_id":871,"key":"0123456789012345678901234567890123"}}';
SELECT pg_temp.ok(public.bodyshop_claim_reply_take_test('x') IS NULL AND public.bodyshop_claim_reply_take_test(NULL) IS NULL, 'trial: wrong key refused');
SELECT pg_temp.ok(public.bodyshop_claim_reply_take_test('0123456789012345678901234567890123')->>'text' = 'answer'
  AND public.bodyshop_claim_reply_take_test('0123456789012345678901234567890123') IS NULL, 'trial: right key, once');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_claim_reply_finish(bigint, jsonb, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.bodyshop_claim_reply_take()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.bodyshop_claim_reply_take_test(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.bodyshop_claim_reply_job(bigint, integer)', 'EXECUTE')
  AND NOT has_table_privilege('authenticated', 'public.bodyshop_claim_replies', 'INSERT'), 'app users can only look');

\o
SELECT count(*) AS claim_reply_checks_passed FROM _results WHERE passed;
ROLLBACK;
