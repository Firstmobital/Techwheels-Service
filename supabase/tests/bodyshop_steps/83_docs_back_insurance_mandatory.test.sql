-- DBL-0275: the document stage (old stage 5) needs RC / DL / Aadhaar back sides and the insurance details
-- for insurance cars, but never moves back a car already past stage 5. Cash / FOC and waived cards unchanged.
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
CREATE OR REPLACE FUNCTION pg_temp.s5(p_id integer) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.bodyshop_v2_stage_done(5, c, true, 1, false) FROM public.bodyshop_repair_cards c WHERE c.id = p_id
$$;

-- 831 individual, everything old filled, nothing new; at stage 5
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, operational_stage, payment_type, customer_group, customer_type, received_at,
  doc_claim_form, doc_rc, doc_insurance, doc_dl, doc_aadhaar, doc_pan)
VALUES (831, 'JC-MBTPLT-JP1-2627-083101', 'RJ14DB0831', 'IND', 'JP1', 5, 5, 'insurance', 'individual', 'individual', now(), true, true, true, true, true, true),
       (832, 'JC-MBTPLT-JP1-2627-083201', 'RJ14DB0832', 'FIRM', 'JP1', 5, 5, 'insurance', 'firm', 'firm', now(), true, true, true, true, true, true),
       (833, 'JC-MBTPLT-JP1-2627-083301', 'RJ14DB0833', 'CASH', 'JP1', 5, 5, 'cash', 'individual', 'cash', now(), false, false, false, false, false, false),
       (834, 'JC-MBTPLT-JP1-2627-083401', 'RJ14DB0834', 'PAST', 'JP1', 11, 11, 'insurance', 'individual', 'individual', now(), true, true, true, true, true, true),
       (835, 'JC-MBTPLT-JP1-2627-083501', 'RJ14DB0835', 'NEW', 'JP1', 1, NULL, 'insurance', 'individual', 'individual', now(), true, true, true, true, true, true);
UPDATE bodyshop_repair_cards SET doc_gst = true, doc_company_pan = true, doc_bank_detail = true WHERE id = 832;
-- the policy type became mandatory later (DBL-0303, test 86): filled in here so this test stays about DBL-0275
UPDATE bodyshop_repair_cards SET insurance_type = 'TMI' WHERE id BETWEEN 831 AND 835;

INSERT INTO public.bodyshop_docs_rule_v2_exempt (repair_card_id, stage_at_deploy) VALUES (834, 11);
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'individual: old documents alone no longer pass stage 5');
SELECT pg_temp.ok(NOT pg_temp.s5(832), 'firm: old documents alone no longer pass stage 5');
SELECT pg_temp.ok(pg_temp.s5(833), 'cash: still no documents needed');
SELECT pg_temp.ok(pg_temp.s5(834), 'a car on the exempt list (past stage 5 at deploy) is not moved back');
UPDATE bodyshop_repair_cards SET operational_stage = 1 WHERE id = 834;
SELECT pg_temp.ok(pg_temp.s5(834), 'exempt car stays exempt even if its stored stage is reset (restore / apply with NULL)');
UPDATE bodyshop_repair_cards SET operational_stage = 11 WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'a client-set high stage does not skip the check');
UPDATE bodyshop_repair_cards SET operational_stage = 5 WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(835), 'a new card (stage 1, no operational stage yet) needs the new items');

UPDATE bodyshop_repair_cards SET doc_rc_back = true, doc_dl_back = true, doc_aadhaar_back = true WHERE id IN (831, 832, 835);
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'back sides alone are not enough: insurance details needed');
UPDATE bodyshop_repair_cards SET insurance_company = 'GO DIGIT', insurance_policy_no = 'P-1', insurance_valid_date = current_date + 100 WHERE id IN (831, 832, 835);
SELECT pg_temp.ok(pg_temp.s5(831) AND pg_temp.s5(832) AND pg_temp.s5(835), 'all filled: stage 5 done (individual, firm, new)');

UPDATE bodyshop_repair_cards SET doc_aadhaar_back = false WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'Aadhaar (back) missing blocks');
UPDATE bodyshop_repair_cards SET doc_aadhaar_back = true, doc_rc_back = false WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'RC (back) missing blocks');
UPDATE bodyshop_repair_cards SET doc_rc_back = true, doc_dl_back = false WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'DL (back) missing blocks');
UPDATE bodyshop_repair_cards SET doc_dl_back = true, insurance_policy_no = '  ' WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'blank policy no. blocks');
UPDATE bodyshop_repair_cards SET insurance_policy_no = 'P-1', insurance_valid_date = NULL WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'missing policy valid till blocks');
UPDATE bodyshop_repair_cards SET insurance_valid_date = current_date, insurance_company = '' WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'missing insurance company blocks');
UPDATE bodyshop_repair_cards SET insurance_company = 'GO DIGIT', doc_pan = false WHERE id = 831;
SELECT pg_temp.ok(NOT pg_temp.s5(831), 'PAN still needed');
UPDATE bodyshop_repair_cards SET doc_pan = true WHERE id = 831;
SELECT pg_temp.ok(pg_temp.s5(831), 'back to complete');

-- the past-stage exemption covers only the new items: a front document missing still blocks
UPDATE bodyshop_repair_cards SET doc_rc = false WHERE id = 834;
SELECT pg_temp.ok(NOT pg_temp.s5(834), 'past stage 5: a missing old document still blocks');

-- waived cards unchanged
UPDATE bodyshop_repair_cards SET pre_billing_stages_waived_at = now(), doc_rc = false WHERE id = 835;
SELECT pg_temp.ok(pg_temp.s5(835), 'waived card passes as before');

-- the list cannot be written by the app
SELECT pg_temp.ok(NOT has_table_privilege('authenticated', 'public.bodyshop_docs_rule_v2_exempt', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.bodyshop_docs_rule_v2_exempt', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.bodyshop_docs_rule_v2_exempt', 'SELECT')
  AND has_table_privilege('authenticated', 'public.bodyshop_docs_rule_v2_exempt', 'SELECT'), 'exempt list: app may read only');

\o
SELECT count(*) AS docs_back_insurance_checks_passed FROM _results WHERE passed;
ROLLBACK;
