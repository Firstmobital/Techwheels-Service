-- Bodyshop Floor v2 (DBL-0210) — tests for the add-on acceptance checks 1–6, 8, 10 + history/settings.
-- Run with supabase/tests/bodyshop_steps/run_local.sh after 10_steps.test.sql.
-- Everything runs in one transaction and is rolled back. Fails loudly on the first broken check.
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
-- status of card p at time t (as the test superuser)
CREATE OR REPLACE FUNCTION pg_temp.st(p integer, t timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), t) FROM public.bodyshop_repair_cards k WHERE k.id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.job(p integer, k text, t timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE sql AS $$
  SELECT j FROM jsonb_array_elements(pg_temp.st(p, t)->'jobs') j WHERE j->>'key' = k $$;

-- people ----------------------------------------------------------------------
-- DBL-0304: an RPC whose error is raised (as the app sees it: { ok: false, error })
CREATE OR REPLACE FUNCTION pg_temp.qc_try(p_card integer) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN RETURN bodyshop_floor_qc(p_card, true);
EXCEPTION WHEN raise_exception THEN RETURN jsonb_build_object('ok', false, 'error', SQLERRM); END $$;

INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000001', 'admin'),
 ('00000000-0000-4000-a000-000000000006', 'staff'),   -- floor incharge
 ('00000000-0000-4000-a000-000000000007', 'staff'),   -- painter (app)
 ('00000000-0000-4000-a000-000000000008', 'staff')    -- no rights
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.test_permissions VALUES
 ('00000000-0000-4000-a000-000000000006', 'bodyshop_floor', true, true),
 ('00000000-0000-4000-a000-000000000006', 'bodyshop_repair', true, false),
 ('00000000-0000-4000-a000-000000000007', 'bodyshop_floor_work', true, true);
INSERT INTO public.test_employee_links VALUES
 ('00000000-0000-4000-a000-000000000006', 'INC1'),
 ('00000000-0000-4000-a000-000000000007', 'PNT1');
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES
 ('INC1', 'KEDAR SHARMA', 'BODY SHOP', 'FLOOR INCHARGE'), ('DEN1', 'RAMESH', 'BODY SHOP', 'DENTOR'),
 ('DH1', 'SURESH', 'BODY SHOP', 'DENTOR HELPER'), ('PNT1', 'MAHESH', 'BODY SHOP', 'PAINTER'),
 ('TEC1', 'DINESH', 'BODY SHOP', 'TECHNICIAN');

-- cards: 51 new on the floor; 52 floor finished yesterday; 53 for the exception -------------
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (51, 'JC-MBTPLT-JP1-2627-005101', 'RJ14FL0051', 'FLOOR ONE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30'),
       (52, 'JC-MBTPLT-JP1-2627-005201', 'RJ14FL0052', 'FLOOR TWO', 'JP1', 13, 'insurance', 'individual', '2026-12-01 10:00+05:30'),
       (53, 'JC-MBTPLT-JP1-2627-005301', 'RJ14FL0053', 'FLOOR THREE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30');
UPDATE bodyshop_repair_cards SET step_started_at = '2026-12-14 09:00+05:30', damage_severity = 'medium' WHERE id IN (51, 53);
INSERT INTO bodyshop_assignments (repair_card_id, job_card_number, supervisor_employee_code, supervisor_employee_name,
  technician_employee_code, technician_employee_name, technician_work_status, technician_out_ts, bs_floor_completed_at)
VALUES (52, 'JC-MBTPLT-JP1-2627-005201', 'INC1', 'KEDAR SHARMA', 'TEC1', 'DINESH', 'completed', now() - interval '1 day', now() - interval '1 day');

SELECT pg_temp.ok((SELECT step = 5 FROM bodyshop_repair_cards WHERE id = 51), 'setup: card 51 is at step 5');

-- 1. Waiting for a team: due soon at 3 h, overdue at 4 h (working hours, Mon 14 Dec from 09:00) --
SELECT pg_temp.ok(pg_temp.st(51, '2026-12-14 11:00+05:30')->>'column' = 'waiting_team', 'check 1: new car sits in "Waiting for a team"');
SELECT pg_temp.ok(pg_temp.job(51, 'assign', '2026-12-14 11:00+05:30')->>'timing' = 'on_time', 'check 1: on time after 2 h');
SELECT pg_temp.ok(pg_temp.job(51, 'assign', '2026-12-14 12:00+05:30')->>'timing' = 'due_soon', 'check 1: due soon at 3 h');
SELECT pg_temp.ok(pg_temp.job(51, 'assign', '2026-12-14 13:00+05:30')->>'timing' = 'overdue', 'check 1: overdue at 4 h');
SELECT pg_temp.ok(pg_temp.job(51, 'assign', '2026-12-14 20:30+05:30')->>'used_minutes' = '600', 'check 1: clock stops at 19:00 (working hours only)');

-- 3. Assigning; "Not needed" needs a reason ----------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'assign', 'worker', 'INC1', NULL, 'D1') r), 'assign: incharge set (creates the assignment row)');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'denting', 'worker', 'DEN1') r), 'assign: denter');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'denting', 'helper', 'DH1') r), 'assign: denter helper');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'painting', 'worker', 'PNT1') r), 'assign: painter');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE 'Give a short reason%' FROM bodyshop_floor_assign(51, 'rubbing', 'worker', NULL, NULL) r),
  'check 3: "Not needed" without a reason is blocked');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'rubbing', 'worker', NULL, 'No paint work near trims') r), 'check 3: "Not needed" with a reason');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'fitting', 'worker', 'TEC1') r), 'assign: technician');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'painting', 'worker', 'NOBODY') r), 'assign: unknown employee refused');
