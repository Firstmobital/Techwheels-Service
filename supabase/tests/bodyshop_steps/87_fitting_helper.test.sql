-- DBL-0306: Denter helper on job 3 "Fitting & electrical" (floor role FITTING_HELPER, columns fitting_helper_*).
-- Run with supabase/tests/bodyshop_steps/run_local.sh (from the repo root). One transaction, rolled back.
-- Fails loudly on the first broken check.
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
CREATE OR REPLACE FUNCTION pg_temp.good(r jsonb, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_temp.ok((r->>'ok')::boolean, p_name || ' ' || coalesce(r->>'error', '')); END $$;
CREATE OR REPLACE FUNCTION pg_temp.st(p integer, t timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), t) FROM public.bodyshop_repair_cards k WHERE k.id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.job(p integer, k text, t timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE sql AS $$
  SELECT j FROM jsonb_array_elements(pg_temp.st(p, t)->'jobs') j WHERE j->>'key' = k $$;
CREATE OR REPLACE FUNCTION pg_temp.ba(p integer) RETURNS public.bodyshop_assignments LANGUAGE sql AS $$
  SELECT * FROM public.bodyshop_assignments WHERE repair_card_id = p AND is_active ORDER BY id DESC LIMIT 1 $$;
CREATE OR REPLACE FUNCTION pg_temp.turns(p_card integer, p_rcpt text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.bodyshop_alert_log
   WHERE repair_card_id = p_card AND alert_type = 'floor_your_turn' AND recipients = p_rcpt $$;
-- the status JSON with fitting's has_helper put back to false (the one intended difference for every car)
CREATE OR REPLACE FUNCTION pg_temp.as_before(s jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_set(s, '{jobs}', (SELECT jsonb_agg(CASE WHEN j->>'key' = 'fitting' THEN jsonb_set(j, '{has_helper}', 'false') ELSE j END ORDER BY o)
                                   FROM jsonb_array_elements(s->'jobs') WITH ORDINALITY x(j, o))) $$;
CREATE OR REPLACE FUNCTION pg_temp.jobs_of(s jsonb, VARIADIC k text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_agg(j ORDER BY o) FROM jsonb_array_elements(s->'jobs') WITH ORDINALITY x(j, o) WHERE j->>'key' = ANY (k) $$;

-- schema ---------------------------------------------------------------------------------------------
SELECT pg_temp.ok((SELECT count(*) = 7 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'bodyshop_assignments' AND column_name LIKE 'fitting_helper%'),
  'schema: seven fitting_helper_* columns');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM pg_constraint WHERE conname = 'bodyshop_assignments_fitting_helper_work_status_check'),
  'schema: one status check on the new column (migration ran twice)');
SELECT pg_temp.ok((SELECT convalidated AND pg_get_constraintdef(oid) LIKE '%FITTING_HELPER%' AND pg_get_constraintdef(oid) LIKE '%RUBBING%'
                          AND pg_get_constraintdef(oid) LIKE '%DENTOR_HELPER%' AND pg_get_constraintdef(oid) LIKE '%PAINTER_HELPER%'
                     FROM pg_constraint WHERE conrelid = 'public.bodyshop_floor_role_events'::regclass
                      AND conname = 'bodyshop_floor_role_events_floor_role_check'),
  'role events check: validated, old roles kept, FITTING_HELPER added');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM pg_constraint WHERE conrelid = 'public.bodyshop_floor_role_events'::regclass AND contype = 'c'
                      AND pg_get_constraintdef(oid) LIKE '%floor_role%'), 'role events: one role check, not two');
DO $$ BEGIN
  INSERT INTO public.bodyshop_floor_role_events (assignment_id, job_card_number, floor_role, event) VALUES (1, 'X', 'COOK', 'start');
  RAISE EXCEPTION 'unknown role accepted';
