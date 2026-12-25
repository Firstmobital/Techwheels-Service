-- Bodyshop Floor v2 notifications (DBL-0211): waiting for a team, job overdue (repeat, hold, hours),
-- "Your turn", app problem → floor hold reasons, recipients for one employee, Manager control exceptions.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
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
CREATE OR REPLACE FUNCTION pg_temp.n(p_card integer, p_type text, p_rcpt text DEFAULT NULL) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.bodyshop_alert_log
   WHERE repair_card_id = p_card AND alert_type = p_type AND (p_rcpt IS NULL OR recipients = p_rcpt) $$;

-- people ---------------------------------------------------------------------------------------
INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000001', 'admin'),
 ('00000000-0000-4000-a000-000000000016', 'staff'),   -- floor incharge
 ('00000000-0000-4000-a000-000000000017', 'staff')    -- painter (app)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.test_permissions VALUES
 ('00000000-0000-4000-a000-000000000016', 'bodyshop_floor', true, true),
 ('00000000-0000-4000-a000-000000000016', 'bodyshop_repair', true, false),
 ('00000000-0000-4000-a000-000000000017', 'bodyshop_floor_work', true, true);
INSERT INTO public.test_employee_links VALUES
 ('00000000-0000-4000-a000-000000000016', 'INC6'),
 ('00000000-0000-4000-a000-000000000017', 'PNT6');
INSERT INTO public.user_employee_links (user_id, employee_code) VALUES ('00000000-0000-4000-a000-000000000017', 'PNT6');
INSERT INTO public.employee_master (employee_code, employee_name, department, role, mobile_no) VALUES
 ('INC6', 'ASHISH CHOUDHARY', 'BODY SHOP', 'FLOOR INCHARGE', '9800000006'),
 ('DEN6', 'RAVI NAYAK', 'BODY SHOP', 'DENTOR', '9800000016'),
 ('DH6', 'ABDUL USMAN', 'BODY SHOP', 'DENTOR HELPER', NULL),
 ('PNT6', 'MUKESH REGAR', 'BODY SHOP', 'PAINTER', '9800000026'),
 ('TEC6', 'MAHESH JANGID', 'BODY SHOP', 'TECHNICIAN', '9800000036');

-- card 61 arrives on the floor Mon 14 Dec 09:00; 62 for the exception --------------------------
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (61, 'JC-MBTPLT-JP1-2627-006101', 'RJ14AL0061', 'ALERT ONE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30'),
       (62, 'JC-MBTPLT-JP1-2627-006201', 'RJ14AL0062', 'ALERT TWO', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30'),
       (63, 'JC-MBTPLT-JP1-2627-006301', 'RJ14AL0063', 'ALERT THREE', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30');
UPDATE bodyshop_repair_cards SET step_started_at = '2026-12-14 09:00+05:30', damage_severity = 'medium' WHERE id IN (61, 62);
SELECT pg_temp.ok((SELECT bool_and(step = 5) FROM bodyshop_repair_cards WHERE id IN (61, 62)), 'setup: cards at step 5');

-- recipients for one person --------------------------------------------------------------------
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(phone = '9800000016' AND name = 'RAVI NAYAK' AND user_id IS NULL)
                     FROM bodyshop_alert_recipients('employee:den6')),
  'recipients: one employee without a login still gets WhatsApp (employee mobile)');
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(user_id = '00000000-0000-4000-a000-000000000017')
                     FROM bodyshop_alert_recipients('employee:PNT6')),
  'recipients: one employee with a login → their user (app push too)');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM bodyshop_alert_recipients('employee:')), 'recipients: empty code → nobody');

-- waiting for a team past the limit ------------------------------------------------------------
SELECT bodyshop_queue_floor_alerts('2026-12-14 12:00+05:30');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_waiting_team') = 0, 'waiting team: no alert while only due soon (3 h)');
SELECT bodyshop_queue_floor_alerts('2026-12-14 13:30+05:30');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_waiting_team') = 1, 'waiting team: alert once past 4 h');
SELECT pg_temp.ok((SELECT recipients = 'bodyshop_team' AND payload->>'next' = 'Next: pick the floor incharge' AND (payload->>'used_minutes')::int = 270
                     FROM bodyshop_alert_log WHERE repair_card_id = 61 AND alert_type = 'floor_waiting_team'),
  'waiting team: whole team, with what to do next and the time used');
SELECT bodyshop_queue_floor_alerts('2026-12-14 18:30+05:30');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_waiting_team') = 1, 'waiting team: not repeated for the same arrival');
SELECT pg_temp.ok(bodyshop_queue_floor_alerts('2026-12-14 20:00+05:30') = 0, 'alerts: nothing queued outside shop hours');

-- installing on a car already being worked on: no "Your turn" for people already on the open job
INSERT INTO bodyshop_assignments (repair_card_id, job_card_number, supervisor_employee_code, supervisor_employee_name,
  dentor_employee_code, dentor_employee_name, dentor_work_status, assigned_at)
