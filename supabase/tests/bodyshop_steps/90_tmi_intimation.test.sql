-- DBL-0311: TMI claim intimation by the AI employee. Which cars, one at a time, never twice, number on the car, staff help.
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
CREATE OR REPLACE FUNCTION pg_temp.st(p integer) RETURNS text LANGUAGE sql AS $$ SELECT status FROM public.bodyshop_tmi_intimations WHERE repair_card_id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.good(p jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('accident_date', to_char(now() - interval '3 days', 'YYYY-MM-DD'), 'accident_time', '18:30', 'state', 'RAJASTHAN', 'city', 'JAIPUR',
    'pincode', '302029', 'place', 'TEST PULIA', 'description', 'Front vehicle braked and our car touched it', 'driver_name', 'TEST DRIVER',
    'damage', '["front","rear"]'::jsonb, 'loss', 'partial', 'third_party', 'no') || p
$$;

INSERT INTO public.users (id, role, full_name) VALUES ('90000000-0000-0000-0000-000000000001', 'staff', 'Asha'), ('90000000-0000-0000-0000-000000000002', 'staff', 'No Access');
INSERT INTO public.test_permissions VALUES ('90000000-0000-0000-0000-000000000001', 'bodyshop_repair', true, true);
INSERT INTO public.ai_control_agent_registry (id) VALUES ('90000000-0000-0000-0000-0000000000aa');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, customer_type, received_at, insurance_company, insurance_type, insurance_policy_no, insurance_valid_date)
VALUES (9701, 'JC-MBTPLT-JP1-2627-970101', 'RJ14 DB9701', 'A', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'X', 'TMI', 'P901', current_date + 100),
       (9702, 'JC-MBTPLT-JP1-2627-970201', 'RJ14DB9702', 'B', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'X', 'TMI', 'P902', current_date + 100),
       (9703, 'JC-MBTPLT-JP1-2627-970301', 'RJ14DB9703', 'C', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'X', 'Non-TMI', 'P903', current_date + 100),
       (9704, 'JC-MBTPLT-JP1-2627-970401', 'RJ14DB9704', 'D', 'JP1', 8, 'insurance', 'individual', 'individual', now(), 'X', 'TMI', 'P904', current_date + 100);
INSERT INTO public.bodyshop_repair_card_documents (repair_card_id, doc_key, storage_bucket, storage_path, file_name)
SELECT x, 'doc_claim_form', 'autodoc', 'x/cf.pdf', 'cf.pdf' FROM unnest(ARRAY[9701, 9702, 9703]) x;
UPDATE public.bodyshop_repair_cards SET step = 3 WHERE id BETWEEN 9701 AND 9704;
SELECT pg_temp.ok((SELECT count(*) FROM bodyshop_repair_cards WHERE id BETWEEN 9701 AND 9704 AND step = 3) = 4, 'test cars are in step 3');

-- rules
SELECT pg_temp.ok(public.bodyshop_tmi_problems(pg_temp.good()) = '{}', 'complete details have no problem');
SELECT pg_temp.ok(cardinality(public.bodyshop_tmi_problems('{}')) >= 10, 'empty details: everything is asked');
SELECT pg_temp.ok(cardinality(public.bodyshop_tmi_problems(pg_temp.good(x.d))) = 1, 'one problem: ' || x.d::text) FROM (VALUES
  ('{"accident_date":"2026-02-31"}'::jsonb), ('{"accident_time":"6:30"}'), ('{"pincode":"30202"}'), ('{"place":"PULIA 12"}'), ('{"description":"hit, badly by a truck"}'),
  ('{"damage":[]}'), ('{"damage":["left"]}'), ('{"third_party":""}'), ('{"third_party":"yes"}'), ('{"loss":"theft"}'), ('{"accident_date":"2099-01-01"}'), ('{"driver_name":null}')) x(d);
SELECT pg_temp.ok(cardinality(public.bodyshop_tmi_problems(pg_temp.good(), current_date - 30)) = 1, 'accident after the policy ended');

-- off: nothing happens
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.bodyshop_tmi_intimations), 'switched off: no car is taken');
UPDATE public.bodyshop_tmi_settings SET enabled = true, agent_id = '90000000-0000-0000-0000-0000000000aa',
  branches = '{"jp1":{"workshop":"1","contact":"9000000001","email":"a@b.in","intimator_name":"TEST","intimator_mobile":"9000000002"}}';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok((SELECT array_agg(repair_card_id ORDER BY 1) FROM public.bodyshop_tmi_intimations) = '{9701,9702}', 'only TMI cars in step 3 with a claim form');

