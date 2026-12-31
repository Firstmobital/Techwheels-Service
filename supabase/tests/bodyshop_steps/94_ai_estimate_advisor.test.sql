-- DBL-0383: the advisor of the car approves and prints the draft; another advisor does not approve.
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

SELECT pg_temp.be('00000000-0000-4000-a000-000000000942');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_get(9401)->>'can_edit')::boolean AND NOT (public.bodyshop_ai_estimate_get(9401)->>'can_approve')::boolean, 'another advisor: may change, not approve');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_approve(9401, 1, current_setting('t.total')::numeric)->>'error') LIKE 'You cannot approve%', 'another advisor is refused');
SELECT pg_temp.be('00000000-0000-4000-a000-000000000943');
SELECT pg_temp.ok(NOT (public.bodyshop_ai_estimate_preview(9401, 1)->>'ok')::boolean, 'view only: no print');

SELECT pg_temp.be('00000000-0000-4000-a000-000000000941');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_get(9401)->>'can_approve')::boolean, 'the advisor of the car may approve, also above the manager limit');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_preview(9401, 0)->>'code') = 'changed', 'an old screen cannot print the new estimate');
SELECT set_config('t.p', public.bodyshop_ai_estimate_preview(9401, 1)::text, true);
SELECT pg_temp.ok((p->>'draft')::boolean AND jsonb_array_length(p->'lines') = 4 AND p->'totals'->>'total' = current_setting('t.total') AND (pg_temp.est(9401)).status = 'draft', 'the draft prints what is on the screen and changes nothing') FROM (SELECT current_setting('t.p')::jsonb->'estimate' p) x;
SELECT pg_temp.ok(p->>'customer_address' = '2 OWN ROAD JAIPUR' AND (p->>'job_card_date')::timestamptz = '2026-12-20 10:00+05:30' AND (p->>'warranty_expired')::boolean AND p->>'chassis' = 'MAT0000000000PV94',
  'job card date, warranty, and the address only of an RC in this customer''s name') FROM (SELECT current_setting('t.p')::jsonb->'estimate' p) x;
SELECT set_config('t.a', public.bodyshop_ai_estimate_approve(9401, 1, current_setting('t.total')::numeric)::text, true);
SELECT pg_temp.ok((a->>'version') = '1' AND NOT (a->'estimate'->>'draft')::boolean AND a->'estimate'->>'approved_by' = 'Own Advisor', 'the advisor approves') FROM (SELECT current_setting('t.a')::jsonb a) x;
SELECT pg_temp.ok((public.bodyshop_ai_estimate_finish(9401, 1, 'MBTPLT/service-advisor-bodyshop-docs/9401/doc_estimate/a.pdf', 'a.pdf', 5)->>'ok')::boolean AND (pg_temp.est(9401)).status = 'done', 'the advisor''s approval is finished: PDF and amount on the car');
SELECT pg_temp.ok(has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_preview(integer,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.bodyshop_ai_estimate_preview(integer,integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_pdf_data(integer)', 'EXECUTE'), 'rights of the new functions');
\o
SELECT count(*) || ' checks passed (DBL-0383 advisor approves)' AS result FROM _results WHERE passed;
ROLLBACK;
