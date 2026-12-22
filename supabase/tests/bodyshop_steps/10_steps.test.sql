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
  'backfill: cash at old stage 14 → step 7 invoice (renumbered by DBL-0269)');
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
  'mapping: 18 old stages → 9 steps (insurance; DBL-0269: 14 re-inspection → 6, 15 invoice → 7)');
SELECT pg_temp.ok(
  (SELECT array_agg(bodyshop_step_for_stage(s, 'cash') ORDER BY s) FROM generate_series(1, 18) s)
    = '{1,1,1,1,1,2,2,5,5,5,5,5,5,7,7,9,9,9}'::smallint[],
  'mapping: cash never lands on steps 3, 4, 6, 8');
SELECT pg_temp.ok(bodyshop_step_neighbour(2, 'cash', 1) = 5 AND bodyshop_step_neighbour(5, 'foc', 1) = 7
                  AND bodyshop_step_neighbour(7, 'cash', 1) = 9 AND bodyshop_step_neighbour(9, 'cash', -1) = 7
                  AND bodyshop_step_neighbour(5, 'insurance', 1) = 6 AND bodyshop_step_neighbour(6, 'insurance', 1) = 7
                  AND bodyshop_step_neighbour(8, 'insurance', -1) = 7,
  'check 2: cash/FOC skip steps 3, 4, 6, 8 both ways; insurance re-inspection → invoice');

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
SELECT pg_temp.ok((SELECT bool_and(row(t.*)::text = row(f.*)::text)
                     FROM unnest(ARRAY['2026-12-12 10:00+05:30', '2026-12-12 10:30+05:30', '2026-12-12 11:01+05:30']::timestamptz[]) w(at)
                     CROSS JOIN LATERAL bodyshop_step_timing(1, w.at) t
                     CROSS JOIN LATERAL (SELECT * FROM bodyshop_step_timing_for_card((SELECT c FROM bodyshop_repair_cards c WHERE id = 1), w.at)) f),
  'DBL-0217: timing from the card row = timing by card id');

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
-- DBL-0216: the estimate item needs the estimate file too
SELECT pg_temp.ok((SELECT bodyshop_step_missing_for_card(c, 2) @> '[{"key":"estimate"}]' FROM bodyshop_repair_cards c WHERE id = 1),
  'estimate: amount without the estimate file is not done');
SELECT pg_temp.ok((SELECT NOT bodyshop_step_item_auto(c, 'estimate') FROM bodyshop_repair_cards c WHERE id = 1), 'estimate: item not ticked without the file');
INSERT INTO bodyshop_repair_card_documents (repair_card_id, doc_key, storage_bucket, storage_path, file_name)
VALUES (1, 'doc_estimate', 'autodoc', 'JP1/est/1.pdf', 'estimate.pdf');
SELECT pg_temp.ok((SELECT bodyshop_step_item_auto(c, 'estimate') FROM bodyshop_repair_cards c WHERE id = 1), 'estimate: amount + file → done');
UPDATE bodyshop_repair_cards SET estimated_amount = NULL WHERE id = 1;
SELECT pg_temp.ok((SELECT NOT bodyshop_step_item_auto(c, 'estimate') FROM bodyshop_repair_cards c WHERE id = 1), 'estimate: file without an amount is not done');
UPDATE bodyshop_repair_cards SET estimated_amount = 25000 WHERE id = 1;
SELECT pg_temp.ok((SELECT it->>'hint' = 'Estimate amount and the estimate file (PDF or photo)'
                     FROM bodyshop_step_settings s, jsonb_array_elements(s.required_items) it WHERE s.step = 2 AND it->>'key' = 'estimate'),
  'estimate: step 2 hint mentions the file');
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
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_step_board(ARRAY[2])), 'rls: board row of another branch card is invisible (DBL-0217)');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_step_board(ARRAY[1, 2])), 'rls: board returns only the visible card (DBL-0217)');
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
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at,
                                   reinspection_parts_entry_done, reinspection_final_labour_amount)
