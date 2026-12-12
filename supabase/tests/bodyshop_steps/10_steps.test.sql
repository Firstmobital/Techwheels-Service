-- Bodyshop steps v1 — tests (acceptance checks 1–5, 9 + backfill + stale closure).
-- Run with supabase/tests/bodyshop_steps/run_local.sh (plain Postgres, stub schema).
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

-- people ----------------------------------------------------------------------
INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000001', 'admin'),
 ('00000000-0000-4000-a000-000000000002', 'staff'),   -- advisor
 ('00000000-0000-4000-a000-000000000003', 'staff'),   -- insurance coordinator
 ('00000000-0000-4000-a000-000000000004', 'staff');   -- no bodyshop rights
INSERT INTO public.test_permissions VALUES
 ('00000000-0000-4000-a000-000000000002', 'bodyshop_repair', true, true),
 ('00000000-0000-4000-a000-000000000003', 'bodyshop_repair', true, true);
INSERT INTO public.test_employee_roles VALUES
 ('00000000-0000-4000-a000-000000000002', 'SA'),
 ('00000000-0000-4000-a000-000000000003', 'Survey');

-- ── Backfill (legacy seed) ────────────────────────────────────────────────────
SELECT pg_temp.ok((SELECT payment_type = 'insurance' AND customer_group = 'individual' AND step = 5 FROM bodyshop_repair_cards WHERE id = 901),
  'backfill: individual at old stage 11 → insurance / individual / step 5');
SELECT pg_temp.ok((SELECT step_started_at = '2026-12-02 11:00+05:30' FROM bodyshop_repair_cards WHERE id = 901),
  'backfill: step_started_at = first history row of the current step');
SELECT pg_temp.ok((SELECT payment_type = 'cash' AND customer_group IS NULL AND step = 7 FROM bodyshop_repair_cards WHERE id = 902),
  'backfill: cash at old stage 14 (re-inspection) → step 7 (cash skips step 6)');
SELECT pg_temp.ok((SELECT payment_type IS NULL AND step = 2 FROM bodyshop_repair_cards WHERE id = 903),
  'backfill: unknown type at old stage 7 → step 2, payment type left empty');
SELECT pg_temp.ok((SELECT count(*) = 6 FROM bodyshop_step_moves WHERE direction = 'initial' AND source = 'migration'),
  'backfill: one initial history row per card');
SELECT pg_temp.ok((SELECT updated_at = created_at FROM bodyshop_repair_cards WHERE id = 901),
  'backfill: updated_at not bumped (triggers paused)');

-- stale closure (migration 2)
SELECT pg_temp.ok((SELECT overall_status = 'delivered' AND closed_by_migration_at IS NOT NULL AND delivered_at IS NULL FROM bodyshop_repair_cards WHERE id = 904),
  'stale: active stage-17 card received before 1 Nov → delivered, marked, no delivered_at');
SELECT pg_temp.ok((SELECT overall_status = 'active' AND closed_by_migration_at IS NULL FROM bodyshop_repair_cards WHERE id = 905),
  'stale: card received after 1 Nov stays active');
SELECT pg_temp.ok((SELECT closed_by_migration_at IS NULL FROM bodyshop_repair_cards WHERE id = 906),
  'stale: already-delivered card untouched');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_repair_card_stage_history WHERE repair_card_id = 904 AND source = 'migration_close_stale'),
  'stale: note written to old stage history');

-- ── Mapping ───────────────────────────────────────────────────────────────────
SELECT pg_temp.ok(
  (SELECT array_agg(bodyshop_step_for_stage(s, 'insurance') ORDER BY s) FROM generate_series(1, 18) s)
    = '{1,1,1,1,1,2,2,3,4,5,5,5,5,6,7,8,9,9}'::smallint[],
  'mapping: 18 old stages → 9 steps (insurance)');
SELECT pg_temp.ok(
  (SELECT array_agg(bodyshop_step_for_stage(s, 'cash') ORDER BY s) FROM generate_series(1, 18) s)
    = '{1,1,1,1,1,2,2,5,5,5,5,5,5,7,7,9,9,9}'::smallint[],
  'mapping: cash never lands on steps 3, 4, 6, 8');
SELECT pg_temp.ok(bodyshop_step_neighbour(2, 'cash', 1) = 5 AND bodyshop_step_neighbour(5, 'foc', 1) = 7
                  AND bodyshop_step_neighbour(7, 'cash', 1) = 9 AND bodyshop_step_neighbour(9, 'cash', -1) = 7,
  'check 2: cash/FOC skip steps 3, 4, 6, 8 both ways');

-- ── Clock (check 3) ──────────────────────────────────────────────────────────
-- 2026-12-12 is a Saturday, 2026-12-13 a Sunday.
SELECT pg_temp.ok(bodyshop_working_minutes('2026-12-12 08:00+05:30', '2026-12-12 20:00+05:30') = 600,
  'clock: only 9 am – 7 pm counts (600 min in a day)');