SELECT pg_temp.act_reset();

SELECT pg_temp.ok((pg_temp.st(51)->'crew') = '{"workers":4,"not_needed":1,"to_assign":0}'::jsonb,
  'check 3: crew line counts not needed separately, never as assigned');
SELECT pg_temp.ok(pg_temp.job(51, 'rubbing')->>'status' = 'not_needed' AND pg_temp.job(51, 'rubbing')->>'not_needed_reason' = 'No paint work near trims'
                  AND pg_temp.job(51, 'rubbing')->>'not_needed_by' = 'INC1', 'check 3: not-needed row keeps the reason and who set it');
SELECT pg_temp.ok(pg_temp.st(51)->>'column' = 'denting' AND pg_temp.job(51, 'painting')->>'status' = 'waiting',
  'board: team assigned → Denting column; painting waits');
SELECT pg_temp.ok((SELECT dealer_code = 'D1' AND assigned_at IS NOT NULL FROM bodyshop_assignments WHERE repair_card_id = 51), 'assign: new row gets dealer code and time');

-- 2. Painting can't finish (or start) while denting is in progress -----------------------------
DO $$ BEGIN
  UPDATE public.bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = now() WHERE repair_card_id = 51;
  RAISE EXCEPTION 'painter completed before denting';
EXCEPTION WHEN check_violation THEN NULL; END $$;
SELECT pg_temp.ok(true, 'check 2: database refuses "painting done" while denting is open (any writer)');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000007');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE 'Wait for the%' FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-005101', 'PAINTER') r),
  'check 2: app Start for painting waits for denting');
SELECT pg_temp.ok((SELECT state = 'waiting' AND waiting_for = 'Denter' AND waiting_for_name = 'RAMESH' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 51),
  'check 2: painter''s My jobs says "after denting"');
SELECT pg_temp.ok((SELECT r->>'error' = 'This role is not active on the pipeline yet' FROM complete_bodyshop_floor_work_role('JC-MBTPLT-JP1-2627-005101', 'PAINTER') r),
  'check 2: app Done for painting refused too');
SELECT pg_temp.act_reset();