VALUES (7, 'JC-MBTPLT-JP1-2627-000007', 'RJ14CC0007', 'SUNIL MEENA', 'JP1', 15, 'insurance', 'individual', now(), true, 9000);
INSERT INTO bodyshop_settlements (id, repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount)
VALUES (70, 7, 'JC-MBTPLT-JP1-2627-000007', 'INV-JP1-0007', current_date, 48000);
INSERT INTO public.test_dms_invoices VALUES ('JC-MBTPLT-JP1-2627-000007', 47000);
SELECT pg_temp.ok((SELECT step = 7 FROM bodyshop_repair_cards WHERE id = 7), 'money: card at old stage 15 starts at step 7 invoice (DBL-0269: re-inspection first)');
SELECT pg_temp.ok((SELECT NOT bodyshop_step_item_auto(c, 'matches_dms') FROM bodyshop_repair_cards c WHERE id = 7), 'money: invoice ≠ live DMS invoice → not matched');
UPDATE public.test_dms_invoices SET total_invoice_amount = 48000;
SELECT pg_temp.ok((SELECT bodyshop_step_item_auto(c, 'matches_dms') FROM bodyshop_repair_cards c WHERE id = 7), 'money: invoice = live DMS invoice → matched');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000005');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'You do not have permission%' FROM bodyshop_set_hold(7, 'parts') r), 'accounts: cannot put a car on hold (needs card edit)');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Enter paint%' FROM bodyshop_save_invoice_extras(7, 6100, NULL) r), 'accounts: paint and consumables both needed');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_save_invoice_extras(7, 6100, 900) r), 'accounts: saves paint & consumables');
SELECT pg_temp.ok((SELECT r->>'error' LIKE '%permission%' FROM bodyshop_step_tick_item(7, 5, 'after_photos', true) r), 'accounts: cannot tick a floor item');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'You do not have permission%' FROM bodyshop_move_step(7, 'back', 'wrong invoice') r), 'accounts: cannot move a car back');
SELECT pg_temp.ok((SELECT jsonb_array_length(m) = 1 AND m @> '[{"key":"invoice_copy"}]' FROM bodyshop_step_missing(7, 7) m), 'invoice: only the copy of the invoice still missing');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'This item is filled in automatically%' FROM bodyshop_step_tick_item(7, 7, 'invoice_copy', true) r), 'invoice: copy cannot be ticked by hand');
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean FROM bodyshop_move_step(7, 'forward') r), 'invoice: no copy → cannot move on');
SELECT pg_temp.act_reset();
INSERT INTO public.bodyshop_repair_card_documents (dealer_code, repair_card_id, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes)
VALUES ('JP1', 7, 'doc_invoice', 'autodoc', 'JP1/service-advisor-bodyshop-docs/7/doc_invoice/inv.pdf', 'inv.pdf', 'application/pdf', 120000);
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000005');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND (r->>'step')::int = 8 FROM bodyshop_move_step(7, 'forward') r), 'accounts: complete invoice gate → moves on to step 8 DO');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Save the invoice amount and the DO amount%' FROM bodyshop_save_short_payment(7, '[]') r), 'short: needs invoice and DO first');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT step = 8 AND paint_material_amount = 6100 FROM bodyshop_repair_cards WHERE id = 7), 'accounts: step 8 stored, amounts on the card');
SELECT pg_temp.ok((SELECT source = 'web' AND direction = 'forward' AND from_step = 7 FROM bodyshop_step_moves WHERE repair_card_id = 7 ORDER BY id DESC LIMIT 1), 'accounts: move logged');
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
INSERT INTO bodyshop_floor_worker_role_qc (job_card_number, repair_card_id, dealer_code, floor_role, employee_code, qc_status, fail_reason, checked_at)
VALUES ('JC-MBTPLT-JP1-2627-000007', 7, 'MBTPLT', 'painter', 'P01', 'fail', 'Paint run', now());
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

-- ── Automation (phase 7) ─────────────────────────────────────────────────────
UPDATE bodyshop_step_config SET
  customer_messages = '{"received":true,"estimate":true,"approved":true,"work_started":true,"promised_changed":true,"ready":true}',
  morning_summary = '{"enabled":true,"send_at":"09:00","send_to":"bodyshop_team"}',
  do_email = '{"mailbox":null,"attach_by_claim":true,"read_amount":true,"unmatched_to_problems":true}';
-- customer messages from card events
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 9 AND alert_type = 'customer_received'
                     AND recipients = 'customer' AND status = 'pending' AND dedupe_key = 'once'), 'wa: new card queues "car received"');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 9 AND alert_type = 'customer_work_started'),
  'wa: first floor job started queues "work started" once (denter, then painter)');
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_phone, branch, current_stage, payment_type, customer_group,
                                   received_at, customer_told_share_amount, claim_intimation_no)
VALUES (10, 'JC-MBTPLT-JP1-2627-000010', 'RJ14CD5678', 'ANITA SHARMA', '9829012345', 'JP1', 9, 'insurance', 'individual', now(), 4200, 'CLM/123-45');
SELECT pg_temp.ok((SELECT step = 4 FROM bodyshop_repair_cards WHERE id = 10), 'wa: test card at step 4');
UPDATE bodyshop_repair_cards SET current_stage = 10 WHERE id = 10;
SELECT pg_temp.ok((SELECT payload->>'customer_share' = '4200.00' FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'customer_approved'),
  'wa: step 4 → 5 queues "insurance approved" with the customer share');
