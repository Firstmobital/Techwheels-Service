-- DBL-0267: an admin can correct the floor work after it is finished; nobody else can.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE TEMP TABLE _results (n serial, name text, passed boolean);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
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

-- DBL-0304: an RPC whose error is raised (as the app sees it: { ok: false, error })
CREATE OR REPLACE FUNCTION pg_temp.qc_try(p_card integer) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN RETURN bodyshop_floor_qc(p_card, true);
EXCEPTION WHEN raise_exception THEN RETURN jsonb_build_object('ok', false, 'error', SQLERRM); END $$;

INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000091', 'admin'), ('00000000-0000-4000-a000-000000000092', 'staff');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000092', 'bodyshop_floor', true, true);
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES
 ('INC9', 'ADM INCHARGE', 'BODY SHOP', 'FLOOR INCHARGE'), ('DEN9', 'ADM DENTER', 'BODY SHOP', 'DENTOR'),
 ('DEN9B', 'ADM DENTER TWO', 'BODY SHOP', 'DENTOR'), ('PNT9', 'ADM PAINTER', 'BODY SHOP', 'PAINTER');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (91, 'JC-MBTPLT-JP1-2627-009101', 'RJ14FL0091', 'ADM ONE', 'JP1', 11, 'cash', 'individual', '2026-12-10 10:00+05:30');
UPDATE bodyshop_repair_cards SET bodyshop_floor = NULL WHERE id = 91;
SELECT pg_temp.ok((SELECT step = 5 FROM bodyshop_repair_cards WHERE id = 91), 'setup: step 5');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_floor_assign(91, 'assign', 'worker', 'INC9', NULL, 'D1'), 'incharge');
SELECT pg_temp.good(bodyshop_floor_assign(91, 'denting', 'worker', 'DEN9'), 'denter');
SELECT pg_temp.good(bodyshop_floor_assign(91, 'rubbing', 'worker', NULL, 'No work'), 'rubbing skipped');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT dentor_work_status = 'work_inprocess' AND dentor_out_ts IS NULL FROM bodyshop_assignments WHERE repair_card_id = 91),
  'a normal assignment still starts the job');
UPDATE bodyshop_assignments SET dentor_work_status = 'completed', dentor_out_ts = '2026-12-14 10:00+05:30' WHERE repair_card_id = 91;

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_floor_assign(91, 'denting', 'worker', 'DEN9B'), 'admin corrects a done job');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT dentor_employee_code = 'DEN9B' AND dentor_work_status = 'completed' AND dentor_out_ts = '2026-12-14 10:00+05:30'
                     FROM bodyshop_assignments WHERE repair_card_id = 91), 'the done job stays done, same finish time');

-- closed by exception, no floor, no QC: the state of the reported car
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_floor_exception_done(91, 'Only a small dent'), 'exception');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000092');
SELECT pg_temp.ok(bodyshop_floor_assign(91, 'painting', 'worker', 'PNT9')->>'error' LIKE '%already finished%', 'staff: assign refused');
SELECT pg_temp.ok(bodyshop_floor_add_extra(91, 'denting', 'worker', 'DEN9')->>'error' LIKE '%already finished%', 'staff: extra refused');
SELECT pg_temp.ok(bodyshop_floor_qc(91, true)->>'error' LIKE '%already passed%', 'staff: late QC refused');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_floor_set_floor(91, 'Floor 3'), 'admin sets the floor');
SELECT pg_temp.good(bodyshop_floor_add_extra(91, 'denting', 'worker', 'DEN9'), 'admin adds an extra');
SELECT pg_temp.good(bodyshop_floor_remove_extra(91, 'denting', 'worker', 'DEN9'), 'admin removes an extra');
SELECT pg_temp.good(bodyshop_floor_assign(91, 'painting', 'worker', 'PNT9'), 'admin names the painter');
SELECT pg_temp.good(bodyshop_floor_assign(91, 'fitting', 'worker', NULL, 'No fitting'), 'admin marks fitting not needed');
SELECT pg_temp.ok(NOT (bodyshop_floor_qc(91, false, 'dust', 'painting')->>'ok')::boolean, 'a late QC fail is still refused');
SELECT pg_temp.ok(pg_temp.qc_try(91)->>'error' LIKE '%5. EDP (estimate update)%', 'DBL-0304: a late pass also needs the EDP name');
SELECT pg_temp.act_reset();
UPDATE bodyshop_assignments SET edp_employee_code = 'INC9', edp_employee_name = 'ADM INCHARGE', edp_work_status = 'work_inprocess' WHERE repair_card_id = 91;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_floor_qc(91, true), 'admin records the QC pass');
SELECT pg_temp.ok(bodyshop_floor_qc(91, true)->>'error' LIKE '%already passed%', 'a second pass is refused');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT painter_work_status = 'completed' AND painter_out_ts = bs_floor_completed_at
                          AND bs_floor_completed_by LIKE '%(exception)' FROM bodyshop_assignments WHERE repair_card_id = 91),
  'painter done at the finish time; the exception record is kept');
SELECT pg_temp.ok((SELECT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(bodyshop_step_missing_for_card(c, 5)) m
                                       WHERE m->>'key' IN ('floor_team', 'floor_roles_done', 'qc_passed'))
                     FROM bodyshop_repair_cards c WHERE id = 91), 'step 5 no longer waits for floor or QC');

-- exception with an open job: naming a later person must not trip the job-order rule
UPDATE bodyshop_assignments SET dentor_work_status = 'work_inprocess', dentor_out_ts = NULL WHERE repair_card_id = 91;
UPDATE bodyshop_assignments SET rubbing_employee_code = NULL, rubbing_work_status = NULL WHERE repair_card_id = 91;
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES ('RUB9', 'ADM RUBBER', 'BODY SHOP', 'RUBBING');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_floor_assign(91, 'rubbing', 'worker', 'RUB9'), 'later job named while an earlier one was left open');
SELECT pg_temp.act_reset();
\o
SELECT count(*) AS admin_edit_checks_passed FROM _results WHERE passed;
ROLLBACK;
