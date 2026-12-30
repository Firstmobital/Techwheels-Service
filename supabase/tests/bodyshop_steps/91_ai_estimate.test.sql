-- DBL-0328: estimate by an AI employee. One task per car, nothing on the card before approval, approved once, moves on by itself.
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

INSERT INTO public.users (id, role, full_name) VALUES ('00000000-0000-4000-a000-000000000911', 'admin', 'Owner'), ('00000000-0000-4000-a000-000000000912', 'staff', 'Advisor'),
  ('00000000-0000-4000-a000-000000000913', 'staff', 'Manager'), ('00000000-0000-4000-a000-000000000914', 'staff', 'Viewer'),
  ('00000000-0000-4000-a000-000000000915', 'staff', 'SA only');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000915', 'service_advisor', true, true);
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000912', 'bodyshop_repair', true, true), ('00000000-0000-4000-a000-000000000913', 'bodyshop_repair', true, true),
  ('00000000-0000-4000-a000-000000000914', 'bodyshop_repair', true, false);
INSERT INTO public.test_employee_roles VALUES ('00000000-0000-4000-a000-000000000913', 'BODYSHOP_MANAGER'), ('00000000-0000-4000-a000-000000000912', 'SA');
INSERT INTO public.device_push_tokens (audience, user_id, device_token) VALUES ('staff', '00000000-0000-4000-a000-000000000911', 'tok-owner');
INSERT INTO public.ai_control_agent_registry (id, status) VALUES ('00000000-0000-4000-b000-0000000000e1', 'idle'), ('00000000-0000-4000-b000-0000000000b1', 'idle');
INSERT INTO public.service_reception_entries (id, model, km_reading) VALUES (9101, 'NEXON EV', 100), (9102, 'TIAGO', 200), (9103, 'PUNCH', 300), (9104, NULL, 1);
INSERT INTO public.all_service_data (vehicle_registration_number, chassis_no, powertrain_type) VALUES ('RJ14ZZ9103', 'MAT0000000000EV03', 'EV'), ('RJ14ZZ9102', 'MAT0000000000PV02', 'PV');
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_type, branch, sa_employee_code, reception_entry_id, step)
SELECT 9100 + i, 'JC-AI-' || i, 'RJ14ZZ910' || i, 'Test Customer', CASE WHEN i = 2 THEN 'cash' ELSE 'individual' END, 'JP1', 'JP1_1', CASE WHEN i <= 4 THEN 9100 + i END, 2 FROM generate_series(1, 6) i;
SELECT pg_temp.ok((SELECT bool_and(step = 2) FROM public.bodyshop_repair_cards WHERE id BETWEEN 9101 AND 9106), 'test cars start at step 2');

-- off ------------------------------------------------------------------------------------------------
-- files count as sent 4 minutes ago, except where the 3-minute wait itself is tested (DBL-0332)
ALTER TABLE public.bodyshop_estimate_media ALTER COLUMN created_at SET DEFAULT now() - interval '4 minutes';
SELECT pg_temp.be('00000000-0000-4000-a000-000000000912');
SELECT pg_temp.ok(NOT (public.bodyshop_ai_estimate_get(9101)->>'enabled')::boolean, 'installed switched off');
SELECT pg_temp.collect(9106);
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.ai_os_tasks WHERE input ? 'bodyshop_estimate_id'), 'switched off: no task');
UPDATE public.bodyshop_ai_estimate_settings SET enabled = true, ev_agent_id = '00000000-0000-4000-b000-0000000000e1', approver_user_ids = ARRAY['00000000-0000-4000-a000-000000000911'::uuid];