UPDATE bodyshop_repair_cards SET current_stage = 17 WHERE id = 10;
SELECT pg_temp.ok((SELECT step = 6 FROM bodyshop_repair_cards WHERE id = 10), 'DBL-0269: no parts entry / final labour → held on step 6 re-inspection');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'customer_reinspection'), 'DBL-0269: step 6 queues "repair done, re-inspection"');
UPDATE bodyshop_repair_cards SET reinspection_parts_entry_done = true WHERE id = 10;
SELECT pg_temp.ok((SELECT step = 6 FROM bodyshop_repair_cards WHERE id = 10), 'DBL-0269: parts entry alone → still held');
UPDATE bodyshop_repair_cards SET reinspection_final_labour_amount = 5200 WHERE id = 10;
SELECT pg_temp.ok((SELECT step = 9 FROM bodyshop_repair_cards WHERE id = 10), 'DBL-0269: both filled in → follows the old stage on (step 9)');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type IN ('customer_ready', 'customer_do_received')), 'wa: into step 9 queues "car ready" (insurance: "DO received", DBL-0263)');
UPDATE bodyshop_repair_cards SET current_stage = 16 WHERE id = 10;
UPDATE bodyshop_repair_cards SET current_stage = 17 WHERE id = 10;
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type IN ('customer_ready', 'customer_do_received')), 'wa: back and forward again does not send twice');
INSERT INTO bodyshop_repair_cards (id, job_card_no, branch, current_stage, payment_type, customer_group, received_at)
VALUES (11, 'JC-MBTPLT-JP1-2627-000011', 'JP1', 6, 'cash', 'individual', now());
UPDATE bodyshop_repair_cards SET estimated_amount = 18500 WHERE id = 11;
UPDATE bodyshop_repair_cards SET estimated_amount = 19000 WHERE id = 11;
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(payload->>'amount') = '18500.00' FROM bodyshop_alert_log WHERE repair_card_id = 11 AND alert_type = 'customer_estimate'),
  'wa: cash estimate saved queues "estimate" once with the amount');
UPDATE bodyshop_step_config SET customer_messages = customer_messages || '{"received":false}';
INSERT INTO bodyshop_repair_cards (id, job_card_no, branch, current_stage, payment_type, customer_group, received_at)
VALUES (12, 'JC-MBTPLT-JP1-2627-000012', 'JP1', 1, 'insurance', 'firm', now());
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_alert_log WHERE repair_card_id = 12), 'wa: message switched off in Settings is not queued');
UPDATE bodyshop_step_config SET customer_messages = customer_messages || '{"received":true}';
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
DO $$ BEGIN
  INSERT INTO bodyshop_alert_log (repair_card_id, alert_type, recipients, channel, created_by)
  VALUES (10, 'customer_ready', 'customer', 'whatsapp', auth.uid());
  INSERT INTO _results (name, passed) VALUES ('wa: users cannot queue customer messages themselves', false);
  RAISE EXCEPTION 'FAILED: wa: users cannot queue customer messages themselves';
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO _results (name, passed) VALUES ('wa: users cannot queue customer messages themselves', true);
END $$;
SELECT pg_temp.act_reset();

-- shop hours, overdue alerts (repeat), morning summary
SELECT pg_temp.ok(bodyshop_in_shop_hours((current_date + time '12:00') AT TIME ZONE 'Asia/Kolkata')
                  AND NOT bodyshop_in_shop_hours((current_date + time '19:30') AT TIME ZONE 'Asia/Kolkata')
                  AND NOT bodyshop_in_shop_hours((current_date + time '08:59') AT TIME ZONE 'Asia/Kolkata'), 'alerts: shop hours 9:00–19:00 IST');
SELECT pg_temp.ok(bodyshop_queue_overdue_alerts((current_date + time '21:00') AT TIME ZONE 'Asia/Kolkata') = 0, 'alerts: no overdue alerts out of shop hours');
UPDATE bodyshop_step_config SET working_hours_only = false;   -- the clock below uses the real time of the test run
DELETE FROM bodyshop_alert_log WHERE alert_type = 'overdue';
SELECT pg_temp.ok(bodyshop_queue_overdue_alerts(now()) >= 1, 'alerts: overdue cars queued in shop hours');
SELECT pg_temp.ok((SELECT payload->>'owner' IS NOT NULL AND recipients = 'bodyshop_team' AND (payload->>'repeat')::boolean = false
                     FROM bodyshop_alert_log WHERE repair_card_id = 901 AND alert_type = 'overdue'), 'alerts: overdue alert names the step owner, to the whole team');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_alert_log a JOIN bodyshop_repair_cards c ON c.id = a.repair_card_id
                    WHERE a.alert_type = 'overdue' AND c.hold_reason_code IS NOT NULL), 'alerts: cars on hold get no overdue alert');
