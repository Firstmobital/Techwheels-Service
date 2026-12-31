-- DBL-0385: a wrongly approved estimate goes back to photos and video, and the AI makes it again.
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
  SELECT set_config('request.jwt.claims', json_build_object('sub', p, 'email', 'person@example.com')::text, true), set_config('request.jwt.claim.sub', p::text, true) $$;
CREATE OR REPLACE FUNCTION pg_temp.est(p integer) RETURNS public.bodyshop_ai_estimates LANGUAGE sql AS $$ SELECT * FROM public.bodyshop_ai_estimates WHERE repair_card_id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.card(p integer) RETURNS public.bodyshop_repair_cards LANGUAGE sql AS $$ SELECT * FROM public.bodyshop_repair_cards WHERE id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.photo(p integer, s text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.bodyshop_estimate_add_media(p, 'photo', s, 'MBTPLT/bodyshop-estimate-media/' || p || '/' || s || '_' || gen_random_uuid() || '.jpg', 'image/jpeg', 1000) $$;
CREATE OR REPLACE FUNCTION pg_temp.video(p integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.bodyshop_estimate_add_media(p, 'video', NULL, 'MBTPLT/bodyshop-estimate-media/' || p || '/video_' || gen_random_uuid() || '.mp4', 'video/mp4', 1000, 42) $$;
CREATE OR REPLACE FUNCTION pg_temp.voice(p text) RETURNS void LANGUAGE sql AS $$
  SELECT public.bodyshop_estimate_voice_finish(c.id, p, 'front bumper toota hai', NULL, 'm') FROM public.bodyshop_estimate_voice_claim(5) c $$;
CREATE OR REPLACE FUNCTION pg_temp.collect(p integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['front','back','left','right','damage1','damage2','damage3','damage4','damage5','damage6'] LOOP PERFORM pg_temp.photo(p, s); END LOOP;
  PERFORM pg_temp.video(p); PERFORM pg_temp.voice('done');
END $$;
CREATE OR REPLACE FUNCTION pg_temp.lines() RETURNS jsonb LANGUAGE sql AS $$ SELECT '[
  {"section":"visible","kind":"part","action":"replace","part_no":"abc1","description":"Front bumper","qty":1,"rate":9272.88,"rate_source":"DMS 28 Dec","evidence":"photo 5","taxable":1,"total":1},
  {"section":"visible","kind":"labour","action":"replace","labour_code":"980016","description":"Bumper replace","qty":2,"rate":500,"rate_source":"rate book","evidence":"photo 5"},
  {"section":"possible","kind":"part","action":"replace","description":"Bumper bracket","rate":1000,"rate_source":"DMS","evidence":"behind photo 5"}]'::jsonb $$;

INSERT INTO public.users (id, role, full_name) VALUES ('00000000-0000-4000-a000-000000000941', 'staff', 'Own Advisor'), ('00000000-0000-4000-a000-000000000942', 'staff', 'Other Advisor'),
  ('00000000-0000-4000-a000-000000000943', 'staff', 'Viewer');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000941', 'service_advisor', true, true), ('00000000-0000-4000-a000-000000000942', 'service_advisor', true, true),
  ('00000000-0000-4000-a000-000000000943', 'bodyshop_repair', true, false);
INSERT INTO public.user_employee_links (user_id, employee_code) VALUES ('00000000-0000-4000-a000-000000000941', 'jp1_1 '), ('00000000-0000-4000-a000-000000000942', 'JP1_2');
INSERT INTO public.service_reception_entries (id, model, km_reading) VALUES (9401, 'NEXON', 100);
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_phone, customer_type, branch, sa_employee_code, reception_entry_id, step)
VALUES (9401, 'JC-ADV-1', 'RJ14ZZ9401', 'Test Customer', '9000009401', 'individual', 'JP1', 'JP1_1', 9401, 2);
INSERT INTO public.all_service_data (vehicle_registration_number, chassis_no, extended_warranty_end_date) VALUES ('RJ14ZZ9401', 'MAT0000000000PV94', '2020-01-01');
INSERT INTO public.open_job_cards VALUES ('jc-adv-1', '2026-12-20 10:00+05:30');
INSERT INTO public.rto_idspay VALUES ('rj14zz9401', 'Someone Else', '1 OLD OWNER ROAD JAIPUR');
INSERT INTO public.rto_cache VALUES ('RJ14ZZ9401', 'MR. TEST CUSTOMER', '2 OWN ROAD JAIPUR');
INSERT INTO public.bodyshop_ai_estimates (repair_card_id, status, rev, lines, totals)
SELECT 9401, 'draft', 1, v, public.bodyshop_ai_estimate_totals(v) FROM (SELECT public.bodyshop_ai_estimate_lines(pg_temp.lines() || '[{"section":"visible","kind":"labour","description":"Big job","rate":500000}]'::jsonb, NULL, 'ai') v) x;
SELECT set_config('t.total', (pg_temp.est(9401)).totals->>'total', true);

SELECT pg_temp.be('00000000-0000-4000-a000-000000000941');
INSERT INTO public.ai_control_agent_registry (id, status) VALUES ('00000000-0000-4000-b000-0000000000b5', 'idle');
UPDATE public.bodyshop_ai_estimate_settings SET enabled = true, pv_agent_id = '00000000-0000-4000-b000-0000000000b5';
SELECT pg_temp.collect(9401);
SELECT public.bodyshop_ai_estimate_approve(9401, 1, current_setting('t.total')::numeric);
SELECT public.bodyshop_ai_estimate_finish(9401, 1, 'MBTPLT/service-advisor-bodyshop-docs/9401/doc_estimate/a.pdf', 'a.pdf', 5);
SELECT pg_temp.ok((pg_temp.est(9401)).status = 'done' AND (pg_temp.card(9401)).estimated_amount > 0, 'approved first');
SELECT set_config('bodyshop.step_manual', '1', true);
UPDATE public.bodyshop_repair_cards SET step = 3 WHERE id = 9401;
SELECT set_config('bodyshop.step_manual', '0', true);
SELECT pg_temp.ok((pg_temp.photo(9401, 'front')->>'ok') = 'false', 'approved: photos are closed');
SELECT pg_temp.be('00000000-0000-4000-a000-000000000942');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_make_again(9401)->>'ok') = 'false', 'another advisor cannot');
SELECT pg_temp.be('00000000-0000-4000-a000-000000000941');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_make_again(9401)->>'ok')::boolean, 'the advisor of the car can');
SELECT pg_temp.ok((pg_temp.card(9401)).step = 2 AND (pg_temp.card(9401)).estimated_amount IS NULL AND (pg_temp.est(9401)).status = 'needs_staff' AND (pg_temp.est(9401)).lines = '[]'::jsonb, 'back at step 2 without the wrong amount and lines');
SELECT pg_temp.ok((SELECT count(*) FROM public.bodyshop_ai_estimate_versions WHERE estimate_id = (pg_temp.est(9401)).id AND version = 1 AND jsonb_array_length(lines) = 4) = 1, 'the approved version is kept');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_make_again(9401)->>'ok') = 'false', 'not twice');
SELECT pg_temp.ok((pg_temp.photo(9401, 'front')->>'ok')::boolean AND (pg_temp.est(9401)).status = 'needs_staff', 'a new photo is taken, the AI waits for the button');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_choose(9401, 'ai', 'look at the lamp')->>'queue') = 'queued' AND (pg_temp.est(9401)).status = 'queued', 'sent to the AI again');
SELECT pg_temp.ok((SELECT instruction LIKE '%look at the lamp%' FROM public.ai_os_tasks WHERE id = (pg_temp.est(9401)).task_id), 'the note reaches the AI');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_back_to_media(integer,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.bodyshop_ai_estimate_make_again(integer)', 'EXECUTE'), 'rights');
-- DBL-0389: a few lines never replace a full list
-- run_local.sh has taken DBL-0336 back at this point
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_consumables(p_lines jsonb, p_add boolean) RETURNS jsonb LANGUAGE sql AS $$ SELECT p_lines $$;
CREATE TABLE IF NOT EXISTS public.ai_os_activity (id bigserial, action text, entity_type text, entity_id text, summary text);
UPDATE public.bodyshop_ai_estimates SET status = 'working' WHERE repair_card_id = 9401;
INSERT INTO public.ai_os_activity (action, entity_type, entity_id, summary)
SELECT 'tool.called', 'task', task_id::text, 'save_estimate_draft: save the draft estimate (102 lines)' FROM public.bodyshop_ai_estimates WHERE repair_card_id = 9401;
SELECT pg_temp.ok((public.bodyshop_ai_estimate_save_draft((pg_temp.est(9401)).task_id, pg_temp.lines(), 'n')->>'error') LIKE 'You sent only 3 lines, but an earlier list of this car had 102%', 'three lines after a list of 102 are refused');
SELECT pg_temp.ok((pg_temp.est(9401)).status = 'working', 'nothing was saved');
UPDATE public.ai_os_activity SET summary = 'save_estimate_draft: save the draft estimate (6 lines)' WHERE summary LIKE '%102 lines)';
UPDATE public.bodyshop_ai_estimates SET lines = (SELECT jsonb_agg(l) FROM generate_series(1, 4), jsonb_array_elements(pg_temp.lines()) l) WHERE repair_card_id = 9401;
SELECT pg_temp.ok((public.bodyshop_ai_estimate_save_draft((pg_temp.est(9401)).task_id, pg_temp.lines(), 'n')->>'error') LIKE '%had 12.%', 'also compared with the earlier draft');
UPDATE public.bodyshop_ai_estimates SET lines = '[]' WHERE repair_card_id = 9401;
SELECT pg_temp.ok((public.bodyshop_ai_estimate_save_draft((pg_temp.est(9401)).task_id, pg_temp.lines(), 'n')->>'ok')::boolean, 'a small estimate from the start is fine');
\o
SELECT count(*) || ' checks passed (DBL-0385 make again, DBL-0389 no short draft)' AS result FROM _results WHERE passed;
ROLLBACK;