-- reading: 9701 complete, 9702 unclear
UPDATE public.bodyshop_tmi_intimations SET state_at = now() - interval '1 minute' WHERE repair_card_id = 9701;
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_take()->>'card_id' = '9701', 'oldest first');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_take()->>'card_id' = '9702' AND public.bodyshop_tmi_intimation_take() IS NULL, 'each car is taken once');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save_read(9701, 'other', pg_temp.good(), '{}', '{}') IS NULL, 'reading of another file is not used');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save_read(9701, public.bodyshop_tmi_claim_doc(9701), pg_temp.good(), '{}', '{}') = 'ready', 'clear form is ready');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save_read(9702, public.bodyshop_tmi_claim_doc(9702), pg_temp.good(), '{"The two readings differ."}', '{}') = 'needs_staff', 'a doubt stops the car');

-- filing 9701
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9701) = 'filing' AND pg_temp.st(9702) = 'needs_staff' AND (SELECT count(*) FROM public.ai_os_tasks) = 1, 'one task for the ready car');
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok((SELECT count(*) FROM public.ai_os_tasks) = 1, 'no second task');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_job(9701, (SELECT id FROM public.ai_os_tasks))->>'reg_number' = 'RJ14DB9701', 'the task gets the car');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_job(9701, gen_random_uuid())->>'ok' = 'false' AND public.bodyshop_tmi_intimation_job(9702, (SELECT id FROM public.ai_os_tasks))->>'ok' = 'false', 'another task or car gets nothing');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_finish(9701, (SELECT id FROM public.ai_os_tasks), 'filed', 'HCGTMINCLM009701', NULL)->>'saved' = 'true', 'number is saved');
SELECT pg_temp.ok((SELECT claim_intimation_no = 'HCGTMINCLM009701' AND claim_intimated_at IS NOT NULL FROM bodyshop_repair_cards WHERE id = 9701) AND pg_temp.st(9701) = 'filed', 'claim no. and time are on the car');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_finish(9701, (SELECT id FROM public.ai_os_tasks), 'filed', 'HCGTMINCLM000999', NULL)->>'ok' = 'false', 'finished once');
UPDATE public.ai_os_tasks SET status = 'completed';

-- staff
SELECT pg_temp.be('90000000-0000-0000-0000-000000000002');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save(9702, pg_temp.good())->>'ok' = 'false' AND public.bodyshop_tmi_intimation_get(9702)->>'ok' = 'false', 'others: no');
SELECT pg_temp.be('90000000-0000-0000-0000-000000000001');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_get(9702)->'problems'->>0 = 'The two readings differ.', 'staff see why');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save(9702, pg_temp.good('{"place":""}'))->>'error' LIKE 'Place%', 'incomplete details are refused');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save(9703, pg_temp.good())->>'ok' = 'false', 'Non-TMI is refused');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save(9702, pg_temp.good())->>'ok' = 'true' AND pg_temp.st(9702) = 'ready', 'corrected details make it ready');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save(9704, pg_temp.good())->>'ok' = 'true' AND pg_temp.st(9704) = 'ready', 'staff can type everything without a form');

-- sign-in needed: waits, then goes on
UPDATE public.bodyshop_tmi_intimations SET state_at = now() - interval '1 hour' WHERE repair_card_id = 9702;
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_finish(9702, (SELECT task_id FROM public.bodyshop_tmi_intimations WHERE repair_card_id = 9702), 'login', NULL, NULL)->>'outcome' = 'login' AND pg_temp.st(9702) = 'ready', 'login: car stays ready');
UPDATE public.ai_os_tasks SET status = 'completed';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'ready' AND pg_temp.st(9704) = 'ready', 'nothing is tried until a person signed in');
INSERT INTO public.ai_os_browser_sessions (agent_id, url, updated_at) VALUES ('90000000-0000-0000-0000-0000000000aa', 'https://portal.example/', now() + interval '1 minute');
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'ready', 'login page is not signed in');
UPDATE public.ai_os_browser_sessions SET url = 'https://portal.example/TMIBASLAPP/#/dashboard', controller = 'human';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'ready' AND (public.bodyshop_tmi_intimation_get(9702)->>'browser_taken')::boolean, 'a person still has the browser: waits');
UPDATE public.ai_os_browser_sessions SET controller = 'agent';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok((SELECT count(*) FROM public.bodyshop_tmi_intimations WHERE status = 'filing') = 1, 'signed in: goes on, one car at a time');