SELECT pg_temp.ok(bodyshop_queue_overdue_alerts(now() + interval '3 hours') = 0, 'alerts: not repeated within 4 hours');
UPDATE bodyshop_alert_log SET created_at = created_at - interval '5 hours' WHERE alert_type = 'overdue';
SELECT pg_temp.ok(bodyshop_queue_overdue_alerts(now()) >= 1, 'alerts: repeated after 4 hours');
SELECT pg_temp.ok((SELECT bool_and((payload->>'repeat')::boolean) FROM bodyshop_alert_log WHERE alert_type = 'overdue' AND created_at > now() - interval '1 minute'),
  'alerts: repeat is marked as a repeat');
UPDATE bodyshop_step_config SET working_hours_only = true;
SELECT pg_temp.ok(NOT bodyshop_queue_morning_summary((current_date + time '08:30') AT TIME ZONE 'Asia/Kolkata'), 'summary: not before 9:00');
SELECT pg_temp.ok(bodyshop_queue_morning_summary((current_date + time '09:05') AT TIME ZONE 'Asia/Kolkata'), 'summary: queued at 9:05');
SELECT pg_temp.ok(NOT bodyshop_queue_morning_summary((current_date + time '09:15') AT TIME ZONE 'Asia/Kolkata'), 'summary: once a day');
SELECT pg_temp.ok(NOT bodyshop_queue_morning_summary((current_date + 1 + time '13:00') AT TIME ZONE 'Asia/Kolkata'), 'summary: not later than 3 hours after the time');
SELECT pg_temp.ok((SELECT (payload->>'active')::int >= 3 AND payload ? 'overdue' AND payload ? 'data_problems' AND repair_card_id IS NULL
                     FROM bodyshop_alert_log WHERE alert_type = 'morning_summary'), 'summary: counts in the payload');
UPDATE bodyshop_step_config SET morning_summary = morning_summary || '{"enabled":false}';
SELECT pg_temp.ok(NOT bodyshop_queue_morning_summary((current_date + 1 + time '09:05') AT TIME ZONE 'Asia/Kolkata'), 'summary: switched off → nothing');
UPDATE bodyshop_step_config SET morning_summary = morning_summary || '{"enabled":true}';

-- recipients, app push
INSERT INTO employee_master (employee_code, employee_name, department, role, mobile_no) VALUES
 ('BS-SA1', 'Amit Verma', 'BODY SHOP', 'SA', NULL), ('SV-1', 'Suresh Survey', 'Service', 'SURVEY', '9876500001'),
 ('SVC-1', 'Vikas Service', 'SERVICE', 'SA', '9876500002'), ('BS-OLD', 'Old Staff', 'BODY SHOP', 'SA', NULL);
UPDATE employee_master SET is_active = false WHERE employee_code = 'BS-OLD';
INSERT INTO user_employee_links VALUES ('00000000-0000-4000-a000-000000000002', 'BS-SA1', '3000840', true),
  ('00000000-0000-4000-a000-000000000003', 'SV-1', '3000840', true), ('00000000-0000-4000-a000-000000000004', 'SVC-1', '3000840', true),
  ('00000000-0000-4000-a000-000000000006', 'BS-OLD', '3000840', true);
INSERT INTO auth.users VALUES ('00000000-0000-4000-a000-000000000002', '919829000002');
SELECT pg_temp.ok((SELECT array_agg(user_id ORDER BY user_id) = ARRAY['00000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000003']::uuid[]
                     FROM bodyshop_alert_recipients('bodyshop_team')), 'recipients: bodyshop staff and surveyors; not service staff or inactive employees');
SELECT pg_temp.ok((SELECT phone = '919829000002' FROM bodyshop_alert_recipients('bodyshop_team') WHERE user_id = '00000000-0000-4000-a000-000000000002')
                  AND (SELECT phone = '9876500001' FROM bodyshop_alert_recipients('bodyshop_team') WHERE user_id = '00000000-0000-4000-a000-000000000003'),
  'recipients: login phone first, else employee mobile');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_alert_recipients('managers')), 'recipients: managers only when asked');
INSERT INTO device_push_tokens (audience, user_id, device_token) VALUES
 ('staff', '00000000-0000-4000-a000-000000000002', 'ExponentPushToken[a]'),
 ('staff', '00000000-0000-4000-a000-000000000004', 'ExponentPushToken[b]'),
 ('customer', NULL, 'ExponentPushToken[c]');
