-- DBL-0238: floor job order — fitting & electrical (job 3) before rubbing & polish (job 4).
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back. Fails loudly on the first broken check.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;

CREATE TEMP TABLE _results (n serial, name text, passed boolean);
GRANT ALL ON _results TO authenticated;
GRANT USAGE ON SEQUENCE _results_n_seq TO authenticated;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_reset() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'postgres', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $$;
CREATE OR REPLACE FUNCTION pg_temp.st(p integer, t timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), t) FROM public.bodyshop_repair_cards k WHERE k.id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.job(p integer, k text, t timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE sql AS $$
  SELECT j FROM jsonb_array_elements(pg_temp.st(p, t)->'jobs') j WHERE j->>'key' = k $$;
CREATE OR REPLACE FUNCTION pg_temp.turns(p_card integer, p_rcpt text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.bodyshop_alert_log
   WHERE repair_card_id = p_card AND alert_type = 'floor_your_turn' AND recipients = p_rcpt $$;

-- people ------------------------------------------------------------------------------------------
INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000061', 'staff'),   -- floor incharge
 ('00000000-0000-4000-a000-000000000062', 'staff'),   -- rubbing (app)
 ('00000000-0000-4000-a000-000000000063', 'staff')    -- technician (app)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.test_permissions VALUES
 ('00000000-0000-4000-a000-000000000061', 'bodyshop_floor', true, true),
 ('00000000-0000-4000-a000-000000000062', 'bodyshop_floor_work', true, true),
 ('00000000-0000-4000-a000-000000000063', 'bodyshop_floor_work', true, true);
INSERT INTO public.test_employee_links VALUES
 ('00000000-0000-4000-a000-000000000061', 'INC8'),
 ('00000000-0000-4000-a000-000000000062', 'RUB8'),
 ('00000000-0000-4000-a000-000000000063', 'TEC8');
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES
 ('INC8', 'ORDER INCHARGE', 'BODY SHOP', 'FLOOR INCHARGE'), ('DEN8', 'ORDER DENTER', 'BODY SHOP', 'DENTOR'),
 ('PNT8', 'ORDER PAINTER', 'BODY SHOP', 'PAINTER'), ('TEC8', 'ORDER TECH', 'BODY SHOP', 'TECHNICIAN'),
 ('RUB8', 'ORDER RUBBER', 'BODY SHOP', 'RUBBING');

INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (81, 'JC-MBTPLT-JP1-2627-008101', 'RJ14FL0081', 'ORDER ONE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30');
UPDATE bodyshop_repair_cards SET step_started_at = '2026-12-14 09:00+05:30', damage_severity = 'medium' WHERE id = 81;
SELECT pg_temp.ok((SELECT step = 5 FROM bodyshop_repair_cards WHERE id = 81), 'setup: card 81 is at step 5');

-- the order itself --------------------------------------------------------------------------------
SELECT pg_temp.ok(bodyshop_floor_role_pipeline_step('TECHNICIAN') = 3 AND bodyshop_floor_role_pipeline_step('RUBBING') = 4,
  'order: technician is job 3, rubbing is job 4');
SELECT pg_temp.ok(bodyshop_floor_job_key(3) = 'fitting' AND bodyshop_floor_job_key(4) = 'rubbing',
  'order: JOB 3 = fitting & electrical, JOB 4 = rubbing & polish');

-- a car with all four jobs assigned ----------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000061');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(81, 'assign', 'worker', 'INC8', NULL, 'D1') r), 'assign: incharge');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(81, 'denting', 'worker', 'DEN8') r), 'assign: denter');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(81, 'painting', 'worker', 'PNT8') r), 'assign: painter');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(81, 'fitting', 'worker', 'TEC8') r), 'assign: technician');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(81, 'rubbing', 'worker', 'RUB8') r), 'assign: rubbing');
SELECT pg_temp.act_reset();

SELECT pg_temp.ok((SELECT string_agg(j->>'key', ',' ORDER BY (j->>'n')::int) FROM jsonb_array_elements(pg_temp.st(81)->'jobs') j
                    WHERE (j->>'n')::int BETWEEN 1 AND 4) = 'denting,painting,fitting,rubbing',
  'status: jobs listed denting, painting, fitting, rubbing');
SELECT pg_temp.ok(pg_temp.job(81, 'fitting')->>'n' = '3' AND pg_temp.job(81, 'rubbing')->>'n' = '4'
                  AND pg_temp.job(81, 'fitting')->'worker'->>'code' = 'TEC8' AND pg_temp.job(81, 'rubbing')->'worker'->>'code' = 'RUB8',
  'status: job 3 is the technician''s, job 4 the rubbing worker''s');

UPDATE bodyshop_assignments SET dentor_work_status = 'completed', dentor_out_ts = '2026-12-14 10:00+05:30' WHERE repair_card_id = 81;
UPDATE bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = '2026-12-14 12:00+05:30' WHERE repair_card_id = 81;

-- painting done → fitting next, rubbing waits ------------------------------------------------------
SELECT pg_temp.ok(pg_temp.st(81)->>'column' = 'fitting' AND pg_temp.st(81)->>'current_job' = 'fitting',
  'painting done → car moves to Fitting & electrical (not rubbing)');
SELECT pg_temp.ok(pg_temp.job(81, 'fitting')->>'status' = 'in_progress' AND pg_temp.job(81, 'rubbing')->>'status' = 'waiting',
  'fitting in progress, rubbing waiting');
SELECT pg_temp.ok((pg_temp.job(81, 'fitting')->>'started_at')::timestamptz = '2026-12-14 12:00+05:30',
  'fitting clock starts when painting finished');
SELECT pg_temp.ok(pg_temp.turns(81, 'employee:TEC8') = 1 AND pg_temp.turns(81, 'employee:RUB8') = 0,
  'your turn: technician told after painting, rubbing worker not yet');

DO $$ BEGIN
  UPDATE public.bodyshop_assignments SET rubbing_work_status = 'completed', rubbing_out_ts = now() WHERE repair_card_id = 81;
  RAISE EXCEPTION 'rubbing completed before fitting';
EXCEPTION WHEN check_violation THEN NULL; END $$;
SELECT pg_temp.ok(true, 'database refuses "rubbing done" while fitting is open (any writer)');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000062');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE 'Wait for the%' FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-008101', 'RUBBING') r),
  'app Start for rubbing waits for fitting');
