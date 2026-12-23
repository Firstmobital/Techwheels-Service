-- DBL-0263: the customer gets a message (app push + WhatsApp) at every step.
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
CREATE OR REPLACE FUNCTION pg_temp.card(p integer, p_stage integer, p_type text DEFAULT 'insurance') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_phone, branch, current_stage, payment_type, customer_group, received_at)
  VALUES (p, 'JC-MBTPLT-JP1-2627-0071' || lpad(p::text, 2, '0'), 'RJ14CM00' || p, 'MSG ' || p, '98290' || lpad(p::text, 5, '0'), 'JP1', p_stage, p_type, 'individual', '2026-12-01 10:00+05:30') $$;
CREATE OR REPLACE FUNCTION pg_temp.stage(p integer, p_stage integer) RETURNS void LANGUAGE sql AS $$
  UPDATE public.bodyshop_repair_cards SET current_stage = p_stage WHERE id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.msgs(p integer) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(replace(alert_type, 'customer_', '') || ':' || status, ',' ORDER BY id)
    FROM public.bodyshop_alert_log WHERE repair_card_id = p AND recipients = 'customer' $$;
CREATE OR REPLACE FUNCTION pg_temp.has(p integer, p_kind text) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.bodyshop_alert_log WHERE repair_card_id = p AND alert_type = 'customer_' || p_kind) $$;