SELECT pg_temp.ok((SELECT bodyshop_alert_push(id, 'Overdue', 'RJ14 step 4') = 1 FROM bodyshop_alert_log WHERE repair_card_id = 901 AND alert_type = 'overdue' ORDER BY id LIMIT 1),
  'push: one staff token of the team gets the alert');
SELECT pg_temp.ok((SELECT bodyshop_alert_push(id, 'Overdue', 'again') = 0 FROM bodyshop_alert_log WHERE repair_card_id = 901 AND alert_type = 'overdue' ORDER BY id LIMIT 1),
  'push: never pushed twice for the same alert');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM customer_push_outbox WHERE event_key LIKE 'bodyshop_alert:%' AND data->>'type' = 'bodyshop_alert')
                  AND (SELECT count(*) >= 1 FROM test_push_pokes), 'push: row in the existing outbox, sender poked');
SELECT pg_temp.ok((SELECT bodyshop_alert_push(id, 'x', 'y') = 0 FROM bodyshop_alert_log WHERE recipients = 'customer' LIMIT 1), 'push: customer messages are not pushed to staff');

-- claim / finish
UPDATE bodyshop_alert_log SET status = 'skipped' WHERE status = 'pending';
INSERT INTO bodyshop_alert_log (repair_card_id, step, alert_type, payload) VALUES (10, 9, 'moved_back', '{}'), (10, 9, 'on_hold', '{}');
INSERT INTO bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_at) VALUES (10, 9, 'hold_cleared', '{}', now() - interval '5 hours');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(attempts = 1 AND claimed_at IS NOT NULL AND status = 'pending') FROM bodyshop_alert_claim(10)), 'sender: claims pending rows');
SELECT pg_temp.ok((SELECT status = 'skipped' AND error LIKE '%stale%' FROM bodyshop_alert_log WHERE alert_type = 'hold_cleared' AND repair_card_id = 10), 'sender: old team alert skipped as stale');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_alert_claim(10)), 'sender: a claimed row is not claimed again');
SELECT bodyshop_alert_finish(id, 'sent', NULL, 'wamid.1', 2) FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'moved_back' AND status = 'pending';
SELECT bodyshop_alert_finish(id, 'retry', 'meta_500') FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'on_hold' AND status = 'pending';
SELECT pg_temp.ok((SELECT status = 'sent' AND sent_at IS NOT NULL AND whatsapp_count = 2 AND message_id = 'wamid.1' FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'moved_back'),
  'sender: sent row marked');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_alert_claim(10)), 'sender: retry waits 5 minutes');
UPDATE bodyshop_alert_log SET claimed_at = now() - interval '11 minutes' WHERE repair_card_id = 10 AND alert_type = 'on_hold';
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_claim(10)), 'sender: retry is claimed again later');
SELECT bodyshop_alert_finish(id, 'retry', 'meta_500') FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'on_hold';
UPDATE bodyshop_alert_log SET claimed_at = now() - interval '11 minutes' WHERE repair_card_id = 10 AND alert_type = 'on_hold';
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_claim(10)), 'sender: third try');
SELECT bodyshop_alert_finish(id, 'retry', 'meta_500') FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'on_hold';
SELECT pg_temp.ok((SELECT status = 'failed' AND error = 'meta_500' FROM bodyshop_alert_log WHERE repair_card_id = 10 AND alert_type = 'on_hold'), 'sender: failed after 3 tries');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_alert_claim(integer)', 'EXECUTE')
                  AND NOT has_function_privilege('authenticated', 'public.bodyshop_alert_push(bigint, text, text, jsonb)', 'EXECUTE')
                  AND NOT has_function_privilege('authenticated', 'public.bodyshop_automation_tick()', 'EXECUTE'), 'sender: functions are service-only');
SELECT pg_temp.ok((SELECT (r->>'pending')::boolean IS NOT NULL FROM bodyshop_automation_tick() r), 'tick: runs');