-- a task that died after Submit was started
UPDATE public.bodyshop_tmi_intimations SET status = 'ready', state_at = now() + interval '1 day' WHERE repair_card_id = 9704;
UPDATE public.bodyshop_tmi_intimations SET status = 'filing', task_id = (SELECT id FROM public.ai_os_tasks WHERE input->>'tmi_card_id' = '9702' LIMIT 1), state_at = now() - interval '5 minutes' WHERE repair_card_id = 9702;
INSERT INTO public.ai_os_txn_ledger (subject, kind) VALUES ('tmi-card:9702', 'claim_notification');
UPDATE public.ai_os_tasks SET status = 'failed';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'unsure', 'after Submit nobody files again by itself');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save(9702, pg_temp.good())->>'ok' = 'false', 'unsure: staff must check the portal');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save(9702, pg_temp.good(), true)->>'ok' = 'true', 'checked: may be filed again');
SELECT pg_temp.ok((SELECT status FROM public.ai_os_txn_ledger) = 'cleared', 'the block on a second Submit is lifted');
-- a hand-typed number ends it
UPDATE public.bodyshop_repair_cards SET claim_intimation_no = 'BYHAND1' WHERE id = 9702;
UPDATE public.ai_os_tasks SET status = 'completed';
UPDATE public.bodyshop_tmi_intimations SET status = 'needs_staff' WHERE repair_card_id = 9704;
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'ready' AND NOT EXISTS (SELECT 1 FROM public.bodyshop_tmi_intimations WHERE status = 'filing'), 'a car with a number is not filed');

-- a filing that stopped before Submit goes to staff, also when the caller gives a bad number
UPDATE public.bodyshop_tmi_intimations SET status = 'filing', task_id = NULL WHERE repair_card_id = 9704;
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_finish(9704, NULL, 'filed', 'done', NULL)->>'outcome' = 'unsure', 'something that is no number is not a claim no.');

-- the insurer's number replaces the portal's
SELECT pg_temp.ok(public.insurance_recon_claim_intimation_is_placeholder('HCGTMINCLM009701') AND NOT public.insurance_recon_claim_intimation_is_placeholder('C230012345678'), 'portal no. counts as not known yet');
INSERT INTO public.bodyshop_claim_intimation_import_rows (id, job_card_no, ic_claim_number) VALUES (1, 'JC-MBTPLT-JP1-2627-970101', 'C230012345678'), (2, 'JC-MBTPLT-JP1-2627-970201', 'C230012345679');
SELECT public.bodyshop_claim_intimation_import_process_row(1), public.bodyshop_claim_intimation_import_process_row(2);
SELECT pg_temp.ok((SELECT claim_intimation_no FROM bodyshop_repair_cards WHERE id = 9701) = 'C230012345678' AND (SELECT claim_intimation_no FROM bodyshop_repair_cards WHERE id = 9702) = 'BYHAND1', 'import replaces only the portal no.');

SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_tmi_intimation_finish(integer,uuid,text,text,text)', 'EXECUTE')
  AND NOT has_table_privilege('authenticated', 'public.bodyshop_tmi_intimations', 'SELECT') AND NOT has_function_privilege('anon', 'public.bodyshop_tmi_intimation_get(integer)', 'EXECUTE'), 'permissions');
-- the AI employee reads the papers itself (DBL-0312); a trial goes the same way while filing is off
UPDATE public.ai_os_tasks SET status = 'completed';
DELETE FROM public.bodyshop_tmi_intimations;
UPDATE public.bodyshop_tmi_settings SET enabled = false;
UPDATE public.ai_os_browser_sessions SET controller = 'human';
INSERT INTO public.bodyshop_tmi_intimations (repair_card_id, trial) VALUES (9702, true);
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok((SELECT count(*) FROM public.bodyshop_tmi_intimations) = 1, 'off: only the trial');
CREATE TEMP TABLE _job AS SELECT public.bodyshop_tmi_intimation_take() j;
SELECT pg_temp.ok((SELECT j->>'phase' = 'papers' AND j->>'received' ~ '^20' FROM _job) AND public.bodyshop_tmi_intimation_take() IS NULL, 'papers are prepared first');
SELECT pg_temp.ok(NOT public.bodyshop_tmi_intimation_save_papers(9702, 'other', '[{"path":"p"}]') AND NOT public.bodyshop_tmi_intimation_save_papers(9702, (SELECT j->>'doc_id' FROM _job), '[]')
  AND public.bodyshop_tmi_intimation_save_papers(9702, (SELECT j->>'doc_id' FROM _job), '[{"path":"p"}]'), 'papers of this form only');
