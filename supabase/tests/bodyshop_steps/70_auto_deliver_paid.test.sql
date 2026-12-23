-- DBL-0257: fully paid cars at step 9 are closed as Delivered automatically.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back. Fails loudly on the first broken check.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;

CREATE TEMP TABLE _results (n serial, name text, passed boolean);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.status(p integer) RETURNS text LANGUAGE sql AS $$
  SELECT overall_status FROM public.bodyshop_repair_cards WHERE id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.card(p integer, p_stage integer, p_type text DEFAULT 'insurance') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
  VALUES (p, 'JC-MBTPLT-JP1-2627-0091' || lpad(p::text, 2, '0'), 'RJ14PD00' || p, 'PAID ' || p, 'JP1', p_stage, p_type, 'individual', '2026-12-01 10:00+05:30') $$;
CREATE OR REPLACE FUNCTION pg_temp.money(p integer, p_inv numeric, p_ins numeric, p_cust numeric, p_out numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_amount, invoice_date, do_amount,
                                           insurance_due_amount, customer_remaining_amount, outstanding_amount)
  VALUES (p, 'JC-MBTPLT-JP1-2627-0091' || lpad(p::text, 2, '0'), p_inv, '2026-12-05', p_inv, p_ins, p_cust, p_out) $$;

-- setup ---------------------------------------------------------------------------------------------
SELECT pg_temp.card(91, 17);
SELECT pg_temp.ok((SELECT step = 9 AND overall_status = 'active' FROM bodyshop_repair_cards WHERE id = 91), 'setup: card 91 active at step 9');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_auto_deliver_if_paid(integer, timestamptz)', 'EXECUTE')
              AND NOT has_function_privilege('anon', 'public.bodyshop_auto_deliver_if_paid(integer, timestamptz)', 'EXECUTE'),
  'the close function cannot be called from the apps');

-- DO still due → stays; DO received → delivered (at commit) --------------------------------------------
SELECT pg_temp.money(91, 20000, 18000, 0, 18000);
SET CONSTRAINTS trg_bodyshop_auto_deliver_paid_settlement IMMEDIATE;
SET CONSTRAINTS trg_bodyshop_auto_deliver_paid_settlement DEFERRED;
SELECT pg_temp.ok(pg_temp.status(91) = 'active', 'customer paid, DO still due: stays at step 9');
UPDATE bodyshop_settlements SET insurance_due_amount = 0, outstanding_amount = 0 WHERE repair_card_id = 91;
SELECT pg_temp.ok(pg_temp.status(91) = 'active', 'money change: close waits for commit (not in the middle of the recalc)');
SET CONSTRAINTS trg_bodyshop_auto_deliver_paid_settlement IMMEDIATE;
SELECT pg_temp.ok((SELECT overall_status = 'delivered' AND auto_delivered_paid_at IS NOT NULL AND delivered_at IS NOT NULL AND step = 9
                     FROM bodyshop_repair_cards WHERE id = 91), 'DO received and customer paid: closed as Delivered, step kept at 9');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_step_moves
                    WHERE repair_card_id = 91 AND source = 'automation' AND reason LIKE 'Delivered automatically: fully paid%'),
  'the close is logged as an automatic step move');
UPDATE bodyshop_settlements SET customer_remaining_amount = 10, outstanding_amount = 10 WHERE repair_card_id = 91;
SELECT pg_temp.ok(pg_temp.status(91) = 'delivered', 'money reversed later: card stays Delivered (accounts still see the due)');

-- overpaid → delivered (owner: overpaid cars leave step 9 too) ---------------------------------------
SELECT pg_temp.card(92, 17, 'cash');
SELECT pg_temp.money(92, 17700, 0, -21014, -21014);
SELECT pg_temp.ok(pg_temp.status(92) = 'delivered', 'customer overpaid: closed as Delivered');