-- checklist items that tick themselves now
SELECT pg_temp.ok((SELECT bodyshop_step_missing(10, 9) @> '[{"key":"car_ready_wa"}]'), 'gate: "car ready" WhatsApp not sent yet → missing');
UPDATE bodyshop_alert_log SET status = 'sent', sent_at = now(), push_count = 1 WHERE repair_card_id = 10 AND alert_type IN ('customer_ready', 'customer_do_received');
SELECT pg_temp.ok((SELECT bodyshop_step_missing(10, 9) @> '[{"key":"car_ready_wa"}]'), 'gate: only the app notification went → WhatsApp item still missing (DBL-0263)');
UPDATE bodyshop_alert_log SET whatsapp_count = 1 WHERE repair_card_id = 10 AND alert_type IN ('customer_ready', 'customer_do_received');
SELECT pg_temp.ok((SELECT NOT (bodyshop_step_missing(10, 9) @> '[{"key":"car_ready_wa"}]')), 'gate: "car ready" WhatsApp sent → ticked');
SELECT pg_temp.ok((SELECT bodyshop_step_missing(10, 8) @> '[{"key":"do_copy"}]'), 'gate: no DO email → DO copy missing');
INSERT INTO insurance_recon_events (source_event_id, event_type, insurer, claim_raw, claim_norm, match_key, vehicle, insured_name, email_date_ist, do_amount_inr, email_subject)
VALUES ('g1', 'insurance_do', 'ICICI Lombard', 'CLM/123-45', 'CLM12345', 'K1', 'RJ14CD5678', 'ANITA SHARMA', current_date - 1, 50000, 'DO for claim CLM/123-45');
SELECT pg_temp.ok((SELECT NOT (bodyshop_step_missing(10, 8) @> '[{"key":"do_copy"}]')), 'gate: DO email for the claim → DO copy ticked');
SELECT pg_temp.ok((SELECT do_amount = 50000 AND matched_by = 'claim_no' AND insurer = 'ICICI Lombard' FROM bodyshop_mailbox_do(10)), 'mailbox: DO amount and insurer offered for the car');
SELECT pg_temp.ok((SELECT do_amount IS NULL FROM bodyshop_repair_cards WHERE id = 10), 'mailbox: card DO amount is not written automatically');
INSERT INTO insurance_recon_events (source_event_id, event_type, claim_raw, claim_norm, match_key, email_date_ist)
VALUES ('g2', 'insurance_do', 'OTHER-9', 'OTHER9', 'K2', current_date);
INSERT INTO insurance_recon_claim_status VALUES ('K2', 11, 21000);
SELECT pg_temp.ok((SELECT do_amount = 21000 AND matched_by = 'matcher' FROM bodyshop_mailbox_do(11)), 'mailbox: recon matcher link used, amount from the matcher');
UPDATE bodyshop_step_config SET do_email = do_email || '{"attach_by_claim":false}';
SELECT pg_temp.ok((SELECT bodyshop_step_missing(10, 8) @> '[{"key":"do_copy"}]'), 'gate: attach-by-claim off → DO copy back to hand tick');
UPDATE bodyshop_step_config SET do_email = do_email || '{"attach_by_claim":true}';
INSERT INTO insurance_recon_events (source_event_id, event_type, insurer, claim_raw, claim_norm, match_key, vehicle, insured_name, email_date_ist, do_amount_inr, excluded_from_post)
VALUES ('g3', 'insurance_do', 'HDFC Ergo', 'ZZ-999', 'ZZ999', 'K3', 'RJ45ZZ0001', 'NOBODY', current_date - 2, 12345, false),
       ('g4', 'insurance_do', 'HDFC Ergo', 'OLD-1', 'OLD1', 'K4', NULL, NULL, current_date - 45, 100, false),
       ('g5', 'insurance_do', 'HDFC Ergo', 'EX-1', 'EX1', 'K5', NULL, NULL, current_date - 1, 100, true);
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(detail) LIKE 'Claim ZZ-999 · HDFC Ergo · DO ₹12,345%' AND bool_and(repair_card_id IS NULL)
                     FROM bodyshop_step_data_problems(NULL) WHERE category = 'do_email_unmatched'),
  'problems: DO email not matched to a car (recent, not excluded, not matched)');
UPDATE bodyshop_step_config SET do_email = do_email || '{"unmatched_to_problems":false}';
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bodyshop_step_data_problems(NULL) WHERE category = 'do_email_unmatched'), 'problems: unmatched DO list can be switched off');
UPDATE bodyshop_step_config SET do_email = do_email || '{"unmatched_to_problems":true}';

-- document reading
INSERT INTO bodyshop_repair_card_documents (repair_card_id, doc_key, storage_bucket, storage_path, content_type)
VALUES (10, 'doc_survey_approval', 'autodoc', 'x/10/approval.jpg', 'image/jpeg'), (10, 'doc_rc', 'autodoc', 'x/10/rc.jpg', 'image/jpeg');
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(doc_key) = 'doc_survey_approval' FROM bodyshop_doc_reads WHERE repair_card_id = 10 AND status = 'queued'),
  'ocr: approval copy upload queues a read (RC is not read)');