SELECT pg_temp.ok(bodyshop_working_minutes('2026-12-12 18:00+05:30', '2026-12-13 10:00+05:30') = 120,
  'clock: night does not count, Sunday does');
SELECT pg_temp.ok(bodyshop_add_working_minutes('2026-12-12 18:30+05:30', 60) = '2026-12-13 09:30+05:30',
  'clock: 60 working minutes from Sat 6:30 pm = Sun 9:30 am');
SELECT pg_temp.ok(bodyshop_add_working_minutes('2026-12-12 07:00+05:30', 1800) = '2026-12-14 19:00+05:30',
  'clock: 3 working days from before opening = end of the third day');

-- ── New intake through the trigger ───────────────────────────────────────────
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at, reception_entry_id)
VALUES (1, 'PENDING', 'RJ14CA1234', 'ANITA VERMA', 'JP1', 1, 'insurance', 'individual', '2026-12-12 09:00+05:30', 5001);
SELECT pg_temp.ok((SELECT step = 1 AND customer_type = 'individual' AND step_started_at = '2026-12-12 09:00+05:30' FROM bodyshop_repair_cards WHERE id = 1),
  'insert: step 1, legacy customer_type filled from payment type + group');

-- status thresholds: step 1 limit = 120 working minutes, started Sat 9:00
SELECT pg_temp.ok((SELECT status = 'on_time' AND used_minutes = 60 FROM bodyshop_step_timing(1, '2026-12-12 10:00+05:30')), 'check 3: 50% → On time');
SELECT pg_temp.ok((SELECT status = 'due_soon' FROM bodyshop_step_timing(1, '2026-12-12 10:30+05:30')), 'check 3: 75% → Due soon');
SELECT pg_temp.ok((SELECT status = 'overdue' AND due_at = '2026-12-12 11:00+05:30' FROM bodyshop_step_timing(1, '2026-12-12 11:01+05:30')), 'check 3: past limit → Overdue');

-- hold pauses the clock (check 4): on hold 10:00–10:45
INSERT INTO bodyshop_hold_events (repair_card_id, reason_code, started_at, ended_at)
VALUES (1, 'parts', '2026-12-12 10:00+05:30', '2026-12-12 10:45+05:30');
SELECT pg_temp.ok((SELECT used_minutes = 75 AND held_minutes = 45 AND status = 'on_time' AND due_at = '2026-12-12 11:45+05:30'
                   FROM bodyshop_step_timing(1, '2026-12-12 11:00+05:30')),
  'check 4: 45 min on hold not counted; due time moves by 45 min');
DELETE FROM bodyshop_hold_events WHERE repair_card_id = 1;

-- ── Gate (check 1) ───────────────────────────────────────────────────────────
INSERT INTO bodyshop_intake_vehicle_photos (reception_entry_id, repair_card_id, job_card_no, reg_number, customer_type, storage_path)
SELECT 5001, 1, 'JC-1', 'RJ14CA1234', 'individual', 'p' || g FROM generate_series(1, 6) g;

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');   -- advisor
SELECT pg_temp.ok(
  (SELECT (r->>'ok')::boolean = false AND r->>'error' LIKE '% items left to tick'
          AND (r->'missing') @> '[{"key":"receive_photos"}]' AND (r->'missing') @> '[{"key":"job_card_no"}]'
     FROM bodyshop_move_step(1, 'forward') r),
  'check 1: 6 photos, no job card → cannot move; says what is left');
SELECT pg_temp.ok((SELECT step = 1 FROM bodyshop_repair_cards WHERE id = 1), 'check 1: still at step 1');

SELECT pg_temp.act_reset();
INSERT INTO bodyshop_intake_vehicle_photos (reception_entry_id, repair_card_id, job_card_no, reg_number, customer_type, storage_path)
SELECT 5001, 1, 'JC-1', 'RJ14CA1234', 'individual', 'q' || g FROM generate_series(1, 2) g;
UPDATE bodyshop_repair_cards SET job_card_no = 'JC-MBTPLT-JP1-2627-000001', doc_claim_form = true, promised_delivery_at = '2026-12-20 18:00+05:30' WHERE id = 1;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok(
  (SELECT jsonb_array_length(r->'missing') = 1 AND r->'missing'->0->>'key' = 'before_photos' FROM bodyshop_move_step(1, 'forward') r),
  'gate: only the hand-ticked item is left');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean = false FROM bodyshop_step_tick_item(1, 1, 'job_card_no', true) r),
  'tick: automatic items cannot be ticked by hand');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_step_tick_item(1, 1, 'before_photos', true) r), 'tick: before photos');
SELECT pg_temp.ok((SELECT jsonb_array_length(bodyshop_step_missing(1)) = 0), 'gate: nothing missing');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND (r->>'step')::int = 2 FROM bodyshop_move_step(1, 'forward') r), 'move: step 1 → 2');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT step = 2 AND step_started_at > '2026-12-12 09:00+05:30' FROM bodyshop_repair_cards WHERE id = 1), 'move: step clock restarts');
SELECT pg_temp.ok((SELECT source = 'web' AND direction = 'forward' AND actor = '00000000-0000-4000-a000-000000000002'
                     FROM bodyshop_step_moves WHERE repair_card_id = 1 ORDER BY id DESC LIMIT 1), 'move: logged with who and how');