EXCEPTION WHEN check_violation THEN NULL; END $$;
SELECT pg_temp.ok(true, 'role events: an unknown role is still refused');
DO $$ BEGIN
  INSERT INTO public.bodyshop_assignments (job_card_number, fitting_helper_work_status) VALUES ('JC-CHECK-087', 'started');
  RAISE EXCEPTION 'bad status accepted';
EXCEPTION WHEN check_violation THEN NULL; END $$;
SELECT pg_temp.ok(true, 'fitting helper status: only work_inprocess / hold / completed / not_required');
SELECT pg_temp.ok(bodyshop_floor_role_pipeline_step('FITTING_HELPER') = 3 AND bodyshop_floor_role_pipeline_step('TECHNICIAN') = 3
                  AND bodyshop_floor_role_pipeline_step('RUBBING') = 4 AND bodyshop_floor_role_pipeline_step('DENTOR_HELPER') = 1,
  'job order: fitting helper is job 3 with the technician; other roles unchanged');
SELECT pg_temp.ok(bodyshop_floor_role_label('FITTING_HELPER') = 'Fitting helper' AND bodyshop_floor_role_label('DENTOR_HELPER') = 'Denter helper',
  'labels: Fitting helper; Denter helper unchanged');

-- people ------------------------------------------------------------------------------------------------
INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000871', 'staff'),   -- floor incharge
 ('00000000-0000-4000-a000-000000000872', 'staff'),   -- fitting helper (app)
 ('00000000-0000-4000-a000-000000000873', 'staff')    -- technician (app)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.test_permissions VALUES
 ('00000000-0000-4000-a000-000000000871', 'bodyshop_floor', true, true),
 ('00000000-0000-4000-a000-000000000872', 'bodyshop_floor_work', true, true),
 ('00000000-0000-4000-a000-000000000873', 'bodyshop_floor_work', true, true);
INSERT INTO public.test_employee_links VALUES
 ('00000000-0000-4000-a000-000000000871', 'INC87'),
 ('00000000-0000-4000-a000-000000000872', 'DH87'),
 ('00000000-0000-4000-a000-000000000873', 'TEC87');
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES
 ('INC87', 'FIT INCHARGE', 'BODY SHOP', 'FLOOR INCHARGE'), ('DEN87', 'FIT DENTER', 'BODY SHOP', 'DENTOR'),
 ('DEN87B', 'FIT DENTER TWO', 'BODY SHOP', 'DENTOR'), ('PNT87', 'FIT PAINTER', 'BODY SHOP', 'PAINTER'),
 ('TEC87', 'FIT TECH', 'BODY SHOP', 'TECHNICIAN'), ('RUB87', 'FIT RUBBER', 'BODY SHOP', 'RUBBING'),
 ('DH87', 'FIT HELPER', 'BODY SHOP', 'DENTOR_HELPER'), ('DH87B', 'DENT HELPER', 'BODY SHOP', 'DENTOR_HELPER'),
 ('EDP87', 'FIT EDP', 'BODY SHOP', 'EDP');

INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (871, 'JC-MBTPLT-JP1-2627-087101', 'RJ14FL0871', 'FIT ONE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30'),
       (872, 'JC-MBTPLT-JP1-2627-087201', 'RJ14FL0872', 'FIT TWO', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30'),
       (873, 'JC-MBTPLT-JP1-2627-087301', 'RJ14FL0873', 'FIT THREE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30');
UPDATE bodyshop_repair_cards SET step_started_at = '2026-12-14 09:00+05:30', damage_severity = 'medium' WHERE id IN (871, 872, 873);
SELECT pg_temp.ok((SELECT bool_and(step = 5) FROM bodyshop_repair_cards WHERE id IN (871, 872, 873)), 'setup: cards at step 5');

-- car 871: full team with a fitting helper; car 872: same kind of team, no fitting helper -------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000871');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'assign', 'worker', 'INC87', NULL, 'D1'), '871 incharge');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'denting', 'worker', 'DEN87'), '871 denter');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'denting', 'helper', 'DH87B'), '871 denting helper');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'painting', 'worker', 'PNT87'), '871 painter');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'fitting', 'worker', 'TEC87'), '871 technician');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'fitting', 'helper', 'dh87'), 'assign: fitting:helper accepted');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'rubbing', 'worker', 'RUB87'), '871 rubbing');
SELECT pg_temp.good(bodyshop_floor_assign(872, 'assign', 'worker', 'INC87', NULL, 'D1'), '872 incharge');
SELECT pg_temp.good(bodyshop_floor_assign(872, 'denting', 'worker', 'DEN87'), '872 denter');
SELECT pg_temp.good(bodyshop_floor_assign(872, 'denting', 'helper', 'DH87B'), '872 denting helper');
SELECT pg_temp.good(bodyshop_floor_assign(872, 'painting', 'worker', 'PNT87'), '872 painter');
SELECT pg_temp.good(bodyshop_floor_assign(872, 'painting', 'helper', 'DH87B'), '872 painting helper');
SELECT pg_temp.good(bodyshop_floor_assign(872, 'fitting', 'worker', 'TEC87'), '872 technician');
SELECT pg_temp.good(bodyshop_floor_assign(872, 'rubbing', 'worker', NULL, 'No rubbing'), '872 rubbing not needed');
SELECT pg_temp.good(bodyshop_floor_add_extra(872, 'denting', 'worker', 'DEN87B'), '872 extra denter');
SELECT pg_temp.ok(bodyshop_floor_add_extra(871, 'fitting', 'helper', 'DH87B')->>'error' = 'This job cannot have extra workers.',
  'no "add another helper" on fitting (extras unchanged)');
SELECT pg_temp.act_reset();

SELECT pg_temp.ok((SELECT fitting_helper_employee_code = 'DH87' AND fitting_helper_employee_name = 'FIT HELPER'
                          AND fitting_helper_work_status = 'work_inprocess' AND fitting_helper_in_ts IS NOT NULL AND fitting_helper_out_ts IS NULL
                     FROM bodyshop_assignments WHERE repair_card_id = 871 AND is_active), 'assign: code, name, status and start time saved');
SELECT pg_temp.ok((SELECT dentor_helper_employee_code = 'DH87B' AND technician_employee_code = 'TEC87' AND painter_helper_employee_code IS NULL
                     FROM bodyshop_assignments WHERE repair_card_id = 871 AND is_active), 'assign: denting helper and technician untouched');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_floor_history WHERE repair_card_id = 871 AND job_key = 'fitting'
                      AND what = 'Fitting helper: FIT HELPER' AND detail->>'role' = 'FITTING_HELPER'),
  'history: "Fitting helper: FIT HELPER" under fitting');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM bodyshop_floor_support_assignments WHERE upper(support_role) = 'FITTING_HELPER'),
  'no support rows written for the fitting helper');

-- status JSON -------------------------------------------------------------------------------------------
SELECT pg_temp.ok((pg_temp.job(871, 'fitting')->>'has_helper')::boolean
                  AND pg_temp.job(871, 'fitting')->'helper'->>'code' = 'DH87' AND pg_temp.job(871, 'fitting')->'helper'->>'role' = 'FITTING_HELPER'
                  AND pg_temp.job(871, 'fitting')->'helper'->>'name' = 'FIT HELPER' AND pg_temp.job(871, 'fitting')->'worker'->>'code' = 'TEC87',
  'status: fitting shows the technician and the fitting helper');
SELECT pg_temp.ok((pg_temp.st(871)->'crew'->>'workers')::int = 6 AND (pg_temp.st(872)->'crew'->>'workers')::int = 5,
  'status: crew counts the fitting helper (871: 2+1+2+1; 872: 2+2+1+0)');
SELECT pg_temp.ok((pg_temp.job(872, 'fitting')->>'has_helper')::boolean AND pg_temp.job(872, 'fitting')->'helper' = 'null'::jsonb,
  'status: a car without a fitting helper shows an empty helper slot');
