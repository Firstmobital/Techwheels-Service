-- DBL-0372: the split of the final labour amount and the life of one AI invoice. Run with run_local.sh. Rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); PERFORM set_config('role', 'authenticated', true); END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_reset() RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('role', 'postgres', true); PERFORM set_config('request.jwt.claims', '', true); END $$;
CREATE OR REPLACE FUNCTION pg_temp.st(p integer) RETURNS text LANGUAGE sql AS $$ SELECT status FROM public.bodyshop_ai_invoices WHERE repair_card_id = p $$;
CREATE OR REPLACE FUNCTION pg_temp.tsk(p integer) RETURNS uuid LANGUAGE sql AS $$ SELECT task_id FROM public.bodyshop_ai_invoices WHERE repair_card_id = p $$;

INSERT INTO public.users (id, role) VALUES ('00000000-0000-4000-a000-000000000931', 'staff'), ('00000000-0000-4000-a000-000000000932', 'staff');
INSERT INTO public.test_permissions VALUES ('00000000-0000-4000-a000-000000000931', 'bodyshop_repair', true, true), ('00000000-0000-4000-a000-000000000932', 'bodyshop_repair', true, false);
INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, insurance_company, received_at)
VALUES (931, 'JC-MBTPLT-JP2-2627-093101', 'RJ14 AI 0931', 'TEST ONE', 'JP1', 11, 'insurance', 'individual', 'HDFC ERGO', now()),
       (932, 'JC-MBTPLT-JP2-2627-093201', 'RJ14AI0932', 'TEST CASH', 'JP1', 11, 'cash', 'individual', NULL, now()),
       (933, 'JC-MBTPLT-JP1-2627-093301', 'RJ14AI0933', 'TEST PV', 'JP1', 11, 'insurance', 'individual', 'HDFC ERGO', now());
UPDATE bodyshop_repair_cards SET current_stage = 15 WHERE id IN (931, 932, 933);

-- labour: two amounts, one total; no rights = no change --------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000932');
SELECT pg_temp.ok(NOT (bodyshop_save_final_labour(931, 0, 20000, true)->>'ok')::boolean, 'view only may not save labour');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000931');
SELECT pg_temp.ok(NOT (bodyshop_save_final_labour(931, NULL, 20000, true)->>'ok')::boolean, 'both amounts are needed');
SELECT pg_temp.ok((bodyshop_save_final_labour(931, 1500, 20000.555, false)->>'ok')::boolean, 'labour saved');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT final_labour_customer_amount = 1500 AND final_labour_insurance_amount = 20000.56 AND reinspection_final_labour_amount = 21500.56 AND step = 6 FROM bodyshop_repair_cards WHERE id = 931), 'total is the sum; parts entry still keeps it on 6');
-- an older phone app: same total keeps the split, a new total goes to the payer
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000931');
SELECT bodyshop_save_reinspection_extras(931, false, 21500.56);
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT final_labour_customer_amount = 1500 FROM bodyshop_repair_cards WHERE id = 931), 'old app, same total: split kept');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000931');
SELECT bodyshop_save_reinspection_extras(931, false, 20000);
SELECT pg_temp.act_reset();
SELECT pg_temp.ok((SELECT final_labour_customer_amount = 0 AND final_labour_insurance_amount = 20000 AND reinspection_final_labour_amount = 20000 FROM bodyshop_repair_cards WHERE id = 931), 'old app, new total: insurance');

-- off: nothing starts ------------------------------------------------------------------------------------------------
UPDATE bodyshop_repair_cards SET reinspection_status = 'completed', reinspection_at = now(), reinspection_by = 'A SURVEYOR', reinspection_parts_entry_done = true WHERE id = 931;
UPDATE bodyshop_repair_cards SET current_stage = 15 WHERE id = 931;
UPDATE bodyshop_repair_cards SET step = 7 WHERE id = 931 AND step <> 7;
SELECT pg_temp.ok((SELECT step = 7 FROM bodyshop_repair_cards WHERE id = 931) AND NOT EXISTS (SELECT 1 FROM bodyshop_ai_invoices), 'switched off: step 7 starts nothing');
SELECT pg_temp.ok(bodyshop_ai_invoice_queue(931) = 'off', 'off');
UPDATE bodyshop_ai_invoice_settings SET enabled = true, mode_ev = 'live';
SELECT pg_temp.ok(bodyshop_ai_invoice_queue(931) = 'employee_off', 'a paused employee starts nothing');
UPDATE ai_control_agent_registry SET status = 'idle' WHERE id::text LIKE 'e7a0c0de-0372%';