-- checklist view shows done flags
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT (x->'items') @> '[{"key":"before_photos","done":true,"auto":false}]' AND (x->'items') @> '[{"key":"job_card_no","done":true,"auto":true}]'
                     FROM bodyshop_step_checklist(1, 1) x), 'checklist: items with done / auto flags');

-- owner check: the insurance coordinator cannot move an advisor step
SELECT pg_temp.act_reset();
UPDATE bodyshop_repair_cards SET estimated_amount = 25000 WHERE id = 1;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000003');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Only the step owner%' FROM bodyshop_move_step(1, 'forward') r), 'owner: coordinator cannot finish step 2');

-- ── Move back (check 5) ──────────────────────────────────────────────────────
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Only an advisor%' FROM bodyshop_move_step(1, 'back', 'wrong estimate') r), 'back: coordinator cannot move back');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT r->>'error' = 'Write a reason for moving back.' FROM bodyshop_move_step(1, 'back', '  ') r), 'back: reason required');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND (r->>'step')::int = 1 FROM bodyshop_move_step(1, 'back', 'Missed a dent on the roof') r), 'back: advisor moves back one step');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT direction = 'back' AND reason = 'Missed a dent on the roof' FROM bodyshop_step_moves WHERE repair_card_id = 1 ORDER BY id DESC LIMIT 1), 'back: in history with reason');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 1 AND alert_type = 'moved_back' AND recipients = 'bodyshop_team' AND status = 'pending'),
  'back: whole team alert queued');

-- ── Holds through the RPC ────────────────────────────────────────────────────
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean = false FROM bodyshop_set_hold(1, 'weather') r), 'hold: reason must be from the list');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean = false FROM bodyshop_set_hold(1, 'other') r), 'hold: "other" needs a note');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_set_hold(1, 'parts', 'Bumper on order') r), 'hold: put on hold');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_set_hold(1, 'insurance_approval') r), 'hold: change reason');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_clear_hold(1) r), 'hold: clear');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT count(*) = 2 AND count(*) FILTER (WHERE ended_at IS NULL) = 0 FROM bodyshop_hold_events WHERE repair_card_id = 1),
  'hold: two closed hold events, no overlap left open');
SELECT pg_temp.ok((SELECT hold_reason_code IS NULL AND hold_note IS NULL FROM bodyshop_repair_cards WHERE id = 1), 'hold: card cleared');

-- ── Promised delivery ────────────────────────────────────────────────────────
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Write why%' FROM bodyshop_change_promised_delivery(1, '2026-12-22 18:00+05:30') r), 'promised: change needs a reason');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_change_promised_delivery(1, '2026-12-22 18:00+05:30', 'Bumper arrives Monday') r), 'promised: changed with reason');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT old_at = '2026-12-20 18:00+05:30' AND new_at = '2026-12-22 18:00+05:30' AND changed_by = '00000000-0000-4000-a000-000000000002'
                     FROM bodyshop_promised_delivery_changes WHERE repair_card_id = 1), 'promised: old/new/who/why stored');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 1 AND alert_type = 'promised_changed' AND recipients = 'customer'),
  'promised: customer WhatsApp queued');

-- ── Visibility / permissions ─────────────────────────────────────────────────
INSERT INTO bodyshop_repair_cards (id, job_card_no, branch, current_stage, payment_type, customer_group)
VALUES (2, 'JC-MBTPLT-JP2-2627-000002', 'JP2', 1, 'insurance', 'firm');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT r->>'error' = 'Repair card not found.' FROM bodyshop_move_step(2, 'back', 'not mine') r), 'rls: card of another branch is invisible');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_step_timing(2)), 'rls: timing of another branch card is invisible');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000004');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean = false FROM bodyshop_move_step(1, 'forward') r), 'rls: user without bodyshop rights is refused');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Only a manager%' FROM bodyshop_update_step_settings(5, 2400) r), 'settings: advisor cannot change');

-- direct writes to step are ignored
UPDATE bodyshop_repair_cards SET step = 9 WHERE id = 1;
SELECT pg_temp.ok((SELECT step = 1 FROM bodyshop_repair_cards WHERE id = 1), 'step cannot be written directly');
SELECT pg_temp.act_reset();

-- ── Settings (manager) ───────────────────────────────────────────────────────
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_update_step_settings(5, 2400) r), 'settings: manager changes step 5 limit');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Steps 1, 2, 5%' FROM bodyshop_update_step_settings(5, NULL, '{insurance}') r), 'settings: core steps apply to all payment types');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Unknown setting%' FROM bodyshop_update_step_config('{"hack": 1}') r), 'settings: unknown config key refused');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT (old_value->>'limit_minutes')::int = 1800 AND (new_value->>'limit_minutes')::int = 2400
                          AND changed_by = '00000000-0000-4000-a000-000000000001'
                     FROM bodyshop_step_settings_log WHERE table_name = 'bodyshop_step_settings' AND row_key = '5'), 'settings: change logged old → new');