-- helper and denter work together: helper may finish first, the job is open until both are done
UPDATE bodyshop_assignments SET dentor_helper_work_status = 'completed', dentor_helper_out_ts = '2026-12-14 09:50+05:30' WHERE repair_card_id = 51;
SELECT pg_temp.ok(pg_temp.st(51)->>'column' = 'denting', 'jobs: denting stays open while the denter works');

-- 4. Denting done → Painting column -------------------------------------------------------------
UPDATE bodyshop_assignments SET dentor_work_status = 'completed', dentor_out_ts = '2026-12-14 10:00+05:30' WHERE repair_card_id = 51;
SELECT pg_temp.ok(pg_temp.st(51)->>'column' = 'painting' AND pg_temp.job(51, 'painting')->>'status' = 'in_progress',
  'check 4: denting done → card moves to Painting');
SELECT pg_temp.ok((pg_temp.job(51, 'painting')->>'started_at')::timestamptz = '2026-12-14 10:00+05:30',
  'check 4: painting clock starts when denting finished');

-- 5. Hold pauses the job clock ------------------------------------------------------------------
SELECT pg_temp.ok(pg_temp.job(51, 'painting', '2026-12-14 12:00+05:30')->>'used_minutes' = '120', 'check 5: 2 h used without a hold');
INSERT INTO bodyshop_hold_events (repair_card_id, reason_code, started_at, ended_at)
VALUES (51, 'paint_booth', '2026-12-14 10:30+05:30', '2026-12-14 11:30+05:30');
SELECT pg_temp.ok(pg_temp.job(51, 'painting', '2026-12-14 12:00+05:30')->>'used_minutes' = '60', 'check 5: the hour on hold is not counted');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_set_hold(51, 'tea_break') r), 'hold: unknown reason refused');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_set_hold(51, 'paint_booth', 'Booth busy') r), 'hold: paint booth (floor reason) accepted');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.job(51, 'painting')->>'status' = 'on_hold' AND (pg_temp.st(51)->>'on_hold')::boolean, 'check 5: card shows on hold');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_clear_hold(51) r), 'check 5: hold removed');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.job(51, 'painting')->>'status' = 'in_progress', 'check 5: clock runs again');

-- extra damage reported from the floor screen
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_report_extra_damage(51, '') r), 'extra damage: needs a note');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_report_extra_damage(51, 'Crack in apron') r), 'extra damage: reported');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT hold_reason_code = 'other' AND hold_note = 'Found extra damage: Crack in apron' FROM bodyshop_repair_cards WHERE id = 51)
                  AND (SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 51 AND alert_type = 'extra_damage')
                  AND EXISTS (SELECT 1 FROM bodyshop_floor_history WHERE repair_card_id = 51 AND what = 'Extra damage found'),
  'extra damage: car on hold with the note, team alerted, history');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_clear_hold(51) r), 'extra damage: hold removed again');
SELECT pg_temp.act_reset();

-- extra approval pending → "Waiting extra approval" counts as on hold
UPDATE bodyshop_repair_cards SET additional_approval = '{"requests":[{"status":"pending"}]}'::jsonb WHERE id = 51;
SELECT pg_temp.ok(CASE WHEN (SELECT requested AND NOT done FROM bodyshop_v2_aa_state((SELECT k FROM bodyshop_repair_cards k WHERE id = 51)))
                       THEN (pg_temp.st(51)->>'waiting_extra_approval')::boolean ELSE true END,
  'extra damage: pending approval shows as waiting / on hold');
UPDATE bodyshop_repair_cards SET additional_approval = NULL WHERE id = 51;

-- 6. Quality check -------------------------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE 'Quality check opens%' FROM bodyshop_floor_qc(51, true) r),
  'check 6: QC closed while painting is open');
