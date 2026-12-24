-- DBL-0295, DBL-0296: invoice mail to insurer and surveyor: which address, who may send, and what is sent automatically.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back. All names and addresses are made up.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE TEMP TABLE _results (n serial, name text, passed boolean);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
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
CREATE OR REPLACE FUNCTION pg_temp.good(r jsonb, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_temp.ok((r->>'ok')::boolean, p_name || ' ' || coalesce(r->>'error', '')); END $$;


INSERT INTO public.users (id, role) VALUES ('00000000-0000-4000-a000-000000000841', 'staff'), ('00000000-0000-4000-a000-000000000842', 'staff');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000841', 'bodyshop_repair', true, true),
                                           ('00000000-0000-4000-a000-000000000842', 'bodyshop_repair', true, false);

-- which address --------------------------------------------------------------------------------------
DELETE FROM settings_bodyshop_surveyors;
INSERT INTO settings_bodyshop_surveyors (dealer_code, surveyor_name, surveyor_contact_number, surveyor_email) VALUES
 ('D', 'KARIM', '9000000001', 'karim@futuregenerali.example'),
 ('D', 'KARIM QAZI', '9000000001', 'karim@generalicentral.example'),
 ('D', 'ROHAN AGARWAL', '9000000002', 'rohan@gmail.example'),
 ('D', 'ROHAN SHARMA', '9000000002', NULL),
 ('D', 'MAHENDRA KANDIRA', '9000000003', 'mk@gmail.example'),
 ('D', 'ARYAN JI', '9000000004', 'aryan@sbigeneral.example'),
 ('D', 'ARYAN DAS', '9000000004', 'aryan@libertyinsurance.example');
INSERT INTO settings_bodyshop_surveyors (dealer_code, surveyor_name, surveyor_contact_number, surveyor_email) VALUES ('D', 'SOLO PERSON', '9000000005', 'solo@generalicentral.example');
CREATE FUNCTION pg_temp.pick(n text, p text, i text) RETURNS text LANGUAGE sql AS
 $$ SELECT coalesce((SELECT email || CASE WHEN confident THEN '' ELSE ' ?' END FROM public.bodyshop_surveyor_email_pick(n, p, i)), 'none') $$;
SELECT pg_temp.ok(pg_temp.pick('Karim Qazi', '9000000001', 'Future Generali') = 'karim@futuregenerali.example', 'Future Generali car: its own address, though the name fits the other row better');
SELECT pg_temp.ok(pg_temp.pick('KARIM', '+91 90000 00001', 'Generali Central Insurance Co. Ltd.') = 'karim@generalicentral.example', 'Generali Central car: the other address');
SELECT pg_temp.ok(pg_temp.pick('karim', '9000000001', 'FUTURE GENERAL ') = 'karim@futuregenerali.example' AND pg_temp.pick('karim', '9000000001', 'General centre insurance') = 'karim@generalicentral.example', 'insurer typed loosely');
SELECT pg_temp.ok(pg_temp.pick('KARIM', '9000000001', NULL) LIKE '%?', 'insurer not known: never sure');
SELECT pg_temp.ok(pg_temp.pick('Aryan Das', '9000000004', 'Unknwn Co') LIKE '%?' AND pg_temp.pick('Rohan Agarwal', '9000000002', 'Unknwn Co') = 'rohan@gmail.example', 'insurer not known: an address at an insurer is not sure, a plain one is');
SELECT pg_temp.ok(pg_temp.pick('Solo Person', '9000000005', 'Unknwn Co') = 'solo@generalicentral.example ?', 'one address, but at an insurer: not sure');
SELECT pg_temp.ok(pg_temp.pick('KARIM', '9000000001', 'New India') = 'none', 'other insurer: neither address');
SELECT pg_temp.ok(pg_temp.pick('Rohan Sharma', '9000000002', 'New India') = 'none', 'same phone, different person: not used');
SELECT pg_temp.ok(pg_temp.pick('Rohan Agrawal ji', '9000000002', 'New India') = 'rohan@gmail.example', 'same phone, spelling differs: used');
SELECT pg_temp.ok(pg_temp.pick('Mahendra kandera', '9000000003', 'New India') = 'mk@gmail.example', 'kandera = KANDIRA');
SELECT pg_temp.ok(pg_temp.pick('MAHENDRA KANDIRA', '9111111111', 'New India') = 'mk@gmail.example ?', 'same name, another phone: offered, not sure');
SELECT pg_temp.ok(pg_temp.pick('Aryan Das', '9000000004', 'SBI General') = 'aryan@sbigeneral.example' AND pg_temp.pick('ARYAN JI', '9000000004', 'Liberty General') = 'aryan@libertyinsurance.example', 'one address per insurer');
INSERT INTO settings_bodyshop_surveyors (dealer_code, surveyor_name, surveyor_contact_number, surveyor_email) VALUES
 ('D', 'SONALI SHARMA', '9000000006', 'sonali@gmail.example'), ('D', 'FIRM PERSON', '9000000007', 'x@somefirm.example'), ('D', 'SHORT NAME', '9000000008', 'x@nic.example');
SELECT pg_temp.ok(pg_temp.pick('Sunil Sharma', NULL, 'New India') NOT IN ('sonali@gmail.example') AND pg_temp.pick('Sonali Sharma', '', 'New India') = 'sonali@gmail.example ?', 'no phone on the car: never sure');
SELECT pg_temp.ok(pg_temp.pick('', '9000000006', 'New India') = 'sonali@gmail.example ?', 'phone without a name: not sure');
SELECT pg_temp.ok(pg_temp.pick('Firm Person', '9000000007', 'New India') = 'x@somefirm.example ?', 'unknown company address: not sure');
SELECT pg_temp.ok(pg_temp.pick('Short Name', '9000000008', 'Nat Ins') = 'x@nic.example ?' AND pg_temp.pick('Short Name', '9000000008', 'New India') = 'none', 'short insurer domain is that insurer');
SELECT pg_temp.ok(pg_temp.pick('', '', 'New India') = 'none', 'no surveyor on the car');

-- automatic: cars -----------------------------------------------------------------------------------
UPDATE settings_insurance_companies SET claim_email = 'claims@insurer.example, hub@insurer.example' WHERE display_name = 'Generali Central';
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at, surveyor_name, surveyor_contact, insurance_company)
SELECT i, 'JC-MBTPLT-JP1-2627-0' || i || '01', 'RJ14MA0' || i, 'C' || i, 'JP1', 11, CASE WHEN i = 844 THEN 'cash' ELSE 'insurance' END, 'individual', now(),
       CASE WHEN i = 843 THEN 'Rohan Sharma' ELSE 'Karim' END, CASE WHEN i = 843 THEN '9000000002' ELSE '9000000001' END, CASE WHEN i = 843 THEN 'New India' ELSE 'Generali Central' END
  FROM generate_series(841, 848) i;