-- not settled → stays ---------------------------------------------------------------------------------
SELECT pg_temp.card(93, 17);
SELECT pg_temp.money(93, 30000, NULL, NULL, 0);
SELECT pg_temp.ok(pg_temp.status(93) = 'active', 'DO not entered yet (amounts empty): stays at step 9');
SELECT pg_temp.card(94, 17);
SELECT pg_temp.money(94, 30000, 0.45, -0.45, 0);
SELECT pg_temp.ok(pg_temp.status(94) = 'active', 'DO residual of 0.45 still due: stays at step 9');
SELECT pg_temp.card(95, 17);
SELECT pg_temp.money(95, 0, 0, 0, 0);
SELECT pg_temp.ok(pg_temp.status(95) = 'active', 'not billed yet: stays at step 9');
SELECT pg_temp.card(96, 17);
SELECT pg_temp.money(96, 20000, 0, 500, 500);
SELECT pg_temp.ok(pg_temp.status(96) = 'active', 'customer still owes: stays at step 9');

-- paid before step 9 → stays until it reaches step 9 -----------------------------------------------------
SELECT pg_temp.card(97, 11);
SELECT pg_temp.money(97, 20000, 0, 0, 0);
SELECT pg_temp.ok((SELECT step < 9 AND overall_status = 'active' FROM bodyshop_repair_cards WHERE id = 97),
  'fully paid at an earlier step: not closed');
UPDATE bodyshop_repair_cards SET reinspection_parts_entry_done = true, reinspection_final_labour_amount = 0 WHERE id = 97;   -- DBL-0269: re-inspection items, else held at step 6
UPDATE bodyshop_repair_cards SET current_stage = 17 WHERE id = 97;
SELECT pg_temp.ok((SELECT step = 9 AND overall_status = 'delivered' AND auto_delivered_paid_at IS NOT NULL FROM bodyshop_repair_cards WHERE id = 97),
  'reaches step 9 already fully paid: closed as Delivered');
SELECT pg_temp.ok((SELECT max(id) FILTER (WHERE to_step = 9 AND from_step < 9) < max(id) FILTER (WHERE reason LIKE 'Delivered automatically%')
                     FROM bodyshop_step_moves WHERE repair_card_id = 97),
  'step log: the move into step 9 comes before the automatic delivery');

-- the one-off close of old cars uses the given date and keeps an existing one ----------------------------
ALTER TABLE bodyshop_settlements DISABLE TRIGGER trg_bodyshop_auto_deliver_paid_settlement;
SELECT pg_temp.card(98, 17);
SELECT pg_temp.money(98, 20000, 0, 0, 0);
ALTER TABLE bodyshop_settlements ENABLE TRIGGER trg_bodyshop_auto_deliver_paid_settlement;
SELECT pg_temp.ok(pg_temp.status(98) = 'active', 'setup: card 98 paid but not closed yet');
SELECT pg_temp.ok(bodyshop_auto_deliver_if_paid(98, '2026-12-03 18:00+05:30'), 'close with the last money date');
SELECT pg_temp.ok((SELECT delivered_at = '2026-12-03 18:00+05:30' FROM bodyshop_repair_cards WHERE id = 98), 'delivered_at = last money date');
SELECT pg_temp.ok(NOT bodyshop_auto_deliver_if_paid(98), 'already delivered: nothing happens a second time');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_step_moves WHERE repair_card_id = 98 AND source = 'automation' AND reason LIKE 'Delivered automatically%'), 'logged once');

-- the 15-minute sweep closes a car a trigger skipped -----------------------------------------------------
ALTER TABLE bodyshop_settlements DISABLE TRIGGER trg_bodyshop_auto_deliver_paid_settlement;
SELECT pg_temp.card(99, 17, 'cash');
SELECT pg_temp.money(99, 5000, 0, 0, 0);
ALTER TABLE bodyshop_settlements ENABLE TRIGGER trg_bodyshop_auto_deliver_paid_settlement;
SELECT pg_temp.ok(pg_temp.status(99) = 'active', 'setup: card 99 paid but skipped');
SELECT pg_temp.ok(bodyshop_auto_deliver_paid_sweep() = 1 AND pg_temp.status(99) = 'delivered', 'sweep closes the skipped car');
SELECT pg_temp.ok(bodyshop_auto_deliver_paid_sweep() = 0, 'sweep finds nothing the second time');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_auto_deliver_paid_sweep()', 'EXECUTE'), 'sweep cannot be called from the apps');

\o
SELECT count(*) AS auto_deliver_checks_passed FROM _results WHERE passed;
ROLLBACK;