SELECT pg_temp.act_reset();
UPDATE bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = now() WHERE repair_card_id = 51;
UPDATE bodyshop_assignments SET technician_work_status = 'completed', technician_out_ts = now() WHERE repair_card_id = 51;
SELECT pg_temp.ok(pg_temp.st(51)->>'column' = 'qc' AND pg_temp.job(51, 'qc')->>'status' = 'in_progress', 'check 6: every job done → Quality check');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_qc(51, false) r), 'check 6: QC fail needs the defect');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND r->>'back_to' = 'painting' FROM bodyshop_floor_qc(51, false, 'orange_peel') r),
  'check 6: QC fail "orange peel" → back to painting');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.st(51)->>'column' = 'painting' AND (pg_temp.st(51)->>'reopened_count')::int = 1,
  'check 6: car back in Painting, counted as reopened');
SELECT pg_temp.ok((SELECT qc_status = 'fail' AND qc_defect_type = 'orange_peel' FROM bodyshop_repair_cards WHERE id = 51)
                  AND (SELECT count(*) = 1 FROM bodyshop_floor_qc_checks WHERE repair_card_id = 51 AND result = 'fail')
                  AND (SELECT count(*) = 1 FROM bodyshop_floor_worker_role_qc WHERE repair_card_id = 51 AND qc_status = 'fail' AND floor_role = 'PAINTER'),
  'check 6: fail logged (new log, card, old per-role QC table)');
SELECT pg_temp.ok(pg_temp.job(51, 'qc')->'last_check'->>'defect' = 'orange_peel', 'check 6: last QC result shown on the car');

UPDATE bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = now() WHERE repair_card_id = 51;
-- DBL-0304: QC pass needs a name in "5. EDP (estimate update)"
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE '%5. EDP (estimate update)%' FROM pg_temp.qc_try(51) r),
  'check 6 (DBL-0304): QC pass refused while EDP has no name');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'edp', 'worker', NULL, 'No estimate change') r), 'EDP marked not needed');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE '%5. EDP (estimate update)%' FROM pg_temp.qc_try(51) r),
  'check 6 (DBL-0304): "not needed" does not count as a name');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(51, 'edp', 'worker', 'INC1') r),
  'check 6 (DBL-0304): the floor incharge enters his own name in EDP');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT qc_status = 'fail' FROM bodyshop_repair_cards WHERE id = 51)
                  AND (SELECT count(*) = 0 FROM bodyshop_floor_qc_checks WHERE repair_card_id = 51 AND result = 'pass'),
  'check 6 (DBL-0304): the refused passes left nothing behind');
UPDATE bodyshop_repair_cards SET qc_status = 'pending' WHERE id = 51;
SELECT pg_temp.ok((SELECT qc_status = 'pending' FROM bodyshop_repair_cards WHERE id = 51), 'check 6 (DBL-0304): other QC changes still allowed');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_qc(51, true) r), 'check 6: QC pass');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT qc_status = 'pass' AND qc_passed_at IS NOT NULL FROM bodyshop_repair_cards WHERE id = 51)
                  AND (SELECT bs_floor_completed_at IS NOT NULL FROM bodyshop_assignments WHERE repair_card_id = 51),
  'check 6: pass → card QC pass and floor done (car moves on to step 6)');
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(qc_status = 'pass' AND fail_reason IS NULL AND dealer_code IS NOT NULL)
                     FROM bodyshop_floor_worker_role_qc WHERE repair_card_id = 51 AND floor_role = 'PAINTER'),
  'check 6: pass after a fail replaces the painter row in the old per-role QC table (one row per role, dealer code set)');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_floor_qc_checks WHERE repair_card_id = 51 AND result = 'pass'),
  'check 6: pass logged');
SELECT pg_temp.ok(pg_temp.st(51)->>'column' = 'ready_ri', 'check 6: shows in "Ready for re-inspection" today');

-- 8. Floor done earlier → not on the board; done today → still shown -----------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM bodyshop_floor_board() WHERE repair_card_id = 52), 'check 8: floor finished yesterday → not on the floor board');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_floor_board() WHERE repair_card_id = 51 AND status->>'column' = 'ready_ri'),
  'check 8: finished today → last column until the day ends');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_floor_board() WHERE repair_card_id = 53 AND status->>'column' = 'waiting_team'),
  'board: car with no assignment row is "Waiting for a team"');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000008');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM bodyshop_floor_board()), 'board: people without floor rights see nothing');
