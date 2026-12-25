-- DBL-0302: claim intimation mail. Insurer address kept with the insurer, no double sending, history, permissions.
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

INSERT INTO public.users (id, role, full_name) VALUES
  ('85000000-0000-0000-0000-000000000001', 'staff', 'Asha Staff'), ('85000000-0000-0000-0000-000000000002', 'staff', 'No Access'),
  ('85000000-0000-0000-0000-000000000003', 'admin', 'Boss');
INSERT INTO public.test_permissions VALUES ('85000000-0000-0000-0000-000000000001', 'bodyshop_repair', true, true);
INSERT INTO public.employee_master (employee_code, employee_name, mobile_no) VALUES ('E851', 'Asha Staff', '9000000851');
INSERT INTO public.user_employee_links (user_id, employee_code) VALUES ('85000000-0000-0000-0000-000000000001', 'E851');
INSERT INTO public.settings_insurance_companies (display_name) VALUES ('Test Insurer'), ('Other Insurer');
INSERT INTO public.all_service_data (vehicle_registration_number, model, idv) VALUES ('RJ14DB0851', 'PUNCH', 500000);
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, customer_type, received_at, insurance_company, insurance_type)
VALUES (851, 'JC-MBTPLT-JP1-2627-085101', 'RJ14 DB0851', 'A', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'Test Insurer', 'Non-TMI'),
       (852, 'JC-MBTPLT-JP1-2627-085201', 'RJ14DB0852', 'B', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'test insurer', 'Non-TMI'),
       (853, 'JC-MBTPLT-JP1-2627-085301', 'RJ14DB0853', 'C', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'Test Insurer', 'TMI'),
       (854, 'JC-MBTPLT-JP1-2627-085401', 'RJ14DB0854', 'D', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'Unknown Co', 'Non-TMI'),
       (855, 'JC-MBTPLT-JP1-2627-085501', 'RJ14DB0855', 'E', 'JP1', 8, 'cash', 'individual', 'cash', now(), NULL, 'Non-TMI');
INSERT INTO public.bodyshop_repair_card_documents (repair_card_id, doc_key, storage_bucket, storage_path, file_name) VALUES
  (851, 'doc_claim_form', 'autodoc', 'x/cf.pdf', 'cf.pdf'), (851, 'doc_pan', 'autodoc', 'x/pan.pdf', 'pan.pdf');

-- address lists
SELECT pg_temp.ok(public.bodyshop_mail_list(' A@b.in; c@d.in, a@b.in ') = '{a@b.in,c@d.in}', 'address list: split, lower case, unique, in order');
SELECT pg_temp.ok(public.bodyshop_mail_list('') = '{}' AND public.bodyshop_mail_list('Service.techwheels.in') IS NULL, 'address without @ is refused, empty is an empty list');

-- workshop settings: manager only
SELECT pg_temp.be('85000000-0000-0000-0000-000000000002');
SELECT pg_temp.ok(public.bodyshop_save_workshop_settings('JP1', '{}')->>'ok' = 'false', 'workshop settings: others refused');
SELECT pg_temp.be('85000000-0000-0000-0000-000000000003');
SELECT pg_temp.ok(public.bodyshop_save_workshop_settings('JP1', '{"pincode":"3020"}')->>'ok' = 'false', 'workshop settings: bad pincode refused');
SELECT pg_temp.ok(public.bodyshop_save_workshop_settings('JP1', '{"workshop_name":"W","pincode":"302022","intimation_cc":"One@x.in, two@x.in"}')->>'ok' = 'true', 'workshop settings: manager saves');
SELECT pg_temp.ok((SELECT intimation_cc = '{one@x.in,two@x.in}' FROM public.bodyshop_workshop_settings WHERE branch = 'JP1'), 'default CC saved');