SELECT public.bodyshop_tmi_intimation_tick();
CREATE OR REPLACE FUNCTION pg_temp.task() RETURNS uuid LANGUAGE sql AS $$ SELECT task_id FROM public.bodyshop_tmi_intimations WHERE repair_card_id = 9702 $$;
CREATE TEMP TABLE _t AS SELECT pg_temp.task() id;
SELECT pg_temp.ok(pg_temp.st(9702) = 'ai_reading' AND (SELECT input->>'tmi_read_card_id' = '9702' AND NOT input ? 'tmi_card_id' FROM public.ai_os_tasks WHERE id = (SELECT id FROM _t)), 'first reading task, although a person has the browser');
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok((SELECT count(*) FROM public.ai_os_tasks WHERE status = 'queued') = 1, 'one task at a time');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_papers(9702, (SELECT id FROM _t))->'papers'->0->>'path' = 'p' AND public.bodyshop_tmi_intimation_papers(9702, gen_random_uuid()) IS NULL, 'only this task sees the papers');
SELECT pg_temp.ok(NOT public.bodyshop_tmi_intimation_save_reading(9702, gen_random_uuid(), '{"n":0}') AND NOT public.bodyshop_tmi_intimation_save_reading(9702, (SELECT id FROM _t), '[]')
  AND public.bodyshop_tmi_intimation_save_reading(9702, (SELECT id FROM _t), '{"n":1}') AND NOT public.bodyshop_tmi_intimation_save_reading(9702, (SELECT id FROM _t), '{"n":2}'), 'one reading per task');
SELECT pg_temp.ok(pg_temp.st(9702) = 'papers', 'a second reading is needed');
UPDATE public.ai_os_tasks SET status = 'completed';
-- the second task dies: another one is made
SELECT public.bodyshop_tmi_intimation_tick();
UPDATE public.ai_os_tasks SET status = 'failed' WHERE id = pg_temp.task();
UPDATE public.bodyshop_tmi_intimations SET state_at = now() - interval '2 minutes';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'ai_reading' AND (SELECT ai_tries FROM public.bodyshop_tmi_intimations) = 3 AND (SELECT status FROM public.ai_os_tasks WHERE id = pg_temp.task()) = 'queued', 'a failed reading task is repeated');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save_reading(9702, pg_temp.task(), '{"n":2}') AND pg_temp.st(9702) = 'compare', 'two readings are compared');
UPDATE public.ai_os_tasks SET status = 'completed';
TRUNCATE _job; INSERT INTO _job SELECT public.bodyshop_tmi_intimation_take();
SELECT pg_temp.ok((SELECT j->>'phase' = 'compare' AND j->'readings' = '[{"n":1},{"n":2}]' AND j->'papers'->0->>'path' = 'p' FROM _job), 'both readings are handed over');
SELECT pg_temp.ok(public.bodyshop_tmi_intimation_save_read(9702, (SELECT j->>'doc_id' FROM _job), pg_temp.good(), '{}', '{}') = 'trial', 'a trial ends as trial');
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'trial' AND (public.bodyshop_tmi_intimation_get(9702)->>'status') IS NULL, 'a trial is never filed or shown');
-- too many failures: staff
UPDATE public.bodyshop_tmi_intimations SET trial = false, status = 'ai_reading', ai_tries = 5, task_id = NULL, state_at = now() - interval '2 minutes';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'needs_staff', 'after five tasks staff type the details');
UPDATE public.bodyshop_tmi_intimations SET status = 'comparing', read_count = 1, state_at = now() - interval '20 minutes';
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'compare', 'a comparison that never came back is repeated');
UPDATE public.bodyshop_repair_cards SET claim_intimation_no = NULL, claim_intimated_at = NULL WHERE id = 9702;
UPDATE public.bodyshop_tmi_intimations SET status = 'trial', trial = true;
UPDATE public.bodyshop_tmi_settings SET enabled = true;
SELECT public.bodyshop_tmi_intimation_tick();
SELECT pg_temp.ok(pg_temp.st(9702) = 'to_read' AND NOT (SELECT trial FROM public.bodyshop_tmi_intimations WHERE repair_card_id = 9702), 'a tested car that is due is read for real');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_tmi_intimation_papers(integer,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.bodyshop_tmi_intimation_save_reading(integer,uuid,jsonb)', 'EXECUTE'), 'permissions of the reading functions');
\o
SELECT count(*) || ' checks passed: TMI intimation' FROM _results;
ROLLBACK;