SELECT pg_temp.ok(NOT (pg_temp.job(871, 'rubbing')->>'has_helper')::boolean AND (pg_temp.job(871, 'denting')->>'has_helper')::boolean
                  AND (pg_temp.job(871, 'painting')->>'has_helper')::boolean AND pg_temp.job(871, 'denting')->'helper'->>'role' = 'DENTOR_HELPER',
  'status: denting / painting helpers unchanged, rubbing still has none');

-- regression: the status JSON of the old functions (DBL-0238) and the new ones -------------------------------
UPDATE bodyshop_assignments SET dentor_work_status = 'completed', dentor_out_ts = '2026-12-14 11:00+05:30' WHERE repair_card_id = 872 AND is_active;
CREATE TEMP TABLE _new AS SELECT now() AS t, pg_temp.st(871) AS s871, pg_temp.st(872) AS s872, pg_temp.st(873) AS s873,
  public._bodyshop_floor_active_cars_of('DEN87') AS c_den, public._bodyshop_floor_active_cars_of('DH87B') AS c_dh;
SAVEPOINT before_old;
\i supabase/migrations/20261225150000_bodyshop_floor_fitting_before_rubbing_DBL_0238.sql
\o /dev/null
SELECT pg_temp.st(871)::text AS old871, pg_temp.st(872)::text AS old872, pg_temp.st(873)::text AS old873,
       public._bodyshop_floor_active_cars_of('DEN87')::text AS old_c_den, public._bodyshop_floor_active_cars_of('DH87B')::text AS old_c_dh \gset
ROLLBACK TO SAVEPOINT before_old;
SELECT pg_temp.ok(bodyshop_floor_role_pipeline_step('FITTING_HELPER') = 3, 'regression setup: new functions back after the comparison');
SELECT pg_temp.ok((SELECT pg_temp.as_before(s872) = :'old872'::jsonb FROM _new),
  'regression: car without a fitting helper — status JSON identical except fitting has_helper');
SELECT pg_temp.ok((SELECT pg_temp.as_before(s873) = :'old873'::jsonb FROM _new),
  'regression: car with no team yet — status JSON identical except fitting has_helper');
SELECT pg_temp.ok((SELECT s872 <> :'old872'::jsonb AND NOT (:'old872'::jsonb #> '{jobs,3,has_helper}')::boolean FROM _new),
  'regression: the only change is has_helper false → true');
SELECT pg_temp.ok((SELECT pg_temp.jobs_of(s871, 'assign', 'denting', 'painting') = pg_temp.jobs_of(:'old871'::jsonb, 'assign', 'denting', 'painting') FROM _new),
  'regression: on a car with a fitting helper, assign / denting / painting are unchanged');
SELECT pg_temp.ok((SELECT pg_temp.job(872, 'denting', t)->'extra' = '[{"code": "DEN87B", "name": "FIT DENTER TWO", "role": "DENTOR"}]'::jsonb FROM _new),
  'regression: extras unchanged');
SELECT pg_temp.ok((SELECT c_den::text = :'old_c_den' AND c_dh::text = :'old_c_dh' FROM _new),
  'regression: car limits of other people unchanged');

-- car limit (D3: the person's own number; no job-level number for the fitting helper) -----------------------
INSERT INTO public.bodyshop_floor_work_limits (scope, key, max_active_cars) VALUES ('person', 'DH87', 1), ('role', 'DENTOR_HELPER', 2);
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('DH87') = ARRAY[871], 'limit: the helper''s fitting car counts as active');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000871');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'code' = 'limit_reached' AND r->>'error' LIKE 'Fit Helper already has 1 active car (limit 1)%'
                     FROM bodyshop_floor_assign(873, 'fitting', 'helper', 'DH87') r), 'limit: a second car refused at the person''s limit');
