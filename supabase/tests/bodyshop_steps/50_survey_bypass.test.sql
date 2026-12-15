-- DBL-0235: admin bypass of the customer's app approval of the approval copy.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE TEMP TABLE _results (n serial, name text, passed boolean);
GRANT INSERT, SELECT ON _results TO authenticated;
GRANT USAGE ON SEQUENCE _results_n_seq TO authenticated;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', 'x@test')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_reset() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'postgres', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $$;
-- true when the statement is refused with the bypass guard's message
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN sqlerrm LIKE 'Only an admin can bypass%';
END $$;
CREATE OR REPLACE FUNCTION pg_temp.bypass(p_uid uuid, p_card integer, p_reason text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.act_as(p_uid);
  r := public.bodyshop_admin_bypass_customer_survey_approval(p_card, p_reason);
  PERFORM pg_temp.act_reset();
  RETURN r;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused_any(p_sql text) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN EXECUTE p_sql; RETURN false;
EXCEPTION WHEN insufficient_privilege THEN RETURN sqlerrm LIKE 'Only the customer%'; END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.ok(boolean, text), pg_temp.refused(text), pg_temp.refused_any(text) TO authenticated;

INSERT INTO public.users (id, role, is_active, full_name) VALUES
  ('00000000-0000-0000-0000-00000000ad01', 'admin', true, 'Test Admin'),
  ('00000000-0000-0000-0000-00000000ad02', 'staff', true, 'Test Advisor'),
  ('00000000-0000-0000-0000-00000000ad03', 'admin', false, 'Old Admin');
INSERT INTO public.test_permissions VALUES ('00000000-0000-0000-0000-00000000ad02', 'bodyshop_repair', true, true);

INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_type, branch, current_stage, operational_stage, overall_status,
  payment_type, survey_date, survey_status, customer_survey_approval_status, doc_survey_approval)
VALUES (9350, 'JC-TEST-BYPASS-00000000001', 'RJ14ZZ9350', 'individual', 'JP1', 9, 9, 'active', 'insurance', current_date, 'approved', 'pending', false),
       (9351, 'JC-TEST-BYPASS-00000000002', 'RJ14ZZ9351', 'individual', 'JP1', 9, 9, 'active', 'insurance', current_date, 'approved', NULL, false);
INSERT INTO public.bodyshop_repair_card_documents (repair_card_id, doc_key, file_name, storage_bucket, storage_path)
VALUES (9350, 'doc_survey_approval', 'approval.jpeg', 'b', 'p/approval.jpeg');

-- who may bypass
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad02', 9350, 'customer not answering'))->>'ok' = 'false', 'a non-admin cannot bypass');
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad03', 9350, 'customer not answering'))->>'ok' = 'false', 'an inactive admin cannot bypass');
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad01', 9350, 'no'))->>'ok' = 'false', 'a reason is required');
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad01', 9351, 'customer not answering'))->>'ok' = 'false', 'needs an uploaded approval copy');
SELECT pg_temp.ok((SELECT customer_survey_approval_status = 'pending' AND customer_survey_bypassed_at IS NULL FROM bodyshop_repair_cards WHERE id = 9350), 'refusals change nothing');

-- staff cannot fake a bypass record by updating the row directly
SELECT pg_temp.act_as('00000000-0000-0000-0000-00000000ad02');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE public.bodyshop_repair_cards SET customer_survey_bypassed_at = now(), customer_survey_bypass_reason = 'fake' WHERE id = 9350$$), 'staff cannot fill the bypass columns directly');
SELECT pg_temp.act_reset();

-- the admin bypass
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad01', 9350, '  customer not answering the app  '))->>'ok' = 'true', 'an admin can bypass');
SELECT pg_temp.ok((SELECT customer_survey_approval_status = 'approved' AND doc_survey_approval AND customer_survey_decided_at IS NOT NULL
   AND customer_survey_bypassed_at IS NOT NULL AND customer_survey_bypassed_by = '00000000-0000-0000-0000-00000000ad01'
   AND customer_survey_bypassed_by_name = 'Test Admin' AND customer_survey_bypass_reason = 'customer not answering the app'
   FROM bodyshop_repair_cards WHERE id = 9350), 'approval marked done, with who / when / why');
SELECT pg_temp.ok(public.bodyshop_step_item_auto(k, 'approval_copy'), 'step 4 "Approval copy uploaded" ticks') FROM bodyshop_repair_cards k WHERE id = 9350;
SELECT pg_temp.ok((SELECT count(*) = 1 FROM customer_portal_approval_history WHERE repair_card_id = 9350 AND event_type = 'admin_bypassed'
   AND customer_decision = 'approved' AND customer_reason IS NULL AND metadata->>'reason' = 'customer not answering the app'), 'customer history says the workshop approved it, reason kept internal');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM customer_portal_approval_history WHERE repair_card_id = 9350 AND event_type = 'customer_approved'), 'never logged as the customer''s own approval');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_repair_card_stage_history WHERE repair_card_id = 9350 AND source = 'admin_bypass_customer_survey_approval'
   AND reason LIKE 'Customer app approval bypassed by Test Admin: customer not answering the app' AND actor = '00000000-0000-0000-0000-00000000ad01'), 'audit row written');
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad01', 9350, 'again please'))->>'error' = 'Already bypassed by an admin.', 'a second bypass is refused');
SELECT pg_temp.ok(current_setting('bodyshop.survey_admin_bypass', true) IS DISTINCT FROM '1', 'the bypass flag does not leak into the rest of the transaction');