INSERT INTO bodyshop_settlements (repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount, do_amount)
SELECT i, 'JC-MBTPLT-JP1-2627-0' || i || '01', CASE WHEN i = 847 THEN NULL ELSE 'INV-' || i END, CASE WHEN i = 846 THEN current_date - 5 ELSE (now() AT TIME ZONE 'Asia/Kolkata')::date END, 1000, CASE WHEN i = 845 THEN 900 END
  FROM generate_series(841, 848) i;
ALTER TABLE bodyshop_settlements DISABLE TRIGGER USER;
UPDATE bodyshop_settlements SET updated_at = now() - interval '1 hour' WHERE repair_card_id BETWEEN 841 AND 848;
ALTER TABLE bodyshop_settlements ENABLE TRIGGER USER;
INSERT INTO bodyshop_repair_card_documents (repair_card_id, doc_key, storage_path, file_name, uploaded_at)
SELECT i, 'doc_invoice', 'p/' || i || '.pdf', 'i.pdf', now() - CASE WHEN i = 848 THEN interval '2 minutes' ELSE interval '30 minutes' END FROM generate_series(841, 848) i WHERE i <> 842;

SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_invoice_mail_due()), 'off until switched on');
UPDATE bodyshop_step_config SET surveyor_mail = jsonb_build_object('auto', true, 'auto_from', now() - interval '3 hours', 'cc', '["team@dealer.example"]'::jsonb, 'reply_to', 'team@dealer.example') WHERE id = 1;
SELECT pg_temp.ok((SELECT array_agg(card_id ORDER BY card_id) = '{841,843}' FROM bodyshop_invoice_mail_due()),
  'due: not without copy (842), cash (844), DO in (845), old invoice (846), no number (847), copy just uploaded (848)');