UPDATE bodyshop_repair_card_documents SET storage_path = 'x/10/approval2.jpg'   -- re-upload = upsert on (card, doc_key)
 WHERE repair_card_id = 10 AND doc_key = 'doc_survey_approval';
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_doc_reads WHERE repair_card_id = 10), 'ocr: one open read per card and document');
SELECT pg_temp.ok((SELECT count(*) = 1 AND min(storage_path) = 'x/10/approval2.jpg' AND min(storage_bucket) = 'autodoc' FROM bodyshop_doc_read_claim(5)), 'ocr: reader claims it with the current file');
SELECT bodyshop_doc_read_finish(id, 'done',
  '{"approved_amount": 61234, "claim_no": "CLM/123-45", "lines": [{"description": "Bumper front", "kind": "part", "action": "replace", "amount": 8000},
    {"description": "Headlamp LH", "kind": "part", "action": "replace", "amount": 6500}, {"description": "Bumper paint", "kind": "paint", "amount": 3000}]}',
  NULL, 'gpt-4o-mini') FROM bodyshop_doc_reads WHERE repair_card_id = 10;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000004');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'You do not have permission%' FROM bodyshop_doc_reads d, bodyshop_apply_doc_read(d.id, '{approved_amount}') r WHERE d.repair_card_id = 10)
                  IS NOT FALSE, 'ocr: people without edit rights cannot use the reading');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');
SELECT pg_temp.ok((SELECT r->>'error' = 'Choose what to use.' FROM bodyshop_doc_reads d, bodyshop_apply_doc_read(d.id, '{do_amount}') r WHERE d.repair_card_id = 10),
  'ocr: only approved amount and parts can be used');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_doc_reads d, bodyshop_apply_doc_read(d.id, '{approved_amount,approved_parts}') r WHERE d.repair_card_id = 10),
  'ocr: advisor uses the reading');
SELECT pg_temp.ok((SELECT insurance_approved_amount = 61234 AND approved_parts = E'Bumper front (replace) ₹8,000\nHeadlamp LH (replace) ₹6,500' FROM bodyshop_repair_cards WHERE id = 10),
  'ocr: approved amount and parts list (parts only) saved on the card');
SELECT pg_temp.ok((SELECT applied_by = '00000000-0000-4000-a000-000000000002' AND applied_fields @> '{approved_amount,approved_parts}' FROM bodyshop_doc_reads WHERE repair_card_id = 10),
  'ocr: who used it is kept');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean AND (r->>'queued')::boolean FROM bodyshop_request_doc_read(10) r), 'ocr: read again on request');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'Upload the approval copy%' FROM bodyshop_request_doc_read(11) r), 'ocr: read needs an uploaded approval copy');
SELECT pg_temp.act_reset();


-- ── Re-inspection email (DBL-0209) ───────────────────────────────────────────
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group,
                                   surveyor_name, surveyor_contact, received_at)
VALUES (41, 'JC-MBTPLT-JP1-2627-000041', 'RJ14CC0012', 'ANIL VERMA', 'JP1', 14, 'insurance', 'individual', 'R K Sharma', '+91 98000-00001', now()),
       (42, 'JC-MBTPLT-JP1-2627-000042', 'RJ14CC0013', 'GITA RAO', 'JP1', 14, 'insurance', 'individual', 'New Surveyor', '9811111111', now());
SELECT pg_temp.ok((SELECT step = 6 FROM bodyshop_repair_cards WHERE id = 41), 'reinsp: old stage 14 (re-inspection) → step 6 re-inspection (DBL-0269)');
SELECT pg_temp.ok((SELECT bodyshop_step_checklist(41, 6)->'items' @> '[{"key":"reinspection_email"},{"key":"reinspection"},{"key":"parts_entry_done"},{"key":"final_labour_amount"}]'::jsonb),
  'reinsp: step 6 asks for the email, the visit, parts entry done and the final labour amount');
SELECT pg_temp.ok((SELECT NOT (bodyshop_step_checklist(41, 7)->'items' @> '[{"key":"sent_to_surveyor"}]'::jsonb)
                      AND bodyshop_step_checklist(41, 7)->'items' @> '[{"key":"invoice_copy"}]'::jsonb), 'reinsp: invoice step (7) asks for the invoice copy');
SELECT pg_temp.ok((SELECT NOT (bodyshop_step_checklist(11, 7)->'items' @> '[{"key":"invoice_copy"}]'::jsonb)), 'reinsp: cash car not asked for an invoice copy');
DO $$ BEGIN
  INSERT INTO public.bodyshop_repair_card_documents (dealer_code, repair_card_id, doc_key, storage_bucket, storage_path)
  VALUES ('JP1', 41, 'doc_bogus', 'autodoc', 'x');
  RAISE EXCEPTION 'unknown doc key accepted';