-- collecting → one task ------------------------------------------------------------------------------
SELECT pg_temp.be('00000000-0000-4000-a000-000000000914');
SELECT pg_temp.ok(NOT (pg_temp.photo(9101, 'front')->>'ok')::boolean, 'view only: cannot add photos');
SELECT pg_temp.be('00000000-0000-4000-a000-000000000912');
SELECT pg_temp.ok(NOT (public.bodyshop_estimate_add_media(9101, 'photo', 'front', 'MBTPLT/bodyshop-estimate-media/9102/x.jpg')->>'ok')::boolean, 'file of another car refused');
SELECT pg_temp.ok(NOT (public.bodyshop_estimate_add_media(9101, 'photo', 'front', 'OTHER/bodyshop-estimate-media/9101/x.jpg')->>'ok')::boolean, 'file of another dealer refused');
INSERT INTO public.bodyshop_intake_vehicle_photos (reception_entry_id, job_card_no, reg_number, customer_type, storage_path, file_name, repair_card_id)
SELECT 9101, 'JC-AI-1', 'RJ14ZZ9101', 'individual', 'p/' || s, 'intake_' || s || '_1.jpg', 9101 FROM unnest(ARRAY['front','back','left','right','damage1','damage2','odometer']) s;
SELECT pg_temp.photo(9101, s) FROM unnest(ARRAY['front','back','left','right','damage1','damage2','damage3','damage4','damage5']) s;
SELECT pg_temp.video(9101); SELECT pg_temp.voice('done');
SELECT pg_temp.ok((pg_temp.est(9101)).status = 'collecting', '9 photos are not enough: receiving photos do not count (DBL-0332)');
UPDATE public.bodyshop_estimate_media SET created_at = now() - interval '1 minute' WHERE repair_card_id = 9101 AND slot = 'damage5';
UPDATE public.bodyshop_ai_estimate_settings SET min_photos = 1;
SELECT pg_temp.ok(public.bodyshop_ai_estimate_queue(9101) LIKE 'The AI starts 3 minutes%' AND (pg_temp.est(9101)).wait_reason LIKE '%add them now%', 'enough files but one is just sent: waits and says so');
UPDATE public.bodyshop_ai_estimate_settings SET min_photos = 10;
SELECT pg_temp.ok((pg_temp.photo(9101, 'damage5')->>'ok')::boolean, 'more photos can be added while it waits');
SELECT pg_temp.ok((pg_temp.photo(9101, 'damage6')->>'queue') = 'queued', 'the 10th photo starts the task');
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(agent_id = '00000000-0000-4000-b000-0000000000e1' AND input->>'vehicle_kind' = 'EV' AND instruction NOT LIKE '%Test Customer%')
  FROM public.ai_os_tasks WHERE input->>'repair_card_id' = '9101'), 'EV car: one task for the EV employee, without the customer''s name');
SELECT pg_temp.ok(public.bodyshop_ai_estimate_queue(9101) = 'already_queued', 'no second task');
SELECT pg_temp.ok(NOT (pg_temp.photo(9101, 'front')->>'ok')::boolean, 'photos are fixed while the AI works');
SELECT pg_temp.collect(9102);
SELECT pg_temp.ok((pg_temp.est(9102)).status = 'collecting' AND (pg_temp.est(9102)).wait_reason LIKE 'The PV%', 'PV employee not set up: the car waits with a reason');
UPDATE public.bodyshop_ai_estimate_settings SET pv_agent_id = '00000000-0000-4000-b000-0000000000b1';
SELECT public.bodyshop_ai_estimate_sweep();
SELECT pg_temp.ok((pg_temp.est(9102)).status = 'queued' AND (pg_temp.est(9102)).vehicle_kind = 'PV', 'backup sweep starts it later');
SELECT pg_temp.collect(9103);
SELECT pg_temp.ok((pg_temp.est(9103)).vehicle_kind = 'EV', 'EV known from the service data only (model says PUNCH)');
SELECT pg_temp.collect(9104);
SELECT pg_temp.ok((pg_temp.est(9104)).wait_reason LIKE 'The model is missing%', 'EV or PV not certain: no guess');
SELECT pg_temp.photo(9105, s) FROM unnest(ARRAY['front','back','left','right','damage1','damage2','damage3','damage4','damage5','damage6']) s;
INSERT INTO public.service_reception_entries (id, model) VALUES (9105, 'ALTROZ'); UPDATE public.bodyshop_repair_cards SET reception_entry_id = 9105 WHERE id = 9105;
SELECT pg_temp.video(9105);
SELECT pg_temp.voice('retry'); SELECT pg_temp.voice('retry');
SELECT pg_temp.ok((pg_temp.est(9105)).status = 'collecting', 'voice not written down yet: waits');
SELECT pg_temp.voice('retry');
SELECT pg_temp.ok((pg_temp.est(9105)).status = 'queued', 'voice failed 3 times: the AI starts and is told');