-- reading facts
SELECT pg_temp.be('85000000-0000-0000-0000-000000000002');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_get(851)->>'ok' = 'false', 'no access: refused');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_save(851, '{}', 'x@y.in', '')->>'ok' = 'false', 'no access: cannot save');
SELECT pg_temp.be('85000000-0000-0000-0000-000000000001');
CREATE TEMP TABLE f AS SELECT public.bodyshop_claim_intimation_get(851) j;
SELECT pg_temp.ok((SELECT j->'suggest'->>'idv' = '500000' AND j->'suggest'->>'make_model' = 'PUNCH' AND j->'suggest'->>'intimator_mobile' = '9000000851'
  AND j->'suggest'->>'intimator_name' = 'Asha Staff' FROM f), 'model, IDV and the sender are suggested');
SELECT pg_temp.ok((SELECT j->'workshop'->>'pincode' = '302022' AND j->'insurer'->>'email' IS NULL AND j->>'saved' IS NULL FROM f), 'workshop of the branch; no insurer address yet');
SELECT pg_temp.ok((SELECT (j->'documents') ? 'doc_claim_form' AND NOT (j->'documents') ? 'doc_pan' FROM f), 'only the documents the mail needs');

-- insurer address is kept with the insurer
SELECT pg_temp.ok(public.bodyshop_claim_intimation_save(851, '{"driver_name":"X"}', 'service.techwheels.in', '')->>'ok' = 'false', 'wrong insurer address refused');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_save(854, '{}', 'a@b.in', '')->>'ok' = 'false', 'insurer not in the list: address cannot be saved');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_save(851, '{"driver_name":"X"}', 'Claims@Insurer.in', 'one@x.in')->>'ok' = 'true', 'draft saved');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_get(852)->'insurer'->>'email' = 'claims@insurer.in', 'another car of the same insurer gets the address');
SELECT pg_temp.ok((SELECT claim_email IS NULL FROM public.settings_insurance_companies WHERE display_name = 'Test Insurer'), 'the automatic DO mail address is not touched');
SELECT pg_temp.ok((SELECT intimation_email IS NULL FROM public.settings_insurance_companies WHERE display_name = 'Other Insurer'), 'other insurers are not touched');
SELECT public.bodyshop_claim_intimation_save(852, '{}', '', '');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_get(851)->'insurer'->>'email' = 'claims@insurer.in', 'an empty box does not delete the address');
SELECT public.bodyshop_claim_intimation_save(852, '{}', 'new@insurer.in', '');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_get(851)->'insurer'->>'email' = 'new@insurer.in', 'changed address is used from now on');
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.audit_logs WHERE action = 'insurer_intimation_email_changed'), 'every change is in the audit log');

-- starting
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(853, 1, NULL, false)->>'ok' = 'false', 'nothing saved: cannot start');
SELECT public.bodyshop_claim_intimation_save(853, '{}', '', ''), public.bodyshop_claim_intimation_save(855, '{}', '', '');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(853, 1, NULL, true)->>'error' LIKE '%Non-TMI%', 'TMI car refused');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(855, 1, NULL, true)->>'error' LIKE '%Non-TMI%', 'cash car refused');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(851, 9, NULL, false)->>'error' LIKE 'Somebody changed%', 'details changed meanwhile: refused');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(851, 1, NULL, false)->>'ok' = 'true', 'first start');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(851, 1, NULL, true)->>'ok' = 'false', 'second click while sending: refused, even with confirm');