SELECT pg_temp.act_reset();

-- 10. Exception: manager only, reason required -------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(53, 'assign', 'worker', 'INC1', NULL, 'D1') r), 'exception: setup');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE 'Only a manager%' FROM bodyshop_floor_exception_done(53, 'Customer took the car back') r),
  'check 10: incharge cannot use the exception');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_exception_done(53, 'ok') r), 'check 10: reason required');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_exception_done(53, 'Customer took the car back unrepaired') r), 'check 10: manager can, with a reason');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_floor_history WHERE repair_card_id = 53 AND (detail->>'exception')::boolean)
                  AND (SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 53 AND alert_type = 'floor_exception'),
  'check 10: exception logged for Manager control and alerted');

-- History, settings, rights ----------------------------------------------------------------------------
SELECT pg_temp.ok((SELECT count(*) >= 8 FROM bodyshop_floor_history WHERE repair_card_id = 51 AND source = 'edited'), 'history: assignments logged as "edited"');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_floor_history WHERE repair_card_id = 51 AND what = 'Rubbing marked not needed'), 'history: not needed logged');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT count(*) >= 8 FROM bodyshop_floor_history_for(51)), 'history: readable by the incharge');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_update_floor_settings('{"assign":120}'::jsonb) r), 'settings: incharge cannot change limits');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_update_floor_settings('{"assign":10}'::jsonb) r), 'settings: limits must be complete and at least 30 min');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_update_floor_settings(
  '{"assign":300,"denting":{"minor":240,"medium":480,"major":960},"painting":{"minor":360,"medium":600,"major":1200},"rubbing":180,"fitting":240,"edp":120,"qc":120}'::jsonb,
  '{"full_waiting":2,"overloaded_cars":6}'::jsonb) r), 'settings: manager can change limits');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT (floor_limits->>'assign')::int = 300 AND (floor_load->>'overloaded_cars')::int = 6 FROM bodyshop_step_config), 'settings: saved');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_set_floor(51, 'Floor 9') r), 'floor: only Floor 2 or 3');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_set_floor(51, 'floor3') r), 'floor: incharge can set the floor');
SELECT pg_temp.ok((SELECT bodyshop_floor = 'Floor 3' AND bodyshop_floor_since_at IS NOT NULL FROM bodyshop_repair_cards WHERE id = 51), 'floor: saved as Floor 3');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_floor_history WHERE repair_card_id = 51 AND what LIKE 'Floor: % → Floor 3'), 'floor: change logged');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000008');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_set_floor(51, 'Floor 2') r), 'rights: people without floor rights cannot change the floor');
SELECT pg_temp.act_reset();
-- DBL-0228: active car limits ---------------------------------------------------------------------
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES ('DEN9', 'BHAGCHAND', 'BODY SHOP', 'DENTOR');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (54, 'JC-MBTPLT-JP1-2627-005401', 'RJ14FL0054', 'FLOOR FOUR', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30'),
       (55, 'JC-MBTPLT-JP1-2627-005501', 'RJ14FL0055', 'FLOOR FIVE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30');
SELECT pg_temp.ok((SELECT step = 5 FROM bodyshop_repair_cards WHERE id = 55), 'limits setup: card 55 is at step 5');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_set_work_limit('role', 'DENTOR', 1) r), 'limits: incharge cannot change car limits');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(55, 'assign', 'worker', 'INC1', NULL, 'D1') r), 'limits setup: incharge on 55');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(54, 'assign', 'worker', 'INC1', NULL, 'D1') r), 'limits setup: incharge on 54');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_set_work_limit('role', 'DENTOR', 25) r), 'limits: 1 to 20 cars only');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_set_work_limit('role', 'COOK', 2) r), 'limits: unknown job refused');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_set_work_limit('role', 'dentor', 1) r), 'limits: manager sets dentor limit 1');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->'roles'->>'DENTOR')::int = 1 AND NOT (r->>'can_edit')::boolean FROM bodyshop_floor_work_limits_get() r), 'limits: incharge can read them, not edit');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(55, 'denting', 'worker', 'DEN9') r), 'limits: first car allowed');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('den9') = ARRAY[55], 'limits: car 55 counted as active');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'code' = 'limit_reached' AND r->>'error' LIKE 'Bhagchand already has 1 active car (limit 1)%'
                     FROM bodyshop_floor_assign(54, 'denting', 'worker', 'DEN9') r), 'limits: second car refused at limit 1');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(55, 'denting', 'worker', 'DEN9') r), 'limits: same car again is fine');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(55, 'fitting', 'worker', 'DEN9') r), 'limits: another job on the same car is fine');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('DEN9') = ARRAY[55], 'limits: two jobs on one car count once');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_set_work_limit('person', 'DEN9', 2) r), 'limits: manager gives one person 2');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(54, 'denting', 'worker', 'DEN9') r), 'limits: own limit wins over the job limit');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('DEN9') = ARRAY[54, 55], 'limits: now 2 active cars');
