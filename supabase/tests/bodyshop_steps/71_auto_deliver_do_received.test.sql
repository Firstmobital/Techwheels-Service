-- DBL-0259: step 9 cars whose customer has paid and whose DO is confirmed close as Delivered,
-- even while the insurer's DO money is still due.
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
SET CONSTRAINTS ALL IMMEDIATE;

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
  VALUES (p, 'JC-MBTPLT-JP1-2627-0081' || lpad(p::text, 2, '0'), 'RJ14DR00' || p, 'DO ' || p, 'JP1', p_stage, p_type, 'individual', '2026-12-01 10:00+05:30') $$;
-- p_do NULL = DO not entered (status pending); otherwise DO received
CREATE OR REPLACE FUNCTION pg_temp.money(p integer, p_inv numeric, p_do numeric, p_ins numeric, p_cust numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_amount, invoice_date, do_amount, do_status,
                                           insurance_due_amount, customer_remaining_amount, outstanding_amount)
  VALUES (p, 'JC-MBTPLT-JP1-2627-0081' || lpad(p::text, 2, '0'), p_inv, '2026-12-05', p_do,
          CASE WHEN p_do IS NULL THEN 'pending' ELSE 'received' END,
          p_ins, p_cust, coalesce(p_ins, 0) + coalesce(p_cust, 0)) $$;

SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_auto_deliver_if_paid(integer, timestamptz)', 'EXECUTE'),
  'the close function still cannot be called from the apps');

-- customer paid + DO confirmed, insurer money still due → delivered ------------------------------------
SELECT pg_temp.card(81, 17);
SELECT pg_temp.money(81, 20000, 18000, 18000, 0);
SELECT pg_temp.ok((SELECT overall_status = 'delivered' AND step = 9 AND auto_delivered_reason = 'do_received_customer_paid'
                          AND auto_delivered_paid_at IS NOT NULL AND delivered_at IS NOT NULL
                     FROM bodyshop_repair_cards WHERE id = 81),
  'customer paid, DO confirmed, insurer payment pending: closed as Delivered');
SELECT pg_temp.ok((SELECT insurance_due_amount = 18000 FROM bodyshop_settlements WHERE repair_card_id = 81),
  'the insurer due is kept for Accounts');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM bodyshop_step_moves WHERE repair_card_id = 81 AND source = 'automation'
                      AND reason LIKE 'Delivered automatically: customer paid, DO confirmed%'),
  'logged with its own reason');

-- not ready → stays ----------------------------------------------------------------------------------------
SELECT pg_temp.card(82, 17);
SELECT pg_temp.money(82, 20000, NULL, NULL, 0);
SELECT pg_temp.ok(pg_temp.status(82) = 'active', 'DO not confirmed yet: stays at step 9');
SELECT pg_temp.card(83, 17);
SELECT pg_temp.money(83, 20000, 18000, 18000, 500);
SELECT pg_temp.ok(pg_temp.status(83) = 'active', 'DO confirmed but customer still owes: stays at step 9');
SELECT pg_temp.card(84, 17);
SELECT pg_temp.money(84, 0, 18000, 18000, 0);
SELECT pg_temp.ok(pg_temp.status(84) = 'active', 'not billed: stays at step 9');

-- DO confirmed later → closes when it is entered ---------------------------------------------------------
UPDATE bodyshop_settlements SET do_amount = 18000, do_status = 'received', insurance_due_amount = 18000, outstanding_amount = 18000
 WHERE repair_card_id = 82;
SELECT pg_temp.ok((SELECT overall_status = 'delivered' AND auto_delivered_reason = 'do_received_customer_paid' FROM bodyshop_repair_cards WHERE id = 82),
  'DO confirmed later: closed when it is entered');

-- customer pays last → closes --------------------------------------------------------------------------
UPDATE bodyshop_settlements SET customer_remaining_amount = 0, outstanding_amount = 18000 WHERE repair_card_id = 83;
SELECT pg_temp.ok(pg_temp.status(83) = 'delivered', 'customer pays after the DO: closed');

-- fully paid still marked fully_paid ----------------------------------------------------------------------
SELECT pg_temp.card(85, 17);
SELECT pg_temp.money(85, 20000, 18000, 0, 0);
SELECT pg_temp.ok((SELECT auto_delivered_reason = 'fully_paid' FROM bodyshop_repair_cards WHERE id = 85)
              AND (SELECT count(*) = 1 FROM bodyshop_step_moves WHERE repair_card_id = 85 AND reason LIKE 'Delivered automatically: fully paid%'),
  'fully paid: reason fully_paid');

-- ready at an earlier step → closes on reaching step 9 ----------------------------------------------------
SELECT pg_temp.card(86, 11);
SELECT pg_temp.money(86, 20000, 18000, 18000, 0);
SELECT pg_temp.ok(pg_temp.status(86) = 'active', 'ready at an earlier step: not closed');
UPDATE bodyshop_repair_cards SET reinspection_parts_entry_done = true, reinspection_final_labour_amount = 0 WHERE id = 86;   -- DBL-0269: re-inspection items, else held at step 6
UPDATE bodyshop_repair_cards SET current_stage = 17 WHERE id = 86;
SELECT pg_temp.ok((SELECT step = 9 AND overall_status = 'delivered' AND auto_delivered_reason = 'do_received_customer_paid' FROM bodyshop_repair_cards WHERE id = 86),
  'reaches step 9 with customer paid and DO confirmed: closed');

-- sweep catches a skipped one -----------------------------------------------------------------------------
ALTER TABLE bodyshop_settlements DISABLE TRIGGER trg_bodyshop_auto_deliver_do_received;
SELECT pg_temp.card(87, 17);
SELECT pg_temp.money(87, 20000, 15000, 15000, 0);
ALTER TABLE bodyshop_settlements ENABLE TRIGGER trg_bodyshop_auto_deliver_do_received;
SELECT pg_temp.ok(pg_temp.status(87) = 'active', 'setup: card 87 ready but skipped');
SELECT pg_temp.ok(bodyshop_auto_deliver_paid_sweep() = 1 AND pg_temp.status(87) = 'delivered', 'sweep closes it');

\o
SELECT count(*) AS do_received_checks_passed FROM _results WHERE passed;
ROLLBACK;