-- insurance car, one step at a time ----------------------------------------------------------------------
SELECT pg_temp.card(71, 1);
SELECT pg_temp.ok(pg_temp.has(71, 'received'), 'new card: received');
SELECT pg_temp.stage(71, 6);
SELECT pg_temp.ok(pg_temp.has(71, 'estimate_started'), 'step 2: estimate being made');
SELECT pg_temp.ok((SELECT claimed_at IS NOT NULL FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_estimate_started'),
  'progress message waits 10 minutes');
SELECT pg_temp.ok((SELECT claimed_at IS NULL FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_received'),
  'received goes straight away');
SELECT pg_temp.stage(71, 8);
SELECT pg_temp.ok(pg_temp.has(71, 'insurer_informed'), 'step 3: insurance informed');
SELECT pg_temp.ok((SELECT status = 'skipped' AND error LIKE '%superseded%' FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_estimate_started'),
  'a newer message drops the waiting step 2 message');
SELECT pg_temp.stage(71, 9);
SELECT pg_temp.ok(pg_temp.has(71, 'survey'), 'step 4: survey');
SELECT pg_temp.stage(71, 10);
SELECT pg_temp.ok(pg_temp.has(71, 'approved'), 'passes step 4: insurance approved');
SELECT pg_temp.ok((SELECT status = 'skipped' FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_survey'),
  'the approval drops the waiting survey message');
SELECT pg_temp.stage(71, 14);
SELECT pg_temp.ok(pg_temp.has(71, 'reinspection') AND NOT pg_temp.has(71, 'invoice_started'), 'step 6 (DBL-0269): repair done, re-inspection');
SELECT pg_temp.stage(71, 15);
SELECT pg_temp.ok((SELECT step = 6 FROM bodyshop_repair_cards WHERE id = 71), 'step 6 held: parts entry and final labour not filled in');
UPDATE bodyshop_repair_cards SET reinspection_parts_entry_done = true, reinspection_final_labour_amount = 12500 WHERE id = 71;
SELECT pg_temp.ok((SELECT step = 7 FROM bodyshop_repair_cards WHERE id = 71) AND pg_temp.has(71, 'invoice_started'),
  'step 7: items filled in → invoice being made');
SELECT pg_temp.ok((SELECT status = 'skipped' AND error LIKE '%superseded%' FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_reinspection'),
  'the invoice message drops the waiting re-inspection message');
INSERT INTO bodyshop_settlements (repair_card_id, job_card_no, invoice_amount, invoice_date, do_amount, do_status,
                                  insurance_due_amount, customer_remaining_amount, outstanding_amount)
VALUES (71, 'JC-MBTPLT-JP1-2627-007171', 45600, '2026-12-10', NULL, 'pending', NULL, NULL, 0);
SELECT pg_temp.stage(71, 16);
SELECT pg_temp.ok((SELECT (payload->>'invoice_amount')::numeric = 45600 FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_invoice_done'),
  'step 8: invoice done, waiting for DO, with the invoice amount');
UPDATE bodyshop_settlements SET do_amount = 39858, do_status = 'received', insurance_due_amount = 39858,
       customer_remaining_amount = 5742, outstanding_amount = 45600 WHERE repair_card_id = 71;
SELECT pg_temp.stage(71, 17);
SELECT pg_temp.ok((SELECT (payload->>'customer_due')::numeric = 5742 FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_do_received'),
  'step 9 insurance: DO received, collect your car, with the customer share');
SELECT pg_temp.ok(NOT pg_temp.has(71, 'ready'), 'insurance car gets DO received, not the cash ready message');

-- back and forward again: nothing repeated -------------------------------------------------------------------
SELECT set_config('test.msgs71', pg_temp.msgs(71), true); SELECT pg_temp.ok(pg_temp.msgs(71) IS NOT NULL, 'messages so far: ' || pg_temp.msgs(71));
SELECT pg_temp.stage(71, 10);
SELECT pg_temp.stage(71, 17);
SELECT pg_temp.ok(pg_temp.msgs(71) = current_setting('test.msgs71'), 'moved back and forward: nothing sent again');

-- delivered by staff → thank you; automatic close → no thank you ----------------------------------------------
SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true);
UPDATE bodyshop_repair_cards SET overall_status = 'delivered', delivered_at = now() WHERE id = 71;
SELECT set_config('bodyshop.bypass_operational_write_guard', '0', true);
SELECT pg_temp.ok(pg_temp.has(71, 'delivered'), 'delivered by staff: thank-you message');
SELECT pg_temp.card(72, 16);
INSERT INTO bodyshop_settlements (repair_card_id, job_card_no, invoice_amount, invoice_date, do_amount, do_status,
                                  insurance_due_amount, customer_remaining_amount, outstanding_amount)
VALUES (72, 'JC-MBTPLT-JP1-2627-007172', 20000, '2026-12-10', 18000, 'received', 18000, 0, 18000);
SELECT pg_temp.stage(72, 17);
SELECT pg_temp.ok((SELECT overall_status = 'delivered' AND auto_delivered_paid_at IS NOT NULL FROM bodyshop_repair_cards WHERE id = 72),
  'setup: card 72 closed automatically');
SELECT pg_temp.ok(pg_temp.has(72, 'do_received') AND NOT pg_temp.has(72, 'delivered'),
  'automatic close: DO received message, no thank-you');
SELECT pg_temp.ok((SELECT (payload->>'customer_due')::numeric = 0 FROM bodyshop_alert_log WHERE repair_card_id = 72 AND alert_type = 'customer_do_received'),
  'nothing due from the customer: share 0');

-- cash car: no insurance messages, ready at step 9 --------------------------------------------------------------
SELECT pg_temp.card(73, 1, 'cash');
SELECT pg_temp.stage(73, 10);
SELECT pg_temp.stage(73, 14);
SELECT pg_temp.ok((SELECT step = 7 FROM bodyshop_repair_cards WHERE id = 73) AND pg_temp.has(73, 'invoice_started'),
  'cash: old stage 14 → step 7 invoice (no re-inspection, no hold)');
SELECT pg_temp.stage(73, 17);
SELECT pg_temp.ok(pg_temp.has(73, 'ready') AND NOT pg_temp.has(73, 'do_received') AND NOT pg_temp.has(73, 'approved')
              AND NOT pg_temp.has(73, 'invoice_done') AND NOT pg_temp.has(73, 'insurer_informed') AND NOT pg_temp.has(73, 'reinspection'),
  'cash: ready at step 9, no insurance messages');

-- a move back and forward inside the 10 minutes does not lose the waiting message -------------------------------
SELECT pg_temp.card(75, 9);
SELECT pg_temp.stage(75, 10);
SELECT pg_temp.stage(75, 14);
SELECT pg_temp.ok((SELECT status = 'pending' FROM bodyshop_alert_log WHERE repair_card_id = 75 AND alert_type = 'customer_reinspection'), 'setup: step 6 message waiting');
SELECT pg_temp.stage(75, 9);
SELECT pg_temp.stage(75, 10);
SELECT pg_temp.ok((SELECT status = 'pending' FROM bodyshop_alert_log WHERE repair_card_id = 75 AND alert_type = 'customer_reinspection'),
  'back to 4 and on to 5 again (approved already sent): the waiting step 6 message is kept');
SELECT pg_temp.card(76, 6);
SELECT pg_temp.stage(76, 9);
SELECT pg_temp.stage(76, 10);
SELECT pg_temp.ok((SELECT status = 'skipped' FROM bodyshop_alert_log WHERE repair_card_id = 76 AND alert_type = 'customer_survey'), 'setup: survey message replaced by approved');
SELECT pg_temp.stage(76, 8);
SELECT pg_temp.stage(76, 9);
SELECT pg_temp.ok((SELECT count(*) = 2 FROM bodyshop_alert_log WHERE repair_card_id = 76 AND alert_type = 'customer_survey'),
  'a replaced message can be queued again when the car comes back to that step');

-- DO received with the customer's share not known yet: no amount, never "nothing due" -----------------------------------
SELECT pg_temp.card(77, 16);
SELECT pg_temp.stage(77, 17);
SELECT pg_temp.ok((SELECT payload ? 'customer_due' AND payload->'customer_due' = 'null'::jsonb FROM bodyshop_alert_log WHERE repair_card_id = 77 AND alert_type = 'customer_do_received'),
  'no settlement yet: customer share left unknown');

-- a jump only sends the step reached; a switched-off message is not queued ----------------------------------------
SELECT pg_temp.card(74, 1);
SELECT pg_temp.stage(74, 9);
SELECT pg_temp.ok(pg_temp.has(74, 'survey') AND NOT pg_temp.has(74, 'estimate_started') AND NOT pg_temp.has(74, 'insurer_informed'),
  'jump 1 → 4: only the survey message');
UPDATE bodyshop_step_config SET customer_messages = customer_messages || '{"invoice_started": false}'::jsonb WHERE id = 1;
SELECT pg_temp.stage(74, 14);
SELECT pg_temp.ok(NOT pg_temp.has(74, 'invoice_started'), 'switched off in Settings: not queued');

-- app push for a queued message ------------------------------------------------------------------------------------
INSERT INTO device_push_tokens (audience, phone_10, device_token) VALUES ('customer', '9829000071', 'tok-71');
SELECT pg_temp.ok(bodyshop_alert_customer_push((SELECT id FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_do_received'),
                                               'DO received', 'Collect your car', '{"route":"tracker"}') = 1,
  'push goes to the customer''s phone');
SELECT pg_temp.ok((SELECT data->>'audience' = 'customer' AND data->>'route' = 'tracker' AND data->>'reg_number' = 'RJ14CM0071'
                     FROM customer_push_outbox WHERE event_key LIKE 'bodyshop_customer:%'),
  'push opens the customer tracker for that car');
SELECT pg_temp.ok(bodyshop_alert_customer_push((SELECT id FROM bodyshop_alert_log WHERE repair_card_id = 71 AND alert_type = 'customer_do_received'),
                                               'DO received', 'Collect your car', '{}') = 0,
  'same message never pushed twice');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_alert_customer_push(bigint, text, text, jsonb)', 'EXECUTE'),
  'the apps cannot send customer pushes');
SELECT pg_temp.ok((bodyshop_update_step_config('{"customer_messages": {"do_received": false}}'::jsonb)->>'error') IS DISTINCT FROM 'Unknown setting: customer_messages.do_received',
  'Settings accepts the new switches');

\o
SELECT name FROM _results WHERE name LIKE 'messages so far%';
SELECT count(*) AS customer_message_checks_passed FROM _results WHERE passed;
ROLLBACK;