EXCEPTION WHEN check_violation THEN NULL; END $$;
SELECT pg_temp.ok(true, 'reinsp: unknown document keys still refused');
INSERT INTO public.settings_bodyshop_surveyors (surveyor_name, surveyor_contact_number, surveyor_email)
VALUES ('R. K. Sharma', '9800000001', 'rk.sharma@surveyors.example'), ('Other', '9822222222', 'other@surveyors.example');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000003');
SELECT pg_temp.ok((SELECT email = 'rk.sharma@surveyors.example' AND source = 'surveyor_list' FROM bodyshop_surveyor_email_suggestion(41)),
  'reinsp: surveyor email found in the list by phone (name typed differently)');
SELECT pg_temp.ok((SELECT email IS NULL AND source = 'none' FROM bodyshop_surveyor_email_suggestion(42)), 'reinsp: unknown surveyor → no suggestion');
SELECT pg_temp.ok((SELECT r->>'error' = 'Enter valid email addresses.' FROM bodyshop_log_surveyor_email(42, 'sent', '{not-an-email}', '{}', 'S', 'B', '[]') r),
  'reinsp: bad address refused');
SELECT pg_temp.ok((SELECT r->>'error' = 'Enter valid email addresses.' FROM bodyshop_log_surveyor_email(42, 'sent', '{}', '{}', 'S', 'B', '[]') r),
  'reinsp: needs a recipient');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_log_surveyor_email(42, 'failed', '{new.surveyor@surveyors.example}', '{}', 'Ready', 'B', '[]', 'Resend 500') r),
  'reinsp: failed attempt logged');
SELECT pg_temp.ok((SELECT bodyshop_step_item_auto(c, 'reinspection_email') IS NULL FROM bodyshop_repair_cards c WHERE id = 42),
  'reinsp: failed email does not tick the item');
SELECT pg_temp.ok((SELECT email IS NULL FROM bodyshop_surveyor_email_suggestion(42)), 'reinsp: failed address is not offered next time');
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_log_surveyor_email(42, 'sent', '{ New.Surveyor@Surveyors.example }', '{advisor@dealer.example}',
                    'Car ready for re-inspection', 'Dear Sir', '[{"kind":"invoice","filename":"inv.pdf"},{"kind":"photo","filename":"p1.jpg"}]') r),
  'reinsp: sent email logged');
SELECT pg_temp.ok((SELECT to_emails = '{new.surveyor@surveyors.example}' AND cc_emails = '{advisor@dealer.example}' AND status = 'sent'
                          AND jsonb_array_length(attachments) = 2 AND surveyor_contact = '9811111111' AND sent_by = '00000000-0000-4000-a000-000000000003'
                     FROM bodyshop_surveyor_emails WHERE repair_card_id = 42 AND status = 'sent'), 'reinsp: addresses cleaned, attachments, surveyor and sender kept');
SELECT pg_temp.ok((SELECT bodyshop_step_item_auto(c, 'reinspection_email') FROM bodyshop_repair_cards c WHERE id = 42), 'reinsp: sent email ticks the item');
SELECT pg_temp.ok((SELECT r->>'error' LIKE 'This item is filled in automatically%' FROM bodyshop_step_tick_item(42, 6, 'reinspection_email', false) r),
  'reinsp: sent email cannot be unticked by hand');
SELECT pg_temp.ok((SELECT email = 'new.surveyor@surveyors.example' AND source = 'last_used' FROM bodyshop_surveyor_email_suggestion(42)),
  'reinsp: last address used is offered when the list has none');
SELECT pg_temp.act_reset();

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000005');   -- Accounts (EDP): may send after making the invoice
SELECT pg_temp.ok((SELECT (r->>'ok')::boolean FROM bodyshop_log_surveyor_email(41, 'sent', '{rk.sharma@surveyors.example}', '{}', 'Ready', 'B', '[]') r),
  'reinsp: accounts can send it from the invoice step');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_surveyor_emails WHERE repair_card_id = 41), 'reinsp: accounts see the log');
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000004');   -- no bodyshop rights
SELECT pg_temp.ok((SELECT NOT (r->>'ok')::boolean AND r->>'error' ~ '^(You do not have permission|Repair card not found)' FROM bodyshop_log_surveyor_email(41, 'sent', '{a@b.example}', '{}', 'S', 'B', '[]') r),
  'reinsp: people without rights cannot log an email');
DO $$ BEGIN
  INSERT INTO public.bodyshop_surveyor_emails (repair_card_id, status, to_emails, subject) VALUES (41, 'sent', '{a@b.example}', 'fake');
  RAISE EXCEPTION 'direct insert allowed';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
SELECT pg_temp.ok(true, 'reinsp: direct insert by people without rights refused');
SELECT pg_temp.act_reset();


\o
SELECT count(*) AS checks_passed FROM _results WHERE passed;
ROLLBACK;