-- ── Payment type ⇄ customer_type ─────────────────────────────────────────────
UPDATE bodyshop_repair_cards SET customer_type = 'cash' WHERE id = 1;
SELECT pg_temp.ok((SELECT payment_type = 'cash' AND customer_group = 'individual' FROM bodyshop_repair_cards WHERE id = 1), 'sync: old screen sets cash → payment type cash, group kept');
UPDATE bodyshop_repair_cards SET payment_type = 'insurance', customer_group = 'firm' WHERE id = 1;
SELECT pg_temp.ok((SELECT customer_type = 'firm' FROM bodyshop_repair_cards WHERE id = 1), 'sync: new screen sets insurance + firm → customer_type firm');
SELECT pg_temp.ok((SELECT jsonb_array_length(bodyshop_step_missing_for_card(c, 2)) = 0 FROM bodyshop_repair_cards c WHERE id = 1),
  'check 2: insurance car step 2 needs no customer approval');
UPDATE bodyshop_repair_cards SET payment_type = 'cash' WHERE id = 1;
SELECT pg_temp.ok((SELECT bodyshop_step_missing_for_card(c, 2) @> '[{"key":"customer_estimate_approval"}]' FROM bodyshop_repair_cards c WHERE id = 1),
  'check 2: cash car step 2 requires customer approval');

-- ── Automation through gates ─────────────────────────────────────────────────
-- rollout mode (gates_enforced = false): step mirrors the old stage
UPDATE bodyshop_repair_cards SET payment_type = 'insurance', current_stage = 10 WHERE id = 1;
SELECT pg_temp.ok((SELECT step = 5 FROM bodyshop_repair_cards WHERE id = 1), 'rollout: step follows old stage (10 → step 5)');
SELECT pg_temp.ok((SELECT source = 'automation' FROM bodyshop_step_moves WHERE repair_card_id = 1 ORDER BY id DESC LIMIT 1), 'rollout: logged as automation');

-- enforced: automation moves only through complete gates and never back
UPDATE bodyshop_step_config SET gates_enforced = true;
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at, reception_entry_id)
VALUES (3, 'JC-MBTPLT-JP1-2627-000003', 'RJ14CB0003', 'KAVITA JAIN', 'JP1', 1, 'insurance', 'individual', now(), 5003);
UPDATE bodyshop_repair_cards SET current_stage = 10 WHERE id = 3;
SELECT pg_temp.ok((SELECT step = 1 FROM bodyshop_repair_cards WHERE id = 3), 'enforced: incomplete step-1 gate holds the car at step 1');
INSERT INTO bodyshop_intake_vehicle_photos (reception_entry_id, repair_card_id, job_card_no, reg_number, customer_type, storage_path) SELECT 5003, 3, 'JC-3', 'RJ14CB0003', 'individual', 'r' || g FROM generate_series(1, 8) g;
INSERT INTO bodyshop_step_checklist_items (repair_card_id, step, item_key, done) VALUES (3, 1, 'before_photos', true);
UPDATE bodyshop_repair_cards SET doc_claim_form = true, promised_delivery_at = now() + interval '5 days', current_stage = 11 WHERE id = 3;
SELECT pg_temp.ok((SELECT step = 2 FROM bodyshop_repair_cards WHERE id = 3), 'enforced: complete gate → one step forward, stops at next incomplete gate');
UPDATE bodyshop_repair_cards SET current_stage = 1 WHERE id = 3;
SELECT pg_temp.ok((SELECT step = 2 FROM bodyshop_repair_cards WHERE id = 3), 'enforced: automation never moves a car back');
UPDATE bodyshop_step_config SET gates_enforced = false;

-- payment type change → step that no longer applies is skipped
UPDATE bodyshop_repair_cards SET current_stage = 9 WHERE id = 1;          -- insurance step 4
UPDATE bodyshop_repair_cards SET payment_type = 'cash' WHERE id = 1;
SELECT pg_temp.ok((SELECT step = 5 FROM bodyshop_repair_cards WHERE id = 1), 'payment change: cash car leaves insurer-only step 4');

-- ── Data checks (check 9) ────────────────────────────────────────────────────
SELECT pg_temp.ok(bodyshop_job_card_no_ok('JC-MBTPLT-JP1-2627-001234') AND bodyshop_job_card_no_ok('jc-mbtplt-jp2-2627-000001 ')
                  AND NOT bodyshop_job_card_no_ok('JC-AAAAA-DFDF-0000-000000') AND NOT bodyshop_job_card_no_ok('RJ14AB1234')
                  AND NOT bodyshop_job_card_no_ok('JC-MBTPLT-JP3-2627-001234'), 'job card format');
SELECT pg_temp.ok(bodyshop_reg_number_ok('RJ14AB1234') AND bodyshop_reg_number_ok('RJ-14-C-1234') AND bodyshop_reg_number_ok('26BH7301T')
                  AND bodyshop_reg_number_ok('DL1CAB1234') AND NOT bodyshop_reg_number_ok('ABC') AND NOT bodyshop_reg_number_ok('1234RJ14'),
  'registration format incl. BH series');
