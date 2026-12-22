-- DBL-0269: re-inspection (step 6) comes before the invoice (step 7); parts entry done and the final
-- labour amount are needed to leave re-inspection.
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

-- settings ------------------------------------------------------------------------------------------
SELECT pg_temp.ok((SELECT label = 'Re-inspection' AND applies_to = '{insurance}' AND waiting_on_insurer
                          AND required_items @> '[{"key":"reinspection_email"},{"key":"reinspection"},{"key":"parts_entry_done"},{"key":"final_labour_amount"}]'
                     FROM bodyshop_step_settings WHERE step = 6), 'step 6 is Re-inspection with the two new items');
SELECT pg_temp.ok((SELECT label = 'Make the invoice' AND applies_to @> '{insurance,cash,foc}' AND NOT waiting_on_insurer
                          AND required_items @> '[{"key":"invoice"},{"key":"invoice_copy"}]'
                          AND NOT required_items @> '[{"key":"parts_entry_done"}]'
                     FROM bodyshop_step_settings WHERE step = 7), 'step 7 is Make the invoice, for every payment type');
SELECT pg_temp.ok((SELECT required_items @> '[{"key":"reinspection_email","hint":"Car ready; estimate and photos attached"}]' FROM bodyshop_step_settings WHERE step = 6)
              AND (SELECT NOT required_items::text LIKE '%surveyor%' FROM bodyshop_step_settings WHERE step = 7), 'hints: no invoice in the email, no surveyor at the invoice');

-- people --------------------------------------------------------------------------------------------
INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000821', 'admin'),     -- manager
 ('00000000-0000-4000-a000-000000000822', 'staff'),     -- advisor (card edit)
 ('00000000-0000-4000-a000-000000000823', 'staff');     -- Accounts (EDP), view only
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000822', 'bodyshop_repair', true, true),
                                           ('00000000-0000-4000-a000-000000000823', 'bodyshop_repair', true, false);
INSERT INTO public.test_employee_roles VALUES ('00000000-0000-4000-a000-000000000822', 'SA'), ('00000000-0000-4000-a000-000000000823', 'EDP');

INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (821, 'JC-MBTPLT-JP1-2627-082101', 'RJ14RI0821', 'INS', 'JP1', 11, 'insurance', 'individual', now()),
       (822, 'JC-MBTPLT-JP1-2627-082201', 'RJ14RI0822', 'CASH', 'JP1', 11, 'cash', 'individual', now());
INSERT INTO bodyshop_settlements (repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount)
VALUES (821, 'JC-MBTPLT-JP1-2627-082101', 'INV-821', current_date, 30000);
SELECT pg_temp.ok((SELECT bool_and(step = 5) FROM bodyshop_repair_cards WHERE id IN (821, 822)), 'setup: both on step 5');

-- cash skips re-inspection; insurance stops there -------------------------------------------------
SELECT pg_temp.ok(bodyshop_step_neighbour(5, 'cash', 1) = 7 AND bodyshop_step_neighbour(5, 'insurance', 1) = 6, 'next after floor: cash 7, insurance 6');
UPDATE bodyshop_repair_cards SET current_stage = 15 WHERE id IN (821, 822);
SELECT pg_temp.ok((SELECT step = 7 FROM bodyshop_repair_cards WHERE id = 822), 'cash: floor → invoice (step 7)');
SELECT pg_temp.ok((SELECT step = 6 FROM bodyshop_repair_cards WHERE id = 821), 'insurance: old stage says invoice but held at re-inspection');
-- DMS invoice recorded (billed) jumps the old stage to 16: still held
UPDATE bodyshop_repair_cards SET current_stage = 16 WHERE id = 821;
SELECT pg_temp.ok((SELECT step = 6 FROM bodyshop_repair_cards WHERE id = 821), 'insurance: later old stage still held at step 6');

-- new items are filled in from the card, never ticked by hand ---------------------------------------
SELECT pg_temp.ok((SELECT NOT bodyshop_step_item_auto(c, 'parts_entry_done') AND NOT bodyshop_step_item_auto(c, 'final_labour_amount')
                     FROM bodyshop_repair_cards c WHERE id = 821), 'items not done yet (false, not hand-tickable)');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000822');
SELECT pg_temp.ok(bodyshop_step_tick_item(821, 6, 'parts_entry_done', true)->>'error' LIKE 'This item is filled in automatically%', 'parts entry cannot be hand-ticked');
SELECT pg_temp.ok(bodyshop_step_tick_item(821, 6, 'final_labour_amount', true)->>'error' LIKE 'This item is filled in automatically%', 'labour cannot be hand-ticked');
SELECT pg_temp.ok((SELECT m @> '[{"key":"parts_entry_done"},{"key":"final_labour_amount"}]' FROM bodyshop_step_missing(821, 6) m), 'both listed as missing');
SELECT pg_temp.ok(NOT (bodyshop_move_step(821, 'forward')->>'ok')::boolean, 'hand move forward refused while missing');