UPDATE bodyshop_step_config SET surveyor_mail = surveyor_mail || jsonb_build_object('auto_from', now() - interval '20 minutes') WHERE id = 1;
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_invoice_mail_due()), 'uploaded before the switch-on: left alone');
UPDATE bodyshop_step_config SET surveyor_mail = surveyor_mail || jsonb_build_object('auto_from', now() - interval '3 hours') WHERE id = 1;

CREATE TEMP TABLE claimed AS SELECT * FROM bodyshop_invoice_mail_claim() j;
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and((j->>'card_id')::int = 841 AND j->'to' = '["claims@insurer.example","hub@insurer.example","karim@generalicentral.example"]'
   AND j->'cc' = '["team@dealer.example"]' AND j#>>'{invoice,storage_path}' = 'p/841.pdf') FROM claimed), 'claimed: insurer and surveyor, with the invoice file');
SELECT pg_temp.ok((SELECT status = 'waiting' AND note LIKE 'No sure email%' FROM bodyshop_invoice_mail_auto WHERE repair_card_id = 843), 'no sure address: waits with a reason');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_invoice_mail_claim()), 'never claimed twice');
SELECT bodyshop_invoice_mail_finish(841, '{a@b.example}', '{}', 'S', 'B', '[]', 'Service down');
SELECT pg_temp.ok((SELECT status = 'failed' AND next_try_at > now() FROM bodyshop_invoice_mail_auto WHERE repair_card_id = 841)
  AND (SELECT count(*) = 0 FROM bodyshop_invoice_mail_claim()), 'failed: noted, tried later');
UPDATE bodyshop_invoice_mail_auto SET next_try_at = now() WHERE repair_card_id = 841;
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_invoice_mail_claim()), 'tried again');
SELECT bodyshop_invoice_mail_finish(841, '{a@b.example}', '{}', 'S', 'B', '[]');
SELECT pg_temp.ok((SELECT status = 'sent' FROM bodyshop_invoice_mail_auto WHERE repair_card_id = 841)
  AND (SELECT count(*) = 0 FROM bodyshop_invoice_mail_due() WHERE card_id = 841), 'sent once, never again');
SELECT pg_temp.ok((SELECT bodyshop_step_item_auto(c, 'reinspection_email') IS NULL FROM bodyshop_repair_cards c WHERE id = 841), 'the invoice mail does not tick the re-inspection mail');
UPDATE settings_bodyshop_surveyors SET surveyor_email = 'rs@gmail.example' WHERE surveyor_name = 'ROHAN SHARMA';
SELECT pg_temp.ok((SELECT to_emails = '{rs@gmail.example}' FROM bodyshop_invoice_mail_due() WHERE card_id = 843), 'address added in Settings: goes on the next run');