SELECT pg_temp.ok(bodyshop_customer_name_check('RAMESH KUMAR') = 'ok' AND bodyshop_customer_name_check('Komal  Gupta') = 'ok'
                  AND bodyshop_customer_name_check('M/S SHARMA & SONS', 'firm') = 'ok'
                  AND bodyshop_customer_name_check('SANT ENGINEERING WORKS', 'firm') = 'ok', 'names: real names pass');
SELECT pg_temp.ok(bodyshop_customer_name_check('GVHFGJG') = 'junk' AND bodyshop_customer_name_check('...........') = 'junk'
                  AND bodyshop_customer_name_check('00') = 'junk' AND bodyshop_customer_name_check('N/A') = 'junk'
                  AND bodyshop_customer_name_check('TEST VINOD') = 'junk' AND bodyshop_customer_name_check('M/S SHARMA & SONS') = 'junk',
  'names: keyboard junk / dots / digits / test blocked (individual names: letters only)');
SELECT pg_temp.ok(bodyshop_customer_name_check('IUGGUIHIH') = 'suspect', 'names: low-variety letters flagged for checking');

-- data problems list
SELECT pg_temp.ok((SELECT count(*) FILTER (WHERE category = 'payment_type_missing' AND repair_card_id = 903) = 1
                      AND count(*) FILTER (WHERE category = 'old_stage_7' AND repair_card_id = 903) = 1
                      AND count(*) FILTER (WHERE category = 'customer_name' AND repair_card_id = 903) = 1
                    FROM bodyshop_step_data_problems()), 'data problems: card 903 listed (no payment type, old stage 7, junk name)');

-- board: one call for many cards
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_step_board(ARRAY[1, 2])), 'board: only visible cards returned');
SELECT pg_temp.ok((SELECT b.step = c.step AND jsonb_typeof(b.missing) = 'array' AND b.status IS NOT NULL AND b.limit_minutes > 0
                     FROM bodyshop_step_board(ARRAY[1]) b JOIN bodyshop_repair_cards c ON c.id = b.repair_card_id), 'board: step, missing and timing per card');
SELECT pg_temp.act_reset();

-- ── Money (phase 4): Accounts permissions, DMS match, short payment ─────────
INSERT INTO public.users (id, role) VALUES ('00000000-0000-4000-a000-000000000005', 'staff');   -- Accounts (EDP), view only
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000005', 'bodyshop_repair', true, false);
INSERT INTO public.test_employee_roles VALUES ('00000000-0000-4000-a000-000000000005', 'EDP');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (7, 'JC-MBTPLT-JP1-2627-000007', 'RJ14CC0007', 'SUNIL MEENA', 'JP1', 15, 'insurance', 'individual', now());
INSERT INTO bodyshop_settlements (id, repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount)
VALUES (70, 7, 'JC-MBTPLT-JP1-2627-000007', 'INV-JP1-0007', current_date, 48000);
INSERT INTO public.test_dms_invoices VALUES ('JC-MBTPLT-JP1-2627-000007', 47000);
SELECT pg_temp.ok((SELECT step = 7 FROM bodyshop_repair_cards WHERE id = 7), 'money: card at old stage 15 starts at step 7');
SELECT pg_temp.ok((SELECT NOT bodyshop_step_item_auto(c, 'matches_dms') FROM bodyshop_repair_cards c WHERE id = 7), 'money: invoice ≠ live DMS invoice → not matched');
UPDATE public.test_dms_invoices SET total_invoice_amount = 48000;
SELECT pg_temp.ok((SELECT bodyshop_step_item_auto(c, 'matches_dms') FROM bodyshop_repair_cards c WHERE id = 7), 'money: invoice = live DMS invoice → matched');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000005');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'You do not have permission%' FROM bodyshop_set_hold(7, 'parts') r), 'accounts: cannot put a car on hold (needs card edit)');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Enter paint%' FROM bodyshop_save_invoice_extras(7, 6100, NULL) r), 'accounts: paint and consumables both needed');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_save_invoice_extras(7, 6100, 900) r), 'accounts: saves paint & consumables');
SELECT pg_temp.ok((SELECT r->>'error' LIKE '%permission%' FROM bodyshop_step_tick_item(7, 5, 'after_photos', true) r), 'accounts: cannot tick a floor item');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_step_tick_item(7, 7, 'sent_to_surveyor', true) r), 'accounts: ticks "sent to surveyor"');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'You do not have permission%' FROM bodyshop_move_step(7, 'back', 'wrong invoice') r), 'accounts: cannot move a car back');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND (r->>'step')::int = 8 FROM bodyshop_move_step(7, 'forward') r), 'accounts: complete invoice gate → moves on to step 8');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Save the invoice amount and the DO amount%' FROM bodyshop_save_short_payment(7, '[]') r), 'short: needs invoice and DO first');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT step = 8 AND paint_material_amount = 6100 FROM bodyshop_repair_cards WHERE id = 7), 'accounts: step 8 stored, amounts on the card');
SELECT pg_temp.ok((SELECT source = 'web' AND direction = 'forward' FROM bodyshop_step_moves WHERE repair_card_id = 7 ORDER BY id DESC LIMIT 1), 'accounts: move logged');
UPDATE bodyshop_settlements SET do_amount = 40700 WHERE id = 70;

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000005');
SELECT pg_temp.ok((SELECT bodyshop_step_missing(7) @> '[{"key":"short_payment_reasons"}]'), 'short: reasons missing before saving');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Reasons add up to ₹6,000 but the short amount is ₹7,300.' FROM
  bodyshop_save_short_payment(7, '[{"code":"depreciation","amount":4900},{"code":"excess","amount":1100}]') r), 'short: reasons that do not add up are refused');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Write a note%' FROM bodyshop_save_short_payment(7, '[{"code":"other","amount":7300}]') r), 'short: "Other" needs a note');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Choose a reason%' FROM bodyshop_save_short_payment(7, '[{"code":"bribe","amount":7300}]') r), 'short: unknown reason refused');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM
  bodyshop_save_short_payment(7, '[{"code":"depreciation","amount":4900,"note":"50% on bumper"},{"code":"excess","amount":1000},{"code":"labour_reduced","amount":1400}]') r),
  'short: reasons adding up to invoice − DO are saved');