VALUES (63, 'JC-MBTPLT-JP1-2627-006301', 'INC6', 'ASHISH CHOUDHARY', 'DEN6', 'RAVI NAYAK', 'work_inprocess', now());
DELETE FROM bodyshop_alert_log WHERE alert_type = 'floor_your_turn' AND repair_card_id = 63;   -- as if queued before
UPDATE bodyshop_assignments SET dentor_remark = 'started' WHERE repair_card_id = 63;
SELECT pg_temp.ok(pg_temp.n(63, 'floor_your_turn') = 0, 'your turn: a save that changes nothing about the open job sends nothing');
UPDATE bodyshop_assignments SET dentor_employee_code = 'TEC6', dentor_employee_name = 'MAHESH JANGID' WHERE repair_card_id = 63;
SELECT pg_temp.ok(pg_temp.n(63, 'floor_your_turn', 'employee:TEC6') = 1, 'your turn: a new person put on the open job is told');

-- team assigned → "Your turn" for the denter and helper only ----------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000016');
SELECT bodyshop_floor_assign(61, 'assign', 'worker', 'INC6', NULL, 'D1');
SELECT bodyshop_floor_assign(61, 'denting', 'worker', 'DEN6');
SELECT bodyshop_floor_assign(61, 'denting', 'helper', 'DH6');
SELECT bodyshop_floor_assign(61, 'painting', 'worker', 'PNT6');
SELECT bodyshop_floor_assign(61, 'rubbing', 'worker', NULL, 'No paint near trims');
SELECT bodyshop_floor_assign(61, 'fitting', 'worker', 'TEC6');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.n(61, 'floor_your_turn', 'employee:DEN6') = 1 AND pg_temp.n(61, 'floor_your_turn', 'employee:DH6') = 1,
  'your turn: denter and denter helper told they can start');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_your_turn', 'employee:PNT6') = 0 AND pg_temp.n(61, 'floor_your_turn', 'employee:TEC6') = 0,
  'your turn: painter and technician not yet');
SELECT pg_temp.ok((SELECT payload->>'job' = 'denting' AND payload->>'job_label' = 'Denting' FROM bodyshop_alert_log
                    WHERE repair_card_id = 61 AND recipients = 'employee:DEN6'), 'your turn: says the job');

-- check 4: denting done → painter notified, once -----------------------------------------------
UPDATE bodyshop_assignments SET dentor_helper_work_status = 'completed', dentor_helper_out_ts = '2026-12-14 15:00+05:30' WHERE repair_card_id = 61;
SELECT pg_temp.ok(pg_temp.n(61, 'floor_your_turn', 'employee:PNT6') = 0, 'your turn: helper done alone does not open painting');
UPDATE bodyshop_assignments SET dentor_work_status = 'completed', dentor_out_ts = '2026-12-14 16:00+05:30' WHERE repair_card_id = 61;
SELECT pg_temp.ok(pg_temp.n(61, 'floor_your_turn', 'employee:PNT6') = 1, 'check 4: denting done → painter gets "Your turn: painting"');
UPDATE bodyshop_assignments SET painter_remark = 'mixing paint' WHERE repair_card_id = 61;
SELECT pg_temp.ok(pg_temp.n(61, 'floor_your_turn', 'employee:PNT6') = 1, 'your turn: other saves do not repeat it');

-- job overdue: painting (medium 10 h) started 16:00 Mon --------------------------------------
SELECT bodyshop_queue_floor_alerts('2026-12-15 15:00+05:30');   -- 3 h + 6 h = 9 h
SELECT pg_temp.ok(pg_temp.n(61, 'floor_job_overdue') = 0, 'job overdue: not before the limit');
SELECT bodyshop_queue_floor_alerts('2026-12-15 16:30+05:30');   -- 10.5 h
SELECT pg_temp.ok(pg_temp.n(61, 'floor_job_overdue') = 1, 'job overdue: alert once past the limit');
SELECT pg_temp.ok((SELECT payload->>'job' = 'painting' AND payload->>'people' = 'MUKESH REGAR' AND NOT (payload->>'repeat')::boolean
                          AND recipients = 'bodyshop_team'
                     FROM bodyshop_alert_log WHERE repair_card_id = 61 AND alert_type = 'floor_job_overdue'),
  'job overdue: whole team, says the job and who is on it');
SELECT bodyshop_queue_floor_alerts('2026-12-15 18:30+05:30');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_job_overdue') = 1, 'job overdue: not repeated inside 4 h');
SELECT bodyshop_queue_floor_alerts('2026-12-16 11:00+05:30');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_job_overdue') = 2
                  AND (SELECT (payload->>'repeat')::boolean FROM bodyshop_alert_log WHERE repair_card_id = 61 AND alert_type = 'floor_job_overdue' ORDER BY id DESC LIMIT 1),
  'job overdue: repeated after 4 h, marked "still overdue"');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_waiting_team') = 1, 'waiting team: no new alert once a team is working');