-- employee -------------------------------------------------------------------------------------------
UPDATE public.ai_os_tasks SET status = 'running' WHERE input->>'repair_card_id' IN ('9101', '9102', '9103');
SELECT pg_temp.ok((pg_temp.est(9101)).status = 'working', 'task runs: working');
SELECT pg_temp.ok((SELECT jsonb_array_length(r->'photos') = 10 AND r->'photos'->0->>'slot' = 'front' AND r->'voice'->>'text' LIKE 'front bumper%' AND r::text NOT LIKE '%Test Customer%'
  FROM public.bodyshop_ai_estimate_task_read((pg_temp.est(9101)).task_id) r), 'employee sees only the photos of the estimate screen, the voice, no customer name');
SELECT pg_temp.ok(NOT (public.bodyshop_ai_estimate_save_draft((pg_temp.est(9101)).task_id, '[{"section":"visible","kind":"part","description":"X part","rate":5,"evidence":"photo 1"}]')->>'ok')::boolean, 'a rate without a source is refused');
SELECT pg_temp.ok(NOT (public.bodyshop_ai_estimate_save_draft((pg_temp.est(9101)).task_id, '[{"section":"visible","kind":"part","description":"X part","rate":"NaN","rate_source":"x","evidence":"photo 1"}]')->>'ok')::boolean, 'NaN is refused');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_save_draft((pg_temp.est(9101)).task_id, pg_temp.lines() || '[{"section":"visible","kind":"part","description":"Grille","rate":0,"evidence":"photo 6"}]'::jsonb)->>'ok')::boolean, 'draft saved');
SELECT pg_temp.ok((e.totals->>'taxable')::numeric = 11272.88 AND (e.totals->>'total')::numeric = 13302.00 AND (e.totals->>'possible_total')::numeric = 1180 AND (e.totals->>'missing_rates')::int = 1
  AND e.lines->0->>'part_no' = 'ABC1', 'totals worked out here (not from the AI); possible damage inside; rate 0 = missing') FROM pg_temp.est(9101) e;
SELECT pg_temp.ok((pg_temp.card(9101)).estimated_amount IS NULL AND (pg_temp.card(9101)).step = 2, 'a draft writes nothing on the car');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.customer_push_outbox WHERE data->>'type' = 'bodyshop_estimate' AND data->>'repair_card_id' = '9101'), 'owner gets one alert');
SELECT pg_temp.ok(NOT (public.bodyshop_ai_estimate_save_draft((pg_temp.est(9101)).task_id, pg_temp.lines())->>'ok')::boolean, 'the AI cannot change a saved draft');
UPDATE public.ai_os_tasks SET status = 'completed' WHERE input->>'repair_card_id' IN ('9101', '9103');
SELECT pg_temp.ok((pg_temp.est(9101)).status = 'draft', 'task done after a draft: stays draft');
SELECT pg_temp.ok((pg_temp.est(9103)).status = 'needs_staff', 'task done without a draft: staff are told');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_choose(9103, 'ai', 'Look at the left door')->>'queue') = 'queued', 'sent again');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_or(instruction LIKE '%Look at the left door%') FROM public.ai_os_tasks WHERE input->>'repair_card_id' = '9103'), 'sent again with a note: a new task');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_needs_staff((pg_temp.est(9103)).task_id, 'Photo of the left door is dark.')->>'ok')::boolean AND (pg_temp.photo(9103, 'left')->>'ok')::boolean, 'needs staff: a photo can be taken again');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.bodyshop_estimate_media WHERE repair_card_id = 9103 AND slot = 'left' AND is_active), 'the new photo replaces the old one');