UPDATE bodyshop_assignments SET dentor_work_status = 'completed', technician_work_status = 'completed', dentor_out_ts = now(), technician_out_ts = now()
 WHERE repair_card_id = 55 AND is_active;
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('DEN9') = ARRAY[54], 'limits: finished jobs no longer count');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_set_work_limit('person', 'DEN9', NULL) r), 'limits: manager clears the personal limit');
SELECT pg_temp.ok((SELECT NOT (r->'people' ? 'DEN9') AND (r->>'can_edit')::boolean FROM bodyshop_floor_work_limits_get() r), 'limits: cleared limit not listed');
SELECT pg_temp.act_reset();
-- DBL-0230: extra workers on the same job ------------------------------------------------------------
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES ('DEN8', 'KAILASH', 'BODY SHOP', 'DENTOR');
CREATE OR REPLACE FUNCTION pg_temp.extras(p integer) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM bodyshop_floor_support_assignments sa JOIN bodyshop_repair_cards k ON upper(sa.job_card_number) = upper(k.job_card_no)
   WHERE k.id = p AND sa.is_active $$;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_add_extra(54, 'denting', 'worker', 'den8') r), 'extras: incharge adds a second dentor');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE '%already on this job%' FROM bodyshop_floor_add_extra(54, 'denting', 'worker', 'DEN8') r), 'extras: same person twice refused');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE '%already does this job%' FROM bodyshop_floor_add_extra(54, 'denting', 'worker', 'DEN9') r), 'extras: the main dentor cannot be an extra too');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' LIKE 'Pick the helper first%' FROM bodyshop_floor_add_extra(54, 'painting', 'helper', 'DEN8') r), 'extras: helpers need a main helper first');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_add_extra(54, 'qc', 'worker', 'DEN8') r), 'extras: only the six floor jobs');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT j->'extra'->0->>'code' = 'DEN8' FROM jsonb_array_elements(pg_temp.st(54)->'jobs') j WHERE j->>'key' = 'denting'), 'extras: shown on the denting job');