UPDATE bodyshop_repair_cards SET hold_reason_code = 'paint_booth', hold_started_at = '2026-12-16 11:00+05:30' WHERE id = 61;
SELECT bodyshop_queue_floor_alerts('2026-12-16 16:00+05:30');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_job_overdue') = 2, 'job overdue: no alert while the car is on hold');
UPDATE bodyshop_repair_cards SET hold_reason_code = NULL, hold_started_at = NULL WHERE id = 61;

-- app "Problem…": booth / colour use the floor hold reasons -----------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000017');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND r->>'hold_reason_code' = 'paint_booth'
                     FROM bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-006101', 'PAINTER', 'booth') r),
  'problem: "Booth not free" → hold reason paint booth');
SELECT pg_temp.ok((SELECT r->>'hold_reason_code' = 'colour_mismatch'
                     FROM bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-006101', 'PAINTER', 'colour', 'Shade darker') r),
  'problem: "Colour not matching" → hold reason colour mismatch');
SELECT pg_temp.ok((SELECT r->>'hold_reason_code' = 'parts'
                     FROM bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-006101', 'PAINTER', 'need_part', 'Clip') r),
  'problem: "Need a part" unchanged');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT hold_reason_code = 'parts' FROM bodyshop_repair_cards WHERE id = 61), 'problem: car on hold');
UPDATE bodyshop_repair_cards SET hold_reason_code = NULL, hold_started_at = NULL, hold_note = NULL WHERE id = 61;

-- QC fail → the painter is told again (redo) --------------------------------------------------
UPDATE bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = now() WHERE repair_card_id = 61;
SELECT pg_temp.ok(pg_temp.n(61, 'floor_your_turn', 'employee:TEC6') = 1, 'your turn: painting done (rubbing not needed) → technician');
UPDATE bodyshop_assignments SET technician_work_status = 'completed', technician_out_ts = now() WHERE repair_card_id = 61;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000016');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_qc(61, false, 'orange_peel', 'painting', 'Bonnet') r), 'qc: fail');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.n(61, 'qc_fail') = 1, 'qc fail: whole team alerted');
SELECT pg_temp.ok(pg_temp.n(61, 'floor_your_turn', 'employee:PNT6') = 2
                  AND (SELECT (payload->>'redo')::boolean FROM bodyshop_alert_log WHERE repair_card_id = 61 AND recipients = 'employee:PNT6' ORDER BY id DESC LIMIT 1),
  'your turn: painter told again for the QC redo');

-- floor done → no more "Your turn" ---------------------------------------------------------------
UPDATE bodyshop_assignments SET painter_work_status = 'completed', painter_out_ts = now(),
       edp_employee_code = 'EDP6', edp_employee_name = 'EDP SIX', edp_work_status = 'work_inprocess' WHERE repair_card_id = 61;  -- DBL-0304
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000016');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_qc(61, true) r), 'qc: pass (EDP named)');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_alert_log WHERE repair_card_id = 61 AND alert_type = 'floor_your_turn'
                     AND created_at > (SELECT max(created_at) FROM bodyshop_alert_log WHERE repair_card_id = 61 AND alert_type = 'qc_fail')
                     AND recipients <> 'employee:PNT6'), 'your turn: nothing after the floor is done');

-- Manager control: exceptions --------------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000016');
SELECT bodyshop_floor_assign(62, 'assign', 'worker', 'INC6', NULL, 'D1');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT bodyshop_floor_exception_done(62, 'Customer took the car back unrepaired');
SELECT pg_temp.ok((SELECT count(*) = 1 AND bool_and(reason = 'Customer took the car back unrepaired' AND reg_number = 'RJ14AL0062')
                     FROM bodyshop_floor_exceptions(now() - interval '1 day', now() + interval '1 day') WHERE repair_card_id = 62),
  'manager control: exception listed with its reason');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000016');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM bodyshop_floor_exceptions(now() - interval '1 day', now() + interval '1 day')),
  'manager control: incharge does not see the exceptions list');
SELECT pg_temp.act_reset();

-- Signed-in users (not superuser): the board, the car status and a direct floor save must not hit
-- "permission denied for function bodyshop_floor_slots" (DBL-0212).
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000016');
SELECT pg_temp.ok((SELECT count(*) >= 0 FROM bodyshop_floor_board()), 'signed in: floor board loads');
SELECT pg_temp.ok(bodyshop_floor_status(63) IS NOT NULL, 'signed in: car floor status loads');
SELECT pg_temp.ok((SELECT count(*) >= 0 FROM bodyshop_floor_history_for(63)), 'signed in: car floor history loads');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(has_function_privilege('authenticated', 'public.bodyshop_floor_slots(public.bodyshop_assignments)', 'EXECUTE')
                  AND has_function_privilege('authenticated', 'public.bodyshop_floor_active_step(public.bodyshop_assignments)', 'EXECUTE'),
  'signed in: job-order trigger helpers can run (direct floor saves)');

-- tick runs the floor alerts too
SELECT pg_temp.ok((SELECT bodyshop_automation_tick() ? 'floor_queued'), 'tick: floor alerts are part of the 10-minute tick');

\o
SELECT count(*) AS floor_alert_checks_passed FROM _results WHERE passed;
ROLLBACK;
