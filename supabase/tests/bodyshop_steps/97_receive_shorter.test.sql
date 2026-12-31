-- DBL-0395: step 1 asks less, the mobile number of the card counts, several types of loss, the claim mail knows the answers. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.has(r jsonb, k text) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'left') x WHERE x->>'key' = k) $$;
CREATE OR REPLACE FUNCTION pg_temp.loss(p text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.bodyshop_receive_save(9701, jsonb_build_object('loss_types', p::jsonb)) $$;

INSERT INTO public.users (id, role) VALUES ('00000000-0000-4000-a000-000000000971', 'staff');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000971', 'bodyshop_repair', true, true);
INSERT INTO public.service_reception_entries (id) VALUES (9701), (9702);
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_phone, branch, current_stage, operational_stage, payment_type, customer_group, received_at, reception_entry_id, insurance_type)
VALUES (9701, 'JC-MBTPLT-JP1-2627-009701', 'RJ14CA9701', 'A TEST', '+91 9413000001', 'JP1', 1, 1, 'insurance', 'individual', now(), 9701, 'Non-TMI'),
       (9702, 'JC-MBTPLT-JP1-2627-009702', 'RJ14CA9702', 'B TEST', '12345', 'JP1', 1, 1, 'cash', 'individual', now(), 9702, NULL);
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000000971","role":"authenticated"}', true), set_config('role', 'authenticated', true);

SELECT pg_temp.ok(NOT pg_temp.has(r, 'customer_mobile') AND NOT pg_temp.has(r, 'customer_email') AND NOT pg_temp.has(r, 'damaged_parts') AND NOT pg_temp.has(r, 'vehicle_parked')
  AND NOT pg_temp.has(r, 'third_party') AND pg_temp.has(r, 'loss_type'), 'the number of the card counts; no email, damage, parked or other party asked') FROM (SELECT public.bodyshop_receive_get(9701) r) x;
SELECT pg_temp.ok(pg_temp.has(public.bodyshop_receive_get(9702), 'customer_mobile'), 'a wrong number of the card is still asked');
SELECT pg_temp.ok(r->'details'->>'customer_mobile' = '9413000001' AND NOT pg_temp.has(r, 'loss_type') AND r->'details'->>'loss_type' = 'partial' AND r->'details'->>'third_party' = 'yes',
  'the shown number is saved for the claim form; own damage and 3rd party') FROM (SELECT pg_temp.loss('["own_damage","third_party"]') r) x;
SELECT pg_temp.ok(r->'details'->>'loss_type' = 'theft' AND r->'details'->>'third_party' = 'no', 'theft') FROM (SELECT pg_temp.loss('["theft","own_damage"]') r) x;
SELECT pg_temp.ok(r->'details'->>'loss_type' = '' AND r->'details'->>'third_party' = '', 'a body injury alone says nothing about another party') FROM (SELECT pg_temp.loss('["body_injury"]') r) x;
SELECT pg_temp.ok(pg_temp.has(pg_temp.loss('[]'), 'loss_type'), 'none chosen: asked');
SELECT pg_temp.ok(pg_temp.loss('["fire"]')->>'ok' = 'false' AND pg_temp.loss('"theft"')->>'ok' = 'false', 'unknown types are refused');
SELECT pg_temp.ok(pg_temp.has(public.bodyshop_receive_save(9701, '{"customer_email":"wrong"}'), 'customer_email') AND NOT pg_temp.has(public.bodyshop_receive_save(9701, '{"customer_email":""}'), 'customer_email'), 'only a wrong email is told');
SELECT pg_temp.ok(pg_temp.has(public.bodyshop_receive_save(9701, '{"customer_mobile":""}'), 'customer_mobile') AND NOT pg_temp.has(public.bodyshop_receive_save(9701, '{"customer_mobile":"9413000002"}'), 'customer_mobile'), 'an emptied number is asked');
-- a phone app that is not updated yet
SELECT pg_temp.ok((r->>'ok')::boolean AND NOT pg_temp.has(r, 'loss_type') AND NOT r->'details' ? 'loss_types', 'the earlier app can still save') FROM
  (SELECT public.bodyshop_receive_save(9701, '{"loss_type":"total","third_party":"no","vehicle_parked":"no","damaged_parts":["Roof"]}') r) x;
SELECT pg_temp.loss('["property"]');
SELECT pg_temp.ok(j->>'step' = '1' AND j->'receive'->>'customer_mobile' = '9413000002' AND j->'receive'->'loss_types' = '["property"]' AND j->'receive' ? 'owner_name', 'the claim mail knows the step and the answers')
  FROM (SELECT public.bodyshop_claim_intimation_get(9701) j) x;
SELECT pg_temp.ok(public.bodyshop_claim_intimation_get(9702)->>'ok' = 'true', 'also for a car without answers');
SELECT set_config('role', 'postgres', true);
ROLLBACK;
\o
\echo DBL-0395 receive shorter: all passed
