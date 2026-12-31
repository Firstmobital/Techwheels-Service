-- DBL-0392: step 1 takes car, papers, accident, driver, odometer and signed claim form; photos belong to step 2. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_reset() RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('role', 'postgres', true); PERFORM set_config('request.jwt.claims', '', true); END $$;
CREATE OR REPLACE FUNCTION pg_temp.has(r jsonb, k text) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'left') x WHERE x->>'key' = k) $$;

INSERT INTO public.users (id, role) VALUES ('00000000-0000-4000-a000-000000000961', 'staff'), ('00000000-0000-4000-a000-000000000962', 'staff');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000961', 'bodyshop_repair', true, true), ('00000000-0000-4000-a000-000000000962', 'bodyshop_repair', true, false);
INSERT INTO public.test_employee_roles VALUES ('00000000-0000-4000-a000-000000000961', 'SA');
INSERT INTO public.service_reception_entries (id) VALUES (9601), (9602);
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_phone, branch, current_stage, operational_stage, payment_type, customer_group, received_at, reception_entry_id)
VALUES (9601, 'JC-MBTPLT-JP1-2627-009601', 'RJ-14-CA-9601', 'A TEST', '+91 9876543210', 'JP1', 1, 1, 'insurance', 'individual', now(), 9601),
       (9602, 'JC-MBTPLT-JP1-2627-009602', 'RJ14CA9602', 'B TEST', NULL, 'JP1', 1, 1, 'cash', 'individual', now(), 9602);

SELECT pg_temp.ok((SELECT required_items @> '[{"key":"receive_accident"}]' AND NOT required_items @> '[{"key":"receive_photos"}]' AND NOT required_items @> '[{"key":"before_photos"}]'
  FROM public.bodyshop_step_settings WHERE step = 1), 'step 1 no longer asks for car photos');
SELECT pg_temp.ok((SELECT jsonb_array_length(jsonb_path_query_array(required_items, '$[*] ? (@.key == "receive_photos")')) = 1 FROM public.bodyshop_step_settings WHERE step = 2), 'step 2 asks for them, once');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000961');
SELECT set_config('t.r', public.bodyshop_receive_get(9601)::text, true);
SELECT pg_temp.ok(pg_temp.has(r, 'cause_of_loss') AND pg_temp.has(r, 'dl_no') AND pg_temp.has(r, 'odometer_km') AND pg_temp.has(r, 'doc_claim_form')
  AND NOT pg_temp.has(r, 'police_fir_no') AND NOT pg_temp.has(r, 'driver_name') AND NOT pg_temp.has(r, 'job_card_no') AND r->'details'->>'customer_mobile' = '9876543210',
  'empty insurance car: all parts left, conditional ones not asked, mobile prefilled') FROM (SELECT current_setting('t.r')::jsonb r) x;
SELECT pg_temp.ok(NOT pg_temp.has(r, 'cause_of_loss') AND NOT pg_temp.has(r, 'dl_no') AND NOT pg_temp.has(r, 'doc_claim_form') AND pg_temp.has(r, 'doc_rc') AND pg_temp.has(r, 'odometer_km'),
  'cash car: no accident, driver or claim form') FROM (SELECT public.bodyshop_receive_get(9602) r) x;
SELECT pg_temp.ok((public.bodyshop_receive_save(9601, '{"step":"9"}')->>'ok') = 'false', 'unknown fields are refused');

SELECT set_config('t.r', public.bodyshop_receive_save(9601,
  '{"customer_mobile":"9876543210","customer_email":"a@b.co","third_party":"yes","police_case":"yes","driver_type":"other","damaged_parts":["Front Bumper","Left Side / Doors"],"odometer_km":"41250"}',
  '{"replace":true,"source":"rto_idspay","fetched_at":"2026-12-31T05:00:00Z","data":{"owner_name":"A TEST","chassis":"MAT1","engine":"E1","model":"NEXON"}}',
  '{"company":"Some Insurer","no":"P/1","valid_till":"2027-03-31","type":"TMI"}')::text, true);
SELECT pg_temp.ok((r->>'ok')::boolean AND pg_temp.has(r, 'tp_vehicle_no') AND pg_temp.has(r, 'police_fir_no') AND pg_temp.has(r, 'driver_relation') AND NOT pg_temp.has(r, 'rc_details')
  AND NOT pg_temp.has(r, 'odometer_km') AND r->'details'->'damage_sides' = '["front", "front_left", "rear_left"]' AND (r->'details'->>'police_reported')::boolean
  AND r->'rc'->>'vehicle_insurance_policy_number' = 'P/1', 'answers saved; Yes asks for more; damaged side worked out') FROM (SELECT current_setting('t.r')::jsonb r) x;
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT km_reading = 41250 FROM public.service_reception_entries WHERE id = 9601), 'odometer goes to the reception entry');
SELECT pg_temp.ok((SELECT insurance_policy_no = 'P/1' AND insurance_type = 'TMI' FROM public.bodyshop_repair_cards WHERE id = 9601), 'policy goes to the card');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000961');
SELECT pg_temp.ok((public.bodyshop_move_step(9601, 'forward')->>'ok') = 'false', 'cannot move while details are left');