SELECT pg_temp.ok((SELECT NOT (bodyshop_step_missing(7) @> '[{"key":"short_payment_reasons"}]')), 'short: gate item ticks itself once they add up');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_save_short_payment(7, '[{"code":"depreciation","amount":7300}]') r), 'short: a new set can be saved');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT count(*) FILTER (WHERE replaced_at IS NOT NULL) = 3 AND count(*) FILTER (WHERE replaced_at IS NULL) = 1
                     FROM bodyshop_short_payment_reasons WHERE repair_card_id = 7), 'short: old reasons kept, marked replaced');
SELECT pg_temp.ok((SELECT short_settlement_reason = 'Depreciation on parts ₹7,300' FROM bodyshop_repair_cards WHERE id = 7), 'short: summary written to the old free-text field');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000004');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Only Accounts%' FROM bodyshop_save_short_payment(7, '[]') r), 'short: people without billing rights refused');
SELECT pg_temp.act_reset();

-- ── Manager control (phase 5) ───────────────────────────────────────────────
UPDATE bodyshop_repair_cards SET surveyor_name = 'R K Sharma', surveyor_contact = '9800000001', survey_date = current_date WHERE id = 7;
INSERT INTO bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, amount, txn_date)
VALUES (70, 7, 'insurance', 'do_component', 40700, current_date + 4);
INSERT INTO bodyshop_assignments (repair_card_id, job_card_number, painter_employee_code, painter_employee_name, painter_work_status,
                                  dentor_employee_code, dentor_employee_name, dentor_work_status, dentor_out_ts)
VALUES (7, 'JC-MBTPLT-JP1-2627-000007', 'P01', 'Ramesh Painter', 'work_inprocess', 'D01', 'Mahesh Denter', 'completed', now());
INSERT INTO bodyshop_floor_worker_role_qc (job_card_number, repair_card_id, floor_role, employee_code, qc_status, fail_reason, checked_at)
VALUES ('JC-MBTPLT-JP1-2627-000007', 7, 'painter', 'P01', 'fail', 'Paint run', now());
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group,
                                   received_at, promised_delivery_at, delivered_at, overall_status)
VALUES (8, 'JC-MBTPLT-JP1-2627-000008', 'RJ14CC0008', 'ANITA JAIN', 'JP1', 18, 'cash', 'individual',
        now() - interval '6 days', now() - interval '1 day', now(), 'delivered');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Only a manager%' FROM bodyshop_manager_control() r), 'control: advisor cannot open Manager control');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
CREATE TEMP TABLE _mc AS SELECT bodyshop_manager_control(now() - interval '30 days', now() + interval '1 day') AS r;
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND jsonb_array_length(r->'by_step') = 9 FROM _mc), 'control: manager gets all 9 steps');
SELECT pg_temp.ok((SELECT (r->'kpis'->>'delivered')::int = 1 AND (r->'kpis'->>'avg_days_in_out')::numeric = 6
                          AND (r->'kpis'->>'promised_missed')::int = 1 FROM _mc), 'control: delivered car, 6 days in → out, promised date missed');
SELECT pg_temp.ok((SELECT (r->'kpis'->>'qc_fail_cards')::int = 1 AND r->'kpis'->>'qc_top_reason' = 'Paint run' FROM _mc), 'control: QC fail and its reason counted');
SELECT pg_temp.ok((SELECT (r->'kpis'->>'short_total')::numeric = 7300 AND r->'kpis'->>'short_top_reason' = 'Depreciation on parts' FROM _mc),
  'control: short payment total uses current reasons only');