-- edit, approve --------------------------------------------------------------------------------------
SELECT pg_temp.ok((public.bodyshop_ai_estimate_approve(9101, 1, 13302.00)->>'error') LIKE 'You cannot approve%', 'the advisor cannot approve');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_save_lines(9101, 0, pg_temp.lines())->>'code') = 'changed', 'an old screen cannot overwrite');
SELECT pg_temp.be('00000000-0000-4000-a000-000000000913');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_approve(9101, 1, 13302.00)->>'error') LIKE '1 line(s) have no rate%', 'a missing rate stops approval');
SELECT pg_temp.be('00000000-0000-4000-a000-000000000912');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_save_lines(9101, 1, jsonb_set(jsonb_set((pg_temp.est(9101)).lines, '{3,rate}', '100'), '{3,added_by}', '"x"') || '[{"section":"visible","kind":"consumable","description":"Clips","rate":50,"added_by":"ai"}]'::jsonb)->>'ok')::boolean, 'advisor fills the rate and adds a line');
SELECT pg_temp.ok(e.lines->3->>'added_by' = 'ai' AND e.lines->3->>'changed_by' = 'Advisor' AND e.lines->3->>'rate_source' = 'Typed by Advisor' AND e.lines->0->>'changed_by' IS NULL AND e.lines->4->>'added_by' = 'Advisor',
  'who added and changed a line is kept by the server') FROM pg_temp.est(9101) e;
UPDATE public.bodyshop_ai_estimate_settings SET manager_limit = 1000;
SELECT pg_temp.be('00000000-0000-4000-a000-000000000913');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_approve(9101, 2, 13479.00)->>'error') LIKE 'You cannot approve%', 'manager: not above the limit');
UPDATE public.bodyshop_ai_estimate_settings SET manager_limit = 50000;
SELECT pg_temp.ok((public.bodyshop_ai_estimate_approve(9101, 2, 1)->>'code') = 'changed', 'a different total than the one seen is refused');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_approve(9101, 2, 13479.00)->'estimate'->>'number') LIKE 'EST-%', 'manager approves within the limit');
SELECT pg_temp.ok((pg_temp.card(9101)).estimated_amount IS NULL, 'amount only after the file is there');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_approve(9101, 2, 13479.00)->>'version') = '1', 'approve again (file failed): still version 1');
SELECT pg_temp.ok(NOT (public.bodyshop_ai_estimate_finish(9101, 1, 'MBTPLT/service-advisor-bodyshop-docs/9102/doc_estimate/a.pdf', 'a.pdf', 5)->>'ok')::boolean, 'a file in another car''s folder is refused');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_finish(9101, 1, 'MBTPLT/service-advisor-bodyshop-docs/9101/doc_estimate/a.pdf', 'a.pdf', 5)->>'step') = '3', 'insurance: moved to step 3');
SELECT pg_temp.ok(c.step = 3 AND c.estimated_amount = 13479.00 AND c.estimation_by = 'person@example.com', 'amount and approver on the car') FROM pg_temp.card(9101) c;
SELECT pg_temp.ok((SELECT storage_path LIKE '%/9101/doc_estimate/a.pdf' FROM public.bodyshop_repair_card_documents WHERE repair_card_id = 9101 AND doc_key = 'doc_estimate'), 'PDF attached');
SELECT public.bodyshop_ai_estimate_finish(9101, 1, 'MBTPLT/service-advisor-bodyshop-docs/9101/doc_estimate/b.pdf', 'b.pdf', 5);
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(file_name = 'a.pdf') FROM public.bodyshop_repair_card_documents WHERE repair_card_id = 9101)
  AND (SELECT count(*) = 1 FROM public.bodyshop_step_moves WHERE repair_card_id = 9101 AND direction = 'forward'), 'finishing twice: one file, one move');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_reopen(9101)->>'ok')::boolean AND (public.bodyshop_ai_estimate_approve(9101, 3, 13479.00)->>'version') = '2', 'change after approval: version 2');