SELECT set_config('t.r', public.bodyshop_receive_save(9601, jsonb_build_object('cause_of_loss', 'A bike came from the left and hit the front', 'accident_date', '2026-12-01',
  'accident_time', '18:40', 'accident_place', 'Tonk Road', 'accident_pincode', '302029', 'accident_city', 'Jaipur', 'accident_state', 'Rajasthan', 'loss_type', 'partial', 'vehicle_parked', 'no',
  'third_party', 'no', 'police_case', 'no', 'driver_type', 'owner', 'dl_no', 'RJ1420100012345', 'dl_valid_till', '2030-01-01', 'driver_dob', '1990-01-01', 'dl_issuing_rto', 'Jaipur',
  'persons_in_car', '2', 'vehicle_use', 'Personal'))::text, true);
SELECT pg_temp.ok((SELECT array_agg(x->>'key' ORDER BY x->>'key') = '{doc_claim_form,doc_dl,doc_insurance,doc_rc,promised_delivery}'
  FROM jsonb_array_elements(current_setting('t.r')::jsonb->'left') x) AND current_setting('t.r')::jsonb->'details'->>'driver_name' = 'A TEST', 'only papers and promised date are left; owner is the driver');
SELECT pg_temp.ok(pg_temp.has(public.bodyshop_receive_save(9601, '{"accident_date":"2099-01-01"}'), 'accident_date'), 'a future accident date is not accepted');
SELECT public.bodyshop_receive_save(9601, '{"accident_date":"2026-12-01"}');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000962');
SELECT pg_temp.ok((public.bodyshop_receive_save(9601, '{"odometer_km":"1"}')->>'ok') = 'false', 'view only cannot save');
SELECT pg_temp.act_reset();

-- the old stage alone does not take the car out of step 1 before all is filled in, and never brings it back
UPDATE public.bodyshop_repair_cards SET operational_stage = 6 WHERE id = 9601;
SELECT pg_temp.ok((SELECT step = 1 FROM public.bodyshop_repair_cards WHERE id = 9601), 'stays at step 1 while papers are left');
UPDATE public.bodyshop_repair_cards SET doc_rc = true, doc_dl = true, doc_insurance = true, doc_claim_form = true, promised_delivery_at = now() + interval '5 days' WHERE id = 9601;
SELECT pg_temp.ok(public.bodyshop_receive_left(k) = '[]', 'nothing left') FROM public.bodyshop_repair_cards k WHERE id = 9601;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000961');
SELECT pg_temp.ok((public.bodyshop_move_step(9601, 'forward')->>'ok')::boolean, 'moves to step 2');
SELECT pg_temp.act_reset();
UPDATE public.bodyshop_repair_cards SET operational_stage = 3 WHERE id = 9601;
SELECT pg_temp.ok((SELECT step = 2 FROM public.bodyshop_repair_cards WHERE id = 9601), 'an old-stage change does not send it back to step 1');

-- photos: 8 needed at step 2, estimate photos count, an approved AI estimate is enough
SELECT pg_temp.ok(NOT public.bodyshop_step_item_auto(k, 'receive_photos'), 'no photos yet') FROM public.bodyshop_repair_cards k WHERE id = 9601;
INSERT INTO public.bodyshop_estimate_media (repair_card_id, kind, slot, storage_path) VALUES (9601, 'photo', 'front', 'D/bodyshop-estimate-media/9601/a.jpg');
SELECT pg_temp.ok(public.bodyshop_resolve_operational_stage(k) = 1, 'old stage counts the estimate photo') FROM public.bodyshop_repair_cards k WHERE id = 9601;
SELECT pg_temp.ok(NOT public.bodyshop_step_item_auto(k, 'receive_photos'), 'one photo is not enough') FROM public.bodyshop_repair_cards k WHERE id = 9601;
INSERT INTO public.bodyshop_ai_estimates (repair_card_id, status) VALUES (9601, 'done');
SELECT pg_temp.ok(public.bodyshop_step_item_auto(k, 'receive_photos'), 'an approved AI estimate is enough') FROM public.bodyshop_repair_cards k WHERE id = 9601;

-- switched off in Settings = not asked
UPDATE public.bodyshop_step_settings SET required_items = (SELECT jsonb_agg(CASE WHEN it->>'key' = 'receive_car' THEN it || '{"off":true}' ELSE it END) FROM jsonb_array_elements(required_items) it) WHERE step = 1;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.bodyshop_receive_left(k)) x WHERE x->>'item' = 'receive_car'), 'switched off') FROM public.bodyshop_repair_cards k WHERE id = 9602;
ROLLBACK;
\o
\echo DBL-0392 receive with claim details: all passed