SELECT pg_temp.ok((SELECT (e->>'finished')::int >= 1 AND (e->>'on_time_pct')::int = 100 FROM _mc, jsonb_array_elements(r->'by_step') e WHERE (e->>'step')::int = 7),
  'control: finished step 7 visit counted as on time');
SELECT pg_temp.ok((SELECT (e->>'cars_now')::int >= 1 FROM _mc, jsonb_array_elements(r->'by_step') e WHERE (e->>'step')::int = 8), 'control: car at step 8 counted now');
SELECT pg_temp.ok((SELECT bool_or((e->>'repair_card_id')::int = 901) FROM _mc, jsonb_array_elements(r->'overdue') e), 'control: overdue list has the old card');
SELECT pg_temp.ok((SELECT bool_or(e->>'code' = 'P01' AND (e->>'jobs_now')::int = 1 AND (e->>'qc_fails')::int = 1)
                      AND bool_or(e->>'code' = 'D01' AND (e->>'jobs_now')::int = 0 AND (e->>'done_in_period')::int = 1)
                     FROM _mc, jsonb_array_elements(r->'floor') e), 'control: floor team jobs now / done / QC fails');
SELECT pg_temp.ok((SELECT bool_or(e->>'name' = 'R K Sharma' AND (e->>'cars')::int = 1 AND (e->>'invoice_to_do_days')::numeric = 4
                                  AND (e->>'short_pct')::numeric = 15.2)
                     FROM _mc, jsonb_array_elements(r->'surveyors') e), 'control: surveyor cars, invoice → DO days, short %');
SELECT pg_temp.ok((SELECT jsonb_array_length(r->'holds') = 6 FROM _mc), 'control: all hold reasons listed');
-- settings for automation
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_update_step_config('{"customer_messages":{"ready":false},"morning_summary":{"send_at":"10:30"}}') r),
  'settings: customer message and morning summary saved');
SELECT pg_temp.ok((SELECT customer_messages->>'ready' = 'false' AND customer_messages->>'received' = 'true' AND morning_summary->>'send_at' = '10:30'
                          AND morning_summary->>'send_to' = 'bodyshop_team' FROM bodyshop_step_config), 'settings: jsonb settings merge, others kept');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Unknown setting: do_email.hack' FROM bodyshop_update_step_config('{"do_email":{"hack":true}}') r), 'settings: unknown inner key refused');
SELECT pg_temp.ok((SELECT r->>'error' LIKE '%must be a boolean%' FROM bodyshop_update_step_config('{"customer_messages":{"ready":"yes"}}') r), 'settings: wrong type refused');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Morning summary time%' FROM bodyshop_update_step_config('{"morning_summary":{"send_at":"25:00"}}') r), 'settings: bad time refused');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Mailbox must%' FROM bodyshop_update_step_config('{"do_email":{"mailbox":"not an email"}}') r), 'settings: bad mailbox refused');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_update_step_config('{"do_email":{"mailbox":"do@example.com"}}') r), 'settings: mailbox saved');
-- checklist item switched off in Settings is not required, and comes back when switched on
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_update_step_settings(8, NULL, NULL,
  (SELECT jsonb_agg(CASE WHEN it->>'key' = 'do_copy' THEN it || '{"off":true}' ELSE it END) FROM bodyshop_step_settings s, jsonb_array_elements(s.required_items) it WHERE s.step = 8)) r),
  'settings: manager switches off the DO copy item');
SELECT pg_temp.ok((SELECT NOT (bodyshop_step_missing(7, 8) @> '[{"key":"do_copy"}]')
                      AND NOT ((bodyshop_step_checklist(7, 8))->'items' @> '[{"key":"do_copy"}]')), 'settings: switched-off item not asked for');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_update_step_settings(8, NULL, NULL,
  (SELECT jsonb_agg(it - 'off') FROM bodyshop_step_settings s, jsonb_array_elements(s.required_items) it WHERE s.step = 8)) r),
  'settings: switched back on');
SELECT pg_temp.ok((SELECT bodyshop_step_missing(7, 8) @> '[{"key":"do_copy"}]'), 'settings: item asked for again');
-- data problem: invoice ≠ DMS
SELECT pg_temp.ok((SELECT NOT EXISTS (SELECT 1 FROM bodyshop_step_data_problems() WHERE category = 'invoice_vs_dms' AND repair_card_id = 7)),
  'data problems: invoice = DMS not listed');
SELECT pg_temp.act_reset();
UPDATE public.test_dms_invoices SET total_invoice_amount = 47500;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000001');
SELECT pg_temp.ok((SELECT detail = '₹48,000 vs DMS ₹47,500' FROM bodyshop_step_data_problems() WHERE category = 'invoice_vs_dms' AND repair_card_id = 7),
  'data problems: invoice ≠ DMS listed with both amounts');
SELECT pg_temp.act_reset();

-- ── Floor app (phase 6): my jobs, start, problem ────────────────────────────
INSERT INTO public.users (id, role) VALUES ('00000000-0000-4000-a000-000000000006', 'staff'), ('00000000-0000-4000-a000-000000000007', 'staff');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000006', 'bodyshop_floor_work', true, true),
                                          ('00000000-0000-4000-a000-000000000007', 'bodyshop_floor_work', true, true);