SELECT public.bodyshop_ai_estimate_finish(9101, 2, 'MBTPLT/service-advisor-bodyshop-docs/9101/doc_estimate/c.pdf', 'c.pdf', 5);
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.bodyshop_ai_estimate_versions v JOIN public.bodyshop_ai_estimates e ON e.id = v.estimate_id WHERE e.repair_card_id = 9101) AND (pg_temp.card(9101)).step = 3, 'both versions are kept, the car is not moved twice');

-- cash car ------------------------------------------------------------------------------------------
SELECT public.bodyshop_ai_estimate_save_draft((pg_temp.est(9102)).task_id, pg_temp.lines());
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.bodyshop_alert_log WHERE repair_card_id = 9102 AND alert_type LIKE 'customer%estimate%'), 'cash: no customer message for a draft');
SELECT public.bodyshop_ai_estimate_approve(9102, 1, 13302.00);
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND NOT (r->>'moved')::boolean AND r->>'step' = '2' FROM public.bodyshop_ai_estimate_finish(9102, 1, 'MBTPLT/service-advisor-bodyshop-docs/9102/doc_estimate/a.pdf', 'a.pdf', 5) r), 'cash: stays at step 2 until the customer says OK');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.bodyshop_alert_log WHERE repair_card_id = 9102 AND alert_type LIKE 'customer%estimate%'), 'cash: one customer message after approval');
UPDATE public.bodyshop_repair_cards SET customer_approved = true WHERE id = 9102;
SELECT pg_temp.ok((pg_temp.card(9102)).step = 5, 'cash: the customer''s OK moves the car to step 5 by itself');

-- own estimate ---------------------------------------------------------------------------------------
SELECT pg_temp.ok((public.bodyshop_ai_estimate_choose(9105, 'own')->>'ok')::boolean, 'own estimate chosen');
SELECT pg_temp.ok((SELECT bool_and(status = 'cancelled') FROM public.ai_os_tasks WHERE input->>'repair_card_id' = '9105') AND (pg_temp.est(9105)).status = 'own', 'own estimate: the waiting task is cancelled');
SELECT pg_temp.ok(public.bodyshop_ai_estimate_queue(9105) = 'already_own', 'own estimate: the AI does not start again');
UPDATE public.bodyshop_repair_cards SET estimated_amount = 5000 WHERE id = 9103;
SELECT pg_temp.ok((pg_temp.est(9103)).status = 'own', 'staff typed an amount: the AI stops');

-- rights ---------------------------------------------------------------------------------------------
SELECT pg_temp.be('00000000-0000-4000-a000-000000000915');
SELECT pg_temp.ok((public.bodyshop_ai_estimate_get(9101)->>'can_edit')::boolean, 'service_advisor modify can edit AI estimate (DBL-0365)');
SELECT pg_temp.ok(NOT (public.bodyshop_ai_estimate_get(9101)->>'can_approve')::boolean, 'service_advisor alone is not an approver');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_save_draft(uuid,jsonb,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_move_on(integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_queue(integer)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.bodyshop_ai_estimates', 'UPDATE')
  AND NOT has_function_privilege('anon', 'public.bodyshop_ai_estimate_get(integer)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.bodyshop_ai_estimate_approve(integer,integer,numeric)', 'EXECUTE'), 'people cannot act as the AI, the AI cannot approve');
SET LOCAL ROLE authenticated;
SELECT pg_temp.be('00000000-0000-4000-a000-000000000914');
SELECT set_config('t.g', public.bodyshop_ai_estimate_get(9101)::text, true);
RESET ROLE;
SELECT pg_temp.ok((g->>'ok')::boolean AND (g->>'enabled')::boolean AND NOT (g->>'can_edit')::boolean AND NOT (g->>'can_approve')::boolean AND jsonb_array_length(g->'photos') = 10, 'a viewer sees it and can do nothing') FROM (SELECT current_setting('t.g')::jsonb AS g) x;
\o
SELECT count(*) || ' checks passed (DBL-0328 AI estimate)' AS result FROM _results WHERE passed;
ROLLBACK;