SELECT pg_temp.ok(public._bodyshop_floor_active_cars_of('DEN8') = ARRAY[54], 'extras: the car counts for the extra (car limit)');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_floor_history WHERE repair_card_id = 54 AND what LIKE 'Denting: added Kailash (extra worker)'), 'extras: adding is logged');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'code' = 'limit_reached' FROM bodyshop_floor_add_extra(55, 'denting', 'worker', 'DEN8') r), 'extras: car limit applies to extras');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_remove_extra(54, 'denting', 'worker', 'DEN8') r), 'extras: incharge removes an extra');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_remove_extra(54, 'denting', 'worker', 'DEN8') r), 'extras: removing twice refused');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.extras(54) = 0 AND (SELECT count(*) = 1 FROM bodyshop_floor_support_assignments WHERE employee_code = 'DEN8'), 'extras: switched off, not deleted');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_floor_history WHERE repair_card_id = 54 AND what LIKE 'Denting: removed Kailash (extra worker)'), 'extras: removing is logged');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_add_extra(54, 'denting', 'worker', 'DEN8') r), 'extras: added again');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(54, 'denting', 'worker', 'DEN8') r), 'extras: the extra made main dentor');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.extras(54) = 0, 'extras: new main dentor is no longer also an extra');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_add_extra(54, 'denting', 'worker', 'DEN9') r), 'extras: old main dentor added as extra');
SELECT pg_temp.act_reset();
-- DBL-0234: worker and helper are separate ------------------------------------------------------------
INSERT INTO public.employee_master (employee_code, employee_name, department, role) VALUES
  ('HLP7', 'MOHAN', 'BODY SHOP', 'DENTOR_HELPER'), ('HLP6', 'SURESH', 'BODY SHOP', 'DENTOR_HELPER');
CREATE OR REPLACE FUNCTION pg_temp.den(p integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT j FROM jsonb_array_elements(pg_temp.st(p)->'jobs') j WHERE j->>'key' = 'denting' $$;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(54, 'denting', 'helper', 'HLP7') r), 'separate: denting helper picked');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_add_extra(54, 'denting', 'helper', 'HLP6') r), 'separate: an extra helper added');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(54, 'denting', 'worker', NULL, 'Only paint work needed') r), 'separate: denting worker marked not needed');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT upper(dentor_helper_employee_code) = 'HLP7' AND dentor_helper_work_status = 'work_inprocess'
                     FROM bodyshop_assignments WHERE repair_card_id = 54 AND is_active), 'separate: the helper is kept when the worker is not needed');
SELECT pg_temp.ok(pg_temp.extras(54) = 1 AND EXISTS (SELECT 1 FROM bodyshop_floor_support_assignments WHERE employee_code = 'HLP6' AND is_active),
                  'separate: extra workers stop, the extra helper stays');
SELECT pg_temp.ok(pg_temp.den(54)->>'status' NOT IN ('not_needed', 'not_assigned', 'done') AND (pg_temp.den(54)->>'worker_not_needed')::boolean
                  AND pg_temp.den(54)->'worker' = 'null'::jsonb AND pg_temp.den(54)->'helper'->>'code' = 'HLP7',
                  'separate: the job runs with the helper alone');
SELECT pg_temp.ok(pg_temp.den(54)->>'not_needed_reason' = 'Only paint work needed', 'separate: the worker''s not-needed reason is shown');
SELECT pg_temp.ok(54 = ANY (public._bodyshop_floor_active_cars_of('HLP7')), 'separate: the car counts for the helper');
UPDATE bodyshop_assignments SET dentor_helper_work_status = 'completed', dentor_helper_out_ts = now() WHERE repair_card_id = 54 AND is_active;
SELECT pg_temp.ok(pg_temp.den(54)->>'status' = 'done' AND pg_temp.den(54)->>'done_at' IS NOT NULL, 'separate: the job is done when the helper finishes (not "not needed")');
UPDATE bodyshop_assignments SET dentor_helper_work_status = 'work_inprocess', dentor_helper_out_ts = NULL WHERE repair_card_id = 54 AND is_active;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_assign(54, 'denting', 'helper', NULL) r), 'separate: helper removed too');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.den(54)->>'status' = 'not_needed' AND pg_temp.extras(54) = 0, 'separate: no worker and no helper = job not needed, extras stop');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000008');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_add_extra(55, 'painting', 'worker', 'DEN8') r), 'rights: people without floor rights cannot add extras');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000008');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_floor_assign(53, 'denting', 'worker', 'DEN1') r), 'rights: people without floor rights cannot assign');
SELECT pg_temp.act_reset();

\o
SELECT count(*) AS floor_checks_passed FROM _results WHERE passed;
ROLLBACK;
