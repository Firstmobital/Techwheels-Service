-- DBL-0303: the document stage (old stage 5) also needs the policy type; cars already past it are not moved back.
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
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, operational_stage, payment_type, customer_group, customer_type, received_at,
  doc_claim_form, doc_rc, doc_insurance, doc_dl, doc_aadhaar, doc_pan, doc_rc_back, doc_dl_back, doc_aadhaar_back, insurance_company, insurance_policy_no, insurance_valid_date)
VALUES (861, 'JC-MBTPLT-JP1-2627-086101', 'RJ14DB0861', 'IND', 'JP1', 5, 5, 'insurance', 'individual', 'individual', now(), true, true, true, true, true, true, true, true, true, 'GO DIGIT', 'P-1', current_date),
       (862, 'JC-MBTPLT-JP1-2627-086201', 'RJ14DB0862', 'PAST', 'JP1', 11, 11, 'insurance', 'individual', 'individual', now(), true, true, true, true, true, true, false, false, false, NULL, NULL, NULL),
       (863, 'JC-MBTPLT-JP1-2627-086301', 'RJ14DB0863', 'CASH', 'JP1', 5, 5, 'cash', 'individual', 'cash', now(), false, false, false, false, false, false, false, false, false, NULL, NULL, NULL);

SELECT pg_temp.ok(pg_temp.s5(861) IS FALSE, 'everything but the policy type: not done (false, not null)');
UPDATE bodyshop_repair_cards SET insurance_type = 'TMI' WHERE id = 861;
SELECT pg_temp.ok(pg_temp.s5(861), 'TMI: done');
UPDATE bodyshop_repair_cards SET insurance_type = 'Non-TMI' WHERE id = 861;
SELECT pg_temp.ok(pg_temp.s5(861), 'Non-TMI: done');
UPDATE bodyshop_repair_cards SET insurance_policy_no = '' WHERE id = 861;
SELECT pg_temp.ok(NOT pg_temp.s5(861), 'policy type does not replace the other details');
INSERT INTO public.bodyshop_docs_rule_v2_exempt (repair_card_id) VALUES (862);
SELECT pg_temp.ok(NOT pg_temp.s5(862), 'the older exempt list alone does not cover the policy type');
INSERT INTO public.bodyshop_policy_type_exempt (repair_card_id) VALUES (862);
SELECT pg_temp.ok(pg_temp.s5(862), 'a car past stage 5 when applied is not moved back');
SELECT pg_temp.ok(pg_temp.s5(863), 'cash needs no policy type');
SELECT pg_temp.ok(NOT has_table_privilege('authenticated', 'public.bodyshop_policy_type_exempt', 'INSERT'), 'exempt list: app may read only');

\o
SELECT count(*) AS policy_type_checks_passed FROM _results WHERE passed;
ROLLBACK;