SELECT pg_temp.ok((SELECT state = 'waiting' AND waiting_for = 'Technician' AND waiting_for_name = 'ORDER TECH' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 81),
  'rubbing worker''s My jobs says waiting for the technician');
SELECT pg_temp.ok((SELECT r->>'error' = 'This role is not active on the pipeline yet' FROM complete_bodyshop_floor_work_role('JC-MBTPLT-JP1-2627-008101', 'RUBBING') r),
  'app Done for rubbing refused while fitting is open');
SELECT pg_temp.act_reset();

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000063');
SELECT pg_temp.ok((SELECT state <> 'waiting' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 81),
  'technician''s My jobs shows the car ready');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM complete_bodyshop_floor_work_role('JC-MBTPLT-JP1-2627-008101', 'TECHNICIAN') r),
  'app Done for fitting accepted right after painting');
SELECT pg_temp.act_reset();

-- fitting done → rubbing next ------------------------------------------------------------------------
SELECT pg_temp.ok(pg_temp.st(81)->>'column' = 'rubbing' AND pg_temp.job(81, 'rubbing')->>'status' = 'in_progress',
  'fitting done → car moves to Rubbing & polish');
SELECT pg_temp.ok(pg_temp.turns(81, 'employee:RUB8') = 1, 'your turn: rubbing worker told after fitting');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000062');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM complete_bodyshop_floor_work_role('JC-MBTPLT-JP1-2627-008101', 'RUBBING') r),
  'app Done for rubbing accepted once fitting is done');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.st(81)->>'column' IN ('edp', 'qc'), 'rubbing done → past the work jobs (EDP / quality check)');

-- fitting not needed: rubbing follows painting directly -------------------------------------------------
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (82, 'JC-MBTPLT-JP1-2627-008201', 'RJ14FL0082', 'ORDER TWO', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30');
UPDATE bodyshop_repair_cards SET step_started_at = '2026-12-14 09:00+05:30', damage_severity = 'medium' WHERE id = 82;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000061');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(82, 'assign', 'worker', 'INC8', NULL, 'D1') r), 'card 82: incharge');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(82, 'denting', 'worker', NULL, 'No dents') r), 'card 82: denting not needed');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(82, 'painting', 'worker', 'PNT8') r), 'card 82: painter');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(82, 'fitting', 'worker', NULL, 'No fitting work') r), 'card 82: fitting not needed');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(82, 'rubbing', 'worker', 'RUB8') r), 'card 82: rubbing');
SELECT pg_temp.act_reset();
UPDATE bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = now() WHERE repair_card_id = 82;
SELECT pg_temp.ok(pg_temp.st(82)->>'column' = 'rubbing' AND pg_temp.job(82, 'fitting')->>'status' = 'not_needed',
  'fitting not needed → rubbing follows painting');

\o
SELECT count(*) AS job_order_checks_passed FROM _results WHERE passed;
ROLLBACK;