-- a failed try can be repeated, a sent one only with confirm
SELECT public.bodyshop_claim_intimation_finish(851, '85000000-0000-0000-0000-000000000001', 'failed', '{a@b.in}', '{}', 'S', 'T', '[]', 'login refused');
SELECT pg_temp.ok((SELECT claim_intimated_at IS NULL FROM bodyshop_repair_cards WHERE id = 851), 'failed: car is not marked as intimated');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(851, 1, NULL, false)->>'ok' = 'true', 'after a failure: can start again');
SELECT public.bodyshop_claim_intimation_finish(851, '85000000-0000-0000-0000-000000000001', 'sent', '{a@b.in}', '{c@d.in}', 'S', 'T', '[]', NULL, '<m1>');
SELECT pg_temp.ok((SELECT claim_intimated_at IS NOT NULL FROM bodyshop_repair_cards WHERE id = 851), 'sent: claim intimated time is recorded');
SELECT pg_temp.ok((SELECT array_agg(status ORDER BY id) = '{failed,sent}' FROM public.bodyshop_surveyor_emails WHERE repair_card_id = 851 AND kind = 'claim_intimation'), 'both tries are in the history');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(851, 1, NULL, true)->>'error' LIKE '%just been sent%', 'an old window cannot send a second mail');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(851, 1, (SELECT sent_at FROM public.bodyshop_claim_intimations WHERE repair_card_id = 851), false)->>'needs_confirm' = 'true', 'sent before: needs confirm');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(851, 1, (SELECT sent_at FROM public.bodyshop_claim_intimations WHERE repair_card_id = 851), true)->>'ok' = 'true', 'corrected mail with confirm');

-- a try that never reported back
UPDATE public.bodyshop_claim_intimations SET status = 'sending', state_at = now() - interval '11 minutes', sent_at = NULL WHERE repair_card_id = 852;
SELECT pg_temp.ok(public.bodyshop_claim_intimation_get(852)->'saved'->>'status' = 'unsure', 'stuck sending shows as unsure');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(852, 2, NULL, false)->>'needs_confirm' = 'true', 'unsure: needs confirm');

-- intimated by hand before
UPDATE public.bodyshop_claim_intimations SET status = 'draft' WHERE repair_card_id = 852;
UPDATE bodyshop_repair_cards SET claim_intimated_at = '2026-12-01 10:00+05:30' WHERE id = 852;
SELECT pg_temp.ok(public.bodyshop_claim_intimation_start(852, 2, NULL, false)->>'needs_confirm' = 'true', 'already intimated by hand: needs confirm');
SELECT public.bodyshop_claim_intimation_finish(852, '85000000-0000-0000-0000-000000000001', 'sent', '{a@b.in}', '{}', 'S', 'T', '[]');
SELECT pg_temp.ok((SELECT claim_intimated_at = '2026-12-01 10:00+05:30' FROM bodyshop_repair_cards WHERE id = 852), 'a time typed by hand is kept');

-- reading never touches typed details
SELECT public.bodyshop_claim_intimation_save_reading(851, '{"fields":{"driver_name":"Y"}}');
SELECT pg_temp.ok((SELECT details->>'driver_name' = 'X' AND reading->'fields'->>'driver_name' = 'Y' FROM public.bodyshop_claim_intimations WHERE repair_card_id = 851), 'reading kept apart from typed details');

-- trial is taken once
UPDATE public.bodyshop_step_config SET surveyor_mail = surveyor_mail || '{"intimation_test":{"card_id":851}}';
SELECT pg_temp.ok(public.bodyshop_claim_intimation_take_test()->'facts'->'card'->>'id' = '851', 'trial taken');
SELECT pg_temp.ok(public.bodyshop_claim_intimation_take_test() IS NULL, 'only once');

-- grants
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_claim_intimation_finish(integer, uuid, text, text[], text[], text, text, jsonb, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.bodyshop_claim_intimation_facts(integer, uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.bodyshop_claim_intimation_take_test()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.bodyshop_claim_intimation_save_reading(integer, jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.bodyshop_claim_intimation_get(integer)', 'EXECUTE'), 'app users cannot record a mail as sent');
SELECT pg_temp.ok(NOT has_table_privilege('authenticated', 'public.bodyshop_claim_intimations', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.bodyshop_workshop_settings', 'UPDATE'), 'tables are read only for the app');

\o
SELECT count(*) AS claim_intimation_checks_passed FROM _results WHERE passed;
ROLLBACK;