UPDATE bodyshop_step_config SET surveyor_mail = surveyor_mail || '{"test": {"card_id": 845, "to": "me@dealer.example"}}' WHERE id = 1;
CREATE TEMP TABLE trial AS SELECT * FROM bodyshop_invoice_mail_claim() j;
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(j->'to' = '["me@dealer.example"]' AND j->'cc' = '[]' AND (j->>'test')::boolean) FROM trial)
  AND (SELECT NOT surveyor_mail ? 'test' FROM bodyshop_step_config WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM bodyshop_invoice_mail_auto WHERE repair_card_id = 845), 'trial: one mail to the test address only, nothing recorded');

-- by hand and rights --------------------------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000841');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND r->>'insurer_email' LIKE 'claims@%' AND r->'cc' = '["team@dealer.example"]' FROM bodyshop_invoice_mail_defaults(841) r), 'button: addresses filled in');
SELECT pg_temp.good(bodyshop_invoice_mail_reserve(843), 'button takes the car');
SELECT pg_temp.good(bodyshop_invoice_mail_reserve(843), 'same person may try again');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_invoice_mail_due() WHERE card_id = 843), 'taken by hand: automatic leaves it');
UPDATE bodyshop_invoice_mail_auto SET updated_at = now() - interval '1 day' WHERE repair_card_id = 843;
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_invoice_mail_due() WHERE card_id = 843), 'also later, when the log was not saved');
INSERT INTO bodyshop_invoice_mail_auto (repair_card_id, status, attempts) VALUES (846, 'sending', 1);
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000841');
SELECT pg_temp.ok(bodyshop_invoice_mail_reserve(846)->>'error' LIKE '%being sent right now%', 'automatic is sending: button waits');
SELECT pg_temp.ok(bodyshop_invoice_mail_reserve(841)->>'error' LIKE '%just been sent%', 'window opened before the automatic mail: refused');
SELECT pg_temp.good(bodyshop_invoice_mail_reserve(841, now()), 'known mail: may be sent again on purpose');
SELECT pg_temp.good(bodyshop_log_surveyor_email(843, 'sent', '{x@y.example}', '{}', 'S', 'B', '[]', NULL, 'invoice_do'), 'button: logged');
SELECT pg_temp.good(bodyshop_log_surveyor_email(843, 'sent', '{x@y.example}', '{}', 'S', 'B', '[]'), 'old call without a kind');
SELECT pg_temp.ok((SELECT array_agg(kind ORDER BY id) = '{invoice_do,reinspection}' FROM bodyshop_surveyor_emails WHERE repair_card_id = 843), 'kinds kept apart');
SELECT pg_temp.ok(NOT (bodyshop_log_surveyor_email(843, 'sent', '{x@y.example}', '{}', 'S', 'B', '[]', NULL, 'spam')->>'ok')::boolean, 'unknown kind refused');
SELECT pg_temp.ok(NOT has_function_privilege('bodyshop_invoice_mail_claim(integer)', 'EXECUTE') AND NOT has_function_privilege('bodyshop_invoice_mail_finish(integer,text[],text[],text,text,jsonb,text)', 'EXECUTE')
  AND NOT has_function_privilege('bodyshop_invoice_mail_due()', 'EXECUTE') AND NOT has_function_privilege('bodyshop_invoice_mail_tick()', 'EXECUTE')
  AND NOT has_table_privilege('bodyshop_invoice_mail_auto', 'INSERT,UPDATE,DELETE'), 'users cannot run or change the automatic part');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_invoice_mail_due() WHERE card_id = 843), 'sent by hand: no automatic mail');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000842');
SELECT pg_temp.ok(NOT (bodyshop_invoice_mail_defaults(841)->>'ok')::boolean, 'view-only user cannot send');
SELECT pg_temp.ok(NOT (bodyshop_invoice_mail_reserve(842)->>'ok')::boolean, 'view-only user cannot take the car');
SELECT pg_temp.act_reset();
\o
SELECT count(*) || ' invoice mail checks passed' AS result FROM _results WHERE passed;
ROLLBACK;