INSERT INTO public.test_employee_links VALUES ('00000000-0000-4000-a000-000000000006', 'P01'), ('00000000-0000-4000-a000-000000000007', 'D02');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (9, 'JC-MBTPLT-JP1-2627-000009', 'RJ60XX4417', 'DEEPAK YADAV', 'JP1', 11, 'insurance', 'individual', now());
INSERT INTO bodyshop_assignments (repair_card_id, job_card_number, dentor_employee_code, dentor_employee_name, painter_employee_code, painter_employee_name,
                                  dentor_helper_employee_code, technician_employee_code)
VALUES (9, 'JC-MBTPLT-JP1-2627-000009', 'D02', 'Mahesh Denter', 'P01', 'Ramesh Painter', 'NOT_REQUIRED', NULL);

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_repair_cards WHERE id = 9), 'floor: painter cannot read repair cards directly');
SELECT pg_temp.ok((SELECT state = 'waiting' AND waiting_for = 'Denter' AND waiting_for_name = 'Mahesh Denter' AND reg_number = 'RJ60XX4417' AND step = 5
                     FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 9), 'floor: painter sees the car, waiting for the denter');
SELECT pg_temp.ok((SELECT state = 'in_progress' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 7), 'floor: job already in process shows as started');
SELECT pg_temp.ok((SELECT r->>'error' = 'Wait for the denter to finish first.' FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-000009', 'PAINTER') r),
  'floor: painter cannot start before denting is done');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000007');
SELECT pg_temp.ok((SELECT state = 'ready' AND role_label = 'Denter' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 9), 'floor: denter job is ready');
SELECT pg_temp.ok((SELECT r->>'error' = 'This job is not assigned to you.' FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-000009', 'PAINTER') r),
  'floor: cannot start someone else''s job');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-000009', 'DENTOR') r), 'floor: denter starts');
SELECT pg_temp.ok((SELECT state = 'in_progress' AND started_at IS NOT NULL FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 9), 'floor: start time shown');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Choose what%' FROM bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-000009', 'DENTOR', 'lunch') r), 'problem: unknown reason refused');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Write what%' FROM bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-000009', 'DENTOR', 'other') r), 'problem: "Other" needs a note');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND r->>'hold_reason_code' = 'parts'
                     FROM bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-000009', 'DENTOR', 'need_part', 'Left fender bracket') r), 'problem: need a part → on hold for parts');
SELECT pg_temp.ok((SELECT hold_reason_code = 'parts' AND hold_note = 'Need a part: Left fender bracket (Denter)' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 9),
  'problem: hold and note visible in my jobs');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_report_problem('JC-MBTPLT-JP1-2627-000009', 'DENTOR', 'extra_damage', 'Crack in apron') r),
  'problem: extra damage reported');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000004');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'You do not have permission%' FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-000009', 'DENTOR') r),
  'floor: people without floor rights refused');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_my_floor_jobs()), 'floor: no jobs for people without floor rights');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT hold_reason_code = 'other' AND hold_note LIKE 'Found extra damage: Crack in apron%' FROM bodyshop_repair_cards WHERE id = 9),
  'problem: extra damage → on hold (other) with the note');
SELECT pg_temp.ok((SELECT count(*) FILTER (WHERE alert_type = 'on_hold') = 1 AND count(*) FILTER (WHERE alert_type = 'extra_damage') = 1
                     FROM bodyshop_alert_log WHERE repair_card_id = 9 AND payload ? 'problem'), 'problem: whole-team alerts queued');
SELECT pg_temp.ok((SELECT count(*) = 3 FROM bodyshop_floor_role_events WHERE repair_card_id = 9), 'floor: start and problems logged');
SELECT pg_temp.ok((SELECT count(*) = 2 FROM bodyshop_hold_events WHERE repair_card_id = 9), 'problem: hold history kept (parts, then other)');
UPDATE bodyshop_assignments SET dentor_work_status = 'completed', dentor_out_ts = now() WHERE repair_card_id = 9;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000006');
SELECT pg_temp.ok((SELECT state = 'ready' AND waiting_for IS NULL FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 9), 'floor: painter ready once denting is done');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_floor_start_role('JC-MBTPLT-JP1-2627-000009', 'PAINTER') r), 'floor: painter starts');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000007');
SELECT pg_temp.ok((SELECT state = 'done' FROM bodyshop_my_floor_jobs() WHERE repair_card_id = 9), 'floor: finished job stays on today''s list as done');
SELECT pg_temp.act_reset();

-- refresh stored status
SELECT pg_temp.ok(bodyshop_refresh_step_status() >= 1, 'refresh: stored step_status updated');
SELECT pg_temp.ok((SELECT step_status = 'overdue' FROM bodyshop_repair_cards WHERE id = 901), 'refresh: old card is overdue');

\o
SELECT count(*) AS checks_passed FROM _results WHERE passed;
ROLLBACK;