-- the save ------------------------------------------------------------------------------------------
SELECT pg_temp.ok(bodyshop_save_reinspection_extras(821, true, NULL)->>'error' LIKE 'Enter the final labour%', 'labour needed');
SELECT pg_temp.ok(bodyshop_save_reinspection_extras(821, true, -5)->>'error' LIKE 'Enter the final labour%', 'negative labour refused');
SELECT pg_temp.ok(bodyshop_save_reinspection_extras(821, NULL, 100)->>'error' LIKE 'Say whether%', 'parts entry answer needed');
SELECT pg_temp.good(bodyshop_save_reinspection_extras(821, false, 8450.555), 'saved with parts entry not done');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT step = 6 AND reinspection_final_labour_amount = 8450.56 FROM bodyshop_repair_cards WHERE id = 821), 'parts entry not done → still held; amount rounded');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000823');
SELECT pg_temp.ok(bodyshop_save_reinspection_extras(821, true, 8450)->>'error' LIKE '%permission%', 'Accounts cannot fill in re-inspection');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000822');
SELECT pg_temp.good(bodyshop_save_reinspection_extras(821, true, 8450), 'advisor saves both');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT step = 8 FROM bodyshop_repair_cards WHERE id = 821), 'both filled in → car follows the old stage on (step 8)');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_step_moves WHERE repair_card_id = 821 AND from_step = 6 AND to_step = 8 AND source = 'automation'),
  'move logged');

-- a new insurance card at the invoice stage without the two items starts at re-inspection
INSERT INTO bodyshop_repair_cards (id, job_card_no, branch, current_stage, payment_type, customer_group, received_at)
VALUES (823, 'JC-MBTPLT-JP1-2627-082301', 'JP1', 15, 'insurance', 'individual', now()),
       (824, 'JC-MBTPLT-JP1-2627-082401', 'JP1', 15, 'cash', 'individual', now());
SELECT pg_temp.ok((SELECT step = 6 FROM bodyshop_repair_cards WHERE id = 823) AND (SELECT step = 7 FROM bodyshop_repair_cards WHERE id = 824),
  'new card at old stage 15: insurance starts at 6, cash at 7');

-- a car sent back to 6 by hand with both items filled does not jump on when labour is corrected
SELECT set_config('bodyshop.step_manual', '1', true);
UPDATE bodyshop_repair_cards SET step = 6 WHERE id = 821;
SELECT set_config('bodyshop.step_manual', '0', true);
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000822');
SELECT pg_temp.good(bodyshop_save_reinspection_extras(821, true, 8600), 'labour corrected');
SELECT pg_temp.good(bodyshop_save_reinspection_extras(821, false, 8600), 'a wrong tick can be undone');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT step = 6 AND NOT reinspection_parts_entry_done FROM bodyshop_repair_cards WHERE id = 821), 'sent back by hand: stays on 6');
SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true);
UPDATE bodyshop_repair_cards SET overall_status = 'delivered' WHERE id = 822;
SELECT set_config('bodyshop.bypass_operational_write_guard', '0', true);
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000822');
SELECT pg_temp.ok(bodyshop_save_reinspection_extras(822, true, 10)->>'error' LIKE '%not active%', 'closed card refused');
SELECT pg_temp.act_reset();
SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true);
UPDATE bodyshop_repair_cards SET overall_status = 'active' WHERE id = 822;
SELECT set_config('bodyshop.bypass_operational_write_guard', '0', true);

-- money steps are now 7, 8, 9 ---------------------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000823');
SELECT pg_temp.ok(bodyshop_step_can_act(822, 7) AND NOT bodyshop_step_can_act(821, 6), 'Accounts may act on step 7, not step 6');
SELECT pg_temp.act_reset();

-- settings: step 7 applies to every payment type, step 6 may be insurance only ----------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000821');
SELECT pg_temp.ok(bodyshop_update_step_settings(7, NULL, ARRAY['insurance'])->>'error' LIKE 'Steps 1, 2, 5, 7 and 9%', 'step 7 cannot be limited');
SELECT pg_temp.good(bodyshop_update_step_settings(6, NULL, ARRAY['insurance']), 'step 6 stays insurance only');
SELECT pg_temp.good(bodyshop_update_step_config('{"customer_messages":{"reinspection":false}}'), 're-inspection customer message can be switched off');
SELECT pg_temp.act_reset();
\o
SELECT count(*) AS reinspection_before_invoice_checks_passed FROM _results WHERE passed;
ROLLBACK;