SELECT pg_temp.good(bodyshop_floor_assign(871, 'fitting', 'helper', 'DH87'), 'limit: same car again is fine');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'code' = 'limit_reached'
                     FROM bodyshop_floor_assign(873, 'denting', 'helper', 'DH87B') r),
  'limit: denting helper job limit (2) still applies on the denting slot');
SELECT pg_temp.good(bodyshop_floor_assign(873, 'fitting', 'helper', 'DH87B'), 'limit: the denting helper job number is not used for the fitting slot');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('DH87B') = ARRAY[871, 872, 873], 'limit / Team load: the fitting car is counted');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000871');
-- "No helper"
SELECT pg_temp.good(bodyshop_floor_assign(873, 'fitting', 'helper', NULL), 'no helper: accepted without a reason');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT fitting_helper_employee_code IS NULL AND fitting_helper_work_status IS NULL
                     FROM bodyshop_assignments WHERE repair_card_id = 873 AND is_active), 'no helper: slot cleared to empty');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_floor_history WHERE repair_card_id = 873 AND what = 'Fitting helper removed'),
  'no helper: history says removed');
SELECT pg_temp.ok(pg_temp.job(873, 'fitting')->'helper' = 'null'::jsonb AND NOT (pg_temp.job(873, 'fitting')->>'worker_not_needed')::boolean,
  'no helper: fitting job not marked not needed');
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('DH87B') = ARRAY[871, 872], 'no helper: the car no longer counts');
DELETE FROM public.bodyshop_floor_work_limits WHERE key IN ('DH87', 'DENTOR_HELPER');

-- job order: the helper waits for denting and painting ---------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000872');
SELECT pg_temp.ok((SELECT floor_role = 'FITTING_HELPER' AND role_label = 'Fitting helper' AND state = 'waiting' AND waiting_for = 'Denter'
                     FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 871), 'My jobs: the helper sees the car, waiting for the denter');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' = 'Wait for the denter to finish first.'
                     FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-087101', 'FITTING_HELPER') r), 'Start: waits for denting');
SELECT pg_temp.ok((SELECT r->>'error' = 'This role is not active on the pipeline yet'
                     FROM complete_bodyshop_floor_work_role('JC-MBTPLT-JP1-2627-087101', 'FITTING_HELPER') r), 'Done: refused before its turn');
SELECT pg_temp.act_reset();
UPDATE bodyshop_assignments SET dentor_work_status = 'completed', dentor_out_ts = '2026-12-14 10:00+05:30',
       dentor_helper_work_status = 'completed', dentor_helper_out_ts = '2026-12-14 10:00+05:30' WHERE repair_card_id = 871 AND is_active;
DO $$ BEGIN
  UPDATE public.bodyshop_assignments SET fitting_helper_work_status = 'completed', fitting_helper_out_ts = now() WHERE repair_card_id = 871 AND is_active;
  RAISE EXCEPTION 'fitting helper completed before painting';
EXCEPTION WHEN check_violation THEN NULL; END $$;
SELECT pg_temp.ok(true, 'job order: database refuses "fitting helper done" while painting is open (any writer)');
SELECT pg_temp.ok(pg_temp.turns(871, 'employee:DH87') = 0, 'your turn: not yet for the fitting helper');
UPDATE bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = '2026-12-14 12:00+05:30' WHERE repair_card_id = 871 AND is_active;
SELECT pg_temp.ok(pg_temp.turns(871, 'employee:DH87') = 1 AND pg_temp.turns(871, 'employee:TEC87') = 1,
  'your turn: the fitting helper and the technician are told after painting');
SELECT pg_temp.ok(pg_temp.st(871)->>'column' = 'fitting' AND pg_temp.job(871, 'fitting')->>'status' = 'in_progress',
  'car moves to fitting');