-- one car, one task --------------------------------------------------------------------------------------------------
UPDATE bodyshop_repair_cards SET final_labour_insurance_amount = 21000, reinspection_final_labour_amount = 21000 WHERE id = 931;
SELECT pg_temp.ok(pg_temp.st(931) = 'queued' AND (SELECT count(*) = 1 FROM ai_os_tasks WHERE input->>'invoice_card_id' = '931'), 'the change of labour at step 7 starts one task');
SELECT pg_temp.ok(bodyshop_ai_invoice_queue(931) = 'already_queued', 'not twice');
SELECT pg_temp.ok((SELECT r->>'ok' = 'true' AND r->>'mode' = 'live' AND r->>'reg' = 'RJ14AI0931' AND (r->>'labour_insurance')::numeric = 21000 AND r->>'labour_code' = '980016' AND r->'logins' = '{"parts":"tata-ev-dms-parts"}'
  AND jsonb_array_length(r->'rules') = 6 AND jsonb_array_length(r->'insurers') = 14 AND r->'insurers' @> '[{"pan":"AABCL5045N"}]' FROM bodyshop_ai_invoice_read(pg_temp.tsk(931)) r), 'the script gets its car, rules and insurers');
SELECT bodyshop_ai_invoice_note(pg_temp.tsk(931), 'open', 'one'); SELECT bodyshop_ai_invoice_note(pg_temp.tsk(931), 'labour', 'two');
SELECT pg_temp.ok((SELECT steps->0->>'detail' = 'one' AND steps->1->>'step' = 'labour' FROM bodyshop_ai_invoices WHERE repair_card_id = 931), 'steps in order');
SELECT pg_temp.ok(NOT (bodyshop_ai_invoice_read(gen_random_uuid())->>'ok')::boolean, 'another task sees nothing');

-- a question, a wrong answer, an answer ------------------------------------------------------------------------------
SELECT bodyshop_ai_invoice_result(pg_temp.tsk(931), 'staff', 'Why was the campaign not done?', '{"key":"campaign_reason","question":"Why?","choices":["Manpower not available"]}');
UPDATE ai_os_tasks SET status = 'completed' WHERE id = pg_temp.tsk(931);
SELECT pg_temp.ok(pg_temp.st(931) = 'needs_staff' AND bodyshop_ai_invoice_queue(931) = 'already_needs_staff', 'waits for staff, not for itself');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000932');
SELECT pg_temp.ok(NOT (bodyshop_ai_invoice_act(931, 'answer', 'Manpower not available')->>'ok')::boolean, 'view only may not answer');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000931');
SELECT pg_temp.ok(NOT (bodyshop_ai_invoice_act(931, 'answer', 'Because')->>'ok')::boolean, 'only the offered answers');
SELECT pg_temp.ok((bodyshop_ai_invoice_act(931, 'answer', 'Manpower not available')->>'ok')::boolean, 'answer starts it again');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.st(931) = 'queued' AND bodyshop_ai_invoice_read(pg_temp.tsk(931))->'answers'->>'campaign_reason' = 'Manpower not available', 'the script gets the answer');

-- rules the AI writes ------------------------------------------------------------------------------------------------
SELECT pg_temp.ok(NOT (bodyshop_ai_invoice_add_rule(pg_temp.tsk(931), 'close', 'some new message', '[{"op":"campaign"}]', 'x')->>'ok')::boolean, 'an AI rule may not use the manager login');
SELECT pg_temp.ok(NOT (bodyshop_ai_invoice_add_rule(pg_temp.tsk(931), 'close', 'dealer comment should not be blank', '[{"op":"save"}]', 'x')->>'ok')::boolean, 'a fixed rule stays');
SELECT pg_temp.ok((bodyshop_ai_invoice_add_rule(pg_temp.tsk(931), 'close', 'please fill the key number', '[{"op":"save"}]', 'x')->>'ok')::boolean, 'rule saved');
SELECT pg_temp.ok(jsonb_array_length(bodyshop_ai_invoice_read(pg_temp.tsk(931))->'rules') = 7, 'and used from now on');
SELECT bodyshop_ai_invoice_rule_result(pg_temp.tsk(931), id, false) FROM bodyshop_ai_invoice_rules WHERE source = 'ai';
SELECT pg_temp.ok((SELECT NOT is_active FROM bodyshop_ai_invoice_rules WHERE source = 'ai'), 'a rule that did not help is off');
SELECT bodyshop_ai_invoice_rule_result(pg_temp.tsk(931), id, false) FROM bodyshop_ai_invoice_rules WHERE source = 'built_in';
SELECT pg_temp.ok((SELECT bool_and(is_active) FROM bodyshop_ai_invoice_rules WHERE source = 'built_in'), 'fixed rules stay on');