-- DBL-0236: staff cannot erase or change the bypass record while it stays approved
SELECT pg_temp.act_as('00000000-0000-0000-0000-00000000ad02');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE public.bodyshop_repair_cards SET customer_survey_bypassed_at = NULL, customer_survey_bypassed_by = NULL, customer_survey_bypassed_by_name = NULL, customer_survey_bypass_reason = NULL WHERE id = 9350$$), 'staff cannot erase the bypass record');
SELECT pg_temp.ok(pg_temp.refused($$UPDATE public.bodyshop_repair_cards SET customer_survey_bypass_reason = NULL WHERE id = 9350$$), 'staff cannot clear just the reason');
SELECT pg_temp.act_reset();

-- other edits keep the bypass; a new approval copy / send again clears it
UPDATE public.bodyshop_repair_cards SET survey_hold_reason = 'x' WHERE id = 9350;
SELECT pg_temp.ok((SELECT customer_survey_bypassed_at IS NOT NULL FROM bodyshop_repair_cards WHERE id = 9350), 'unrelated edits keep the bypass');
SELECT pg_temp.act_as('00000000-0000-0000-0000-00000000ad02');
UPDATE public.bodyshop_repair_cards SET customer_survey_approval_status = 'pending', customer_survey_decided_at = NULL, doc_survey_approval = false WHERE id = 9350;
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT customer_survey_approval_status = 'pending' AND customer_survey_bypassed_at IS NULL AND customer_survey_bypassed_by IS NULL
   AND customer_survey_bypassed_by_name IS NULL AND customer_survey_bypass_reason IS NULL FROM bodyshop_repair_cards WHERE id = 9350), 'sending again clears the bypass');

-- customer decisions are logged as before
UPDATE public.bodyshop_repair_cards SET customer_survey_approval_status = 'rejected', customer_survey_rejection_reason = 'too high' WHERE id = 9350;
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM customer_portal_approval_history WHERE repair_card_id = 9350 AND event_type = 'customer_rejected' AND customer_reason = 'too high'), 'customer reject still logged as before');
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad01', 9350, 'customer agreed on the phone'))->>'ok' = 'true', 'an admin can bypass after a reject');
SELECT pg_temp.ok((SELECT customer_survey_rejection_reason IS NULL FROM bodyshop_repair_cards WHERE id = 9350), 'bypass clears the old reject remark');

-- stage advance follows the customer's own approval rule (floor set, survey done, stage <= 9)
INSERT INTO public.bodyshop_repair_card_documents (repair_card_id, doc_key, file_name) VALUES (9351, 'doc_survey_approval', 'a.pdf');
UPDATE public.bodyshop_repair_cards SET bodyshop_floor = 'Floor 2', customer_survey_approval_status = 'pending' WHERE id = 9351;
SELECT pg_temp.ok((pg_temp.bypass('00000000-0000-0000-0000-00000000ad01', 9351, 'customer not answering'))->>'advanced_to_stage' = '10', 'stage moves on like a customer approval');
SELECT pg_temp.ok((SELECT current_stage = 10 FROM bodyshop_repair_cards WHERE id = 9351), 'card at stage 10');

-- DBL-0236: only the customer's RPC or the admin's bypass can approve; staff writing it directly is refused
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_type, branch, current_stage, operational_stage, overall_status, customer_survey_approval_status, doc_survey_approval)
VALUES (9352, 'JC-TEST-BYPASS-00000000003', 'RJ14ZZ9352', 'individual', 'JP1', 9, 9, 'active', 'pending', false);
SELECT pg_temp.act_as('00000000-0000-0000-0000-00000000ad02');
SELECT pg_temp.ok(pg_temp.refused_any($$UPDATE public.bodyshop_repair_cards SET customer_survey_approval_status = 'approved' WHERE id = 9352$$), 'staff cannot set approved directly');
SELECT pg_temp.ok(pg_temp.refused_any($$UPDATE public.bodyshop_repair_cards SET doc_survey_approval = true WHERE id = 9352$$), 'staff cannot tick the customer approval directly');
UPDATE public.bodyshop_repair_cards SET survey_hold_reason = 'y', customer_survey_approval_status = 'pending' WHERE id = 9352;
SELECT pg_temp.ok(true, 'staff can still save other fields and set pending');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-0000-0000-00000000ad01');
SELECT pg_temp.ok(pg_temp.refused_any($$UPDATE public.bodyshop_repair_cards SET customer_survey_approval_status = 'approved' WHERE id = 9352$$), 'an admin also has to use the bypass button');
SELECT pg_temp.act_reset();
UPDATE public.bodyshop_repair_cards SET customer_survey_approval_status = 'approved', doc_survey_approval = true WHERE id = 9352;
SELECT pg_temp.ok((SELECT customer_survey_approval_status = 'approved' FROM bodyshop_repair_cards WHERE id = 9352), 'the owner role (customer RPC, security definer) can still approve');

\o
SELECT count(*) AS survey_bypass_checks_passed FROM _results WHERE passed;
ROLLBACK;
