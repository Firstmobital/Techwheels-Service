-- DBL-0268: admin sends a car back to any earlier step; survey approval is asked only of insurance cars.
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

INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000091', 'admin'), ('00000000-0000-4000-a000-000000000092', 'staff');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000092', 'bodyshop_floor', true, true);
CREATE TRIGGER t_block_floor BEFORE UPDATE OF bodyshop_floor ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.bodyshop_block_floor_until_customer_approved();
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (91, 'JC-MBTPLT-JP1-2627-009101', 'RJ14FL0091', 'CASH', 'JP1', 11, 'cash', 'individual', '2026-12-10 10:00+05:30'),
       (92, 'JC-MBTPLT-JP1-2627-009201', 'RJ14FL0092', 'INS', 'JP1', 11, 'insurance', 'individual', '2026-12-10 10:00+05:30');
UPDATE bodyshop_repair_cards SET survey_status = 'approved' WHERE id IN (91, 92);
SELECT pg_temp.ok((SELECT bool_and(step = 5) FROM bodyshop_repair_cards WHERE id IN (91, 92)), 'setup: step 5');

SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_floor_set_floor(91, 'Floor 3'), 'cash car: floor saved');
SELECT pg_temp.ok(bodyshop_floor_set_floor(92, 'Floor 3')->>'error' LIKE 'Customer must approve%', 'insurance car: still needs the approval');
SELECT pg_temp.ok(bodyshop_admin_send_back(91, 1, '')->>'error' LIKE 'Write a reason%', 'reason required');
SELECT pg_temp.ok(bodyshop_admin_send_back(91, 4, 'wrong')->>'error' LIKE '%does not use%', 'cash car has no step 4');
SELECT pg_temp.ok(bodyshop_admin_send_back(91, 5, 'wrong')->>'error' LIKE 'Choose a step%', 'same step refused');
SELECT pg_temp.ok(bodyshop_admin_send_back(91, 6, 'wrong')->>'error' LIKE 'Choose a step%', 'forward refused');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000092');
SELECT pg_temp.ok(bodyshop_admin_send_back(91, 1, 'not mine')->>'error' LIKE 'Only an admin%', 'staff refused');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.good(bodyshop_admin_send_back(91, 1, 'Wrong car details'), 'cash 5 to 1');
SELECT pg_temp.good(bodyshop_admin_send_back(92, 3, 'Claim no. wrong'), 'insurance 5 to 3');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT step = 1 FROM bodyshop_repair_cards WHERE id = 91) AND (SELECT step = 3 FROM bodyshop_repair_cards WHERE id = 92), 'steps saved');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_step_moves WHERE repair_card_id = 91 AND from_step = 5 AND to_step = 1
                    AND direction = 'back' AND reason = 'Wrong car details'), 'logged with the reason');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_alert_log WHERE repair_card_id = 91 AND alert_type = 'moved_back'), 'team alert');
UPDATE bodyshop_repair_cards SET overall_status = 'cancelled' WHERE id = 92;
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000091');
SELECT pg_temp.ok(bodyshop_admin_send_back(92, 1, 'closed car')->>'error' LIKE '%not active%', 'closed car refused');
SELECT pg_temp.act_reset();
\o
SELECT count(*) AS admin_send_back_checks_passed FROM _results WHERE passed;
ROLLBACK;