-- the helper's own app: Start, Problem, Done -------------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000872');
SELECT pg_temp.good(bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-087101', 'FITTING_HELPER'), 'Start: accepted');
SELECT pg_temp.ok((SELECT state = 'in_progress' AND started_at IS NOT NULL FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 871),
  'My jobs: in progress after Start');
SELECT pg_temp.good(bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-087101', 'FITTING_HELPER', 'need_part', 'Clip'), 'Problem: accepted');
SELECT pg_temp.ok(bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-087101', 'DENTOR_HELPER')->>'error' = 'This job is not assigned to you.',
  'Start: the helper cannot use the denting helper slot of the same car');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT count(*) = 2 FROM bodyshop_floor_role_events WHERE job_card_number = 'JC-MBTPLT-JP1-2627-087101'
                      AND floor_role = 'FITTING_HELPER' AND employee_code = 'DH87'), 'role events: start and problem saved');
SELECT pg_temp.ok((SELECT hold_reason_code = 'parts' AND hold_note LIKE '%(Fitting helper)' FROM bodyshop_repair_cards WHERE id = 871),
  'Problem: car on hold, note names the fitting helper');
UPDATE bodyshop_repair_cards SET hold_reason_code = NULL, hold_note = NULL WHERE id = 871;

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000873');
SELECT pg_temp.good(complete_bodyshop_floor_work_role('JC-MBTPLT-JP1-2627-087101', 'TECHNICIAN'), 'technician Done');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.job(871, 'fitting')->>'status' = 'in_progress' AND pg_temp.st(871)->>'column' = 'fitting',
  'fitting is not done while the helper is still working');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000872');
SELECT pg_temp.good(complete_bodyshop_floor_work_role('JC-MBTPLT-JP1-2627-087101', 'FITTING_HELPER', 'helper@example.test'), 'helper Done');
SELECT pg_temp.ok((SELECT state = 'done' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 871), 'My jobs: done');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT fitting_helper_work_status = 'completed' AND fitting_helper_out_ts IS NOT NULL AND fitting_helper_completed_by = 'helper@example.test'
                          AND technician_work_status = 'completed'
                     FROM bodyshop_assignments WHERE repair_card_id = 871 AND is_active), 'Done: status, time and who saved');
SELECT pg_temp.ok(pg_temp.job(871, 'fitting')->>'status' = 'done' AND pg_temp.st(871)->>'column' = 'rubbing'
                  AND (pg_temp.job(871, 'fitting')->>'done_at')::timestamptz = greatest((pg_temp.ba(871)).technician_out_ts, (pg_temp.ba(871)).fitting_helper_out_ts),
  'fitting done when both are done; done time = the later one');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_floor_history WHERE repair_card_id = 871 AND what = 'Fitting helper done' AND source = 'app'),
  'history: "Fitting helper done" from the app');

-- quality check fail back to fitting reopens both -------------------------------------------------------------
UPDATE bodyshop_assignments SET rubbing_work_status = 'completed', rubbing_out_ts = now() WHERE repair_card_id = 871 AND is_active;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000871');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND r->>'back_to' = 'fitting' FROM bodyshop_floor_qc(871, false, 'fitting_gap', 'fitting') r),
  'QC fail sent back to fitting');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT technician_work_status = 'work_inprocess' AND technician_out_ts IS NULL
                          AND fitting_helper_work_status = 'work_inprocess' AND fitting_helper_out_ts IS NULL
                          AND rubbing_work_status = 'completed' AND painter_work_status = 'completed'
                     FROM bodyshop_assignments WHERE repair_card_id = 871 AND is_active), 'QC fail: technician and fitting helper reopened, others kept');
SELECT pg_temp.ok((SELECT array_agg(floor_role ORDER BY floor_role) = ARRAY['TECHNICIAN'] FROM bodyshop_floor_worker_role_qc
                    WHERE job_card_number = 'JC-MBTPLT-JP1-2627-087101'), 'QC fail: old per-role QC table gets the technician only');
SELECT pg_temp.ok(pg_temp.st(871)->>'column' = 'fitting', 'QC fail: car back in fitting');

\o
SELECT count(*) AS fitting_helper_checks_passed FROM _results WHERE passed;
ROLLBACK;