-- not ready: looks again by itself; login busy the same --------------------------------------------------------------
SELECT set_config('t.old', pg_temp.tsk(931)::text, true);
SELECT bodyshop_ai_invoice_result(pg_temp.tsk(931), 'wait', 'QC is not done.');
UPDATE ai_os_tasks SET status = 'completed' WHERE id = current_setting('t.old')::uuid;
SELECT pg_temp.ok(pg_temp.st(931) = 'waiting' AND pg_temp.tsk(931)::text <> current_setting('t.old') AND (SELECT not_before > now() FROM ai_os_tasks WHERE id = pg_temp.tsk(931))
  AND (SELECT message = 'QC is not done.' AND wait_checks = 1 FROM bodyshop_ai_invoices WHERE repair_card_id = 931), 'one planned check');
UPDATE ai_os_tasks SET status = 'failed', error = 'Two sessions on one login are not allowed' WHERE id = pg_temp.tsk(931);
SELECT pg_temp.ok(pg_temp.st(931) = 'waiting' AND (SELECT wait_checks = 2 FROM bodyshop_ai_invoices WHERE repair_card_id = 931), 'busy login: again later');
UPDATE ai_os_tasks SET status = 'failed', error = 'server gone' WHERE id = pg_temp.tsk(931);
SELECT pg_temp.ok(pg_temp.st(931) = 'needs_staff', 'any other end: staff');

-- done: saved on the car, step 8 -------------------------------------------------------------------------------------
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000931'); SELECT bodyshop_ai_invoice_act(931, 'start'); SELECT pg_temp.act_reset();
SELECT pg_temp.ok(NOT (bodyshop_ai_invoice_done(pg_temp.tsk(931), 'EMBTAI2627099931', current_date, 72282, 'irn', 'x/service-advisor-bodyshop-docs/932/doc_invoice/a.pdf', 'a.pdf', 9, 'ACC', 1, 1)->>'ok')::boolean, 'never the folder of another car');
SELECT pg_temp.ok((bodyshop_ai_invoice_done(pg_temp.tsk(931), 'EMBTAI2627099931', current_date, 72282, 'irn', 'x/service-advisor-bodyshop-docs/931/doc_invoice/a.pdf', 'a.pdf', 9, 'ACC', 24780, 47502)->>'ok')::boolean, 'done');
SELECT pg_temp.ok((SELECT s.invoice_number = 'EMBTAI2627099931' AND s.invoice_amount = 72282 AND c.billed_amount = 72282 AND d.uploaded_by = 'AI: EV Invoice'
  FROM bodyshop_repair_cards c JOIN bodyshop_settlements s ON s.repair_card_id = c.id JOIN bodyshop_repair_card_documents d ON d.repair_card_id = c.id AND d.doc_key = 'doc_invoice' WHERE c.id = 931), 'invoice and copy are on the car');
UPDATE ai_os_tasks SET status = 'completed' WHERE id = pg_temp.tsk(931);
SELECT pg_temp.ok(pg_temp.st(931) = 'done' AND bodyshop_ai_invoice_queue(931, true) IN ('has_invoice', 'not_at_step_7'), 'finished once');

-- cash waits for its labour; PV is off --------------------------------------------------------------------------------
SELECT pg_temp.ok(bodyshop_ai_invoice_queue(932) = 'no_labour' AND pg_temp.st(932) = 'waiting', 'cash: labour is asked');
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000931');
SELECT pg_temp.ok((bodyshop_save_final_labour(932, 9000, 0)->>'ok')::boolean, 'cash labour at step 7');
SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.st(932) = 'queued', 'and that starts it');
UPDATE bodyshop_repair_cards SET step = 7 WHERE id = 933;
SELECT pg_temp.ok(bodyshop_ai_invoice_queue(933) IN ('employee_off', 'not_at_step_7'), 'PV is off');
-- staff takes it
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000931'); SELECT bodyshop_ai_invoice_act(932, 'manual'); SELECT pg_temp.act_reset();
SELECT pg_temp.ok(pg_temp.st(932) = 'manual' AND (SELECT status = 'cancelled' FROM ai_os_tasks WHERE id = pg_temp.tsk(932)), 'staff makes it');
-- nobody signed in reaches the script's functions
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_ai_invoice_done(uuid,text,date,numeric,text,text,text,bigint,text,numeric,numeric)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.bodyshop_ai_invoice_read(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.bodyshop_ai_invoice_act(integer,text,text)', 'EXECUTE')
  AND NOT has_table_privilege('authenticated', 'public.bodyshop_ai_invoice_rules', 'INSERT'), 'rights');
ROLLBACK;
