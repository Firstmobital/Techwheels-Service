-- DBL-0329: the EV estimate employee is installed paused, and its parts look-up answers only from real bills.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE TEMP TABLE _r (n serial, name text);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF; INSERT INTO _r (name) VALUES (p_name); END $$;
CREATE OR REPLACE FUNCTION pg_temp.bill(jc text, d date, pn text, qty numeric, net numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.busy_parts (job_card_no, invoice_date, net_amount, source_row_key) VALUES (jc, d, net, concat_ws('|', 'EV', jc, 'INV' || d, d, '18', net, pn, qty)) $$;
CREATE OR REPLACE FUNCTION pg_temp.task(ch text, reg text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE t uuid; c integer;
BEGIN
  INSERT INTO public.ai_os_tasks (title, instruction, agent_id, input) VALUES ('Estimate', 'x', 'e7a0c0de-0329-4000-a000-000000000001', jsonb_build_object('chassis', ch, 'reg', reg)) RETURNING id INTO t;
  SELECT k.id INTO c FROM public.bodyshop_repair_cards k WHERE NOT EXISTS (SELECT 1 FROM public.bodyshop_ai_estimates e WHERE e.repair_card_id = k.id) ORDER BY k.id LIMIT 1;
  INSERT INTO public.bodyshop_ai_estimates (repair_card_id, vehicle_kind, status, task_id) VALUES (c, 'EV', 'working', t);
  RETURN t;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.part(r jsonb, pn text) RETURNS jsonb LANGUAGE sql AS $$ SELECT p FROM jsonb_array_elements(r->'parts') p WHERE p->>'part_no' = pn $$;

-- installed off
SELECT pg_temp.ok((SELECT status = 'paused' AND access->'operations' = '["read"]' AND NOT archived FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001'), 'paused and read only');
SELECT pg_temp.ok((SELECT ev_agent_id = 'e7a0c0de-0329-4000-a000-000000000001' AND pv_agent_id IS NULL AND NOT enabled FROM public.bodyshop_ai_estimate_settings WHERE id = 1), 'only ev_agent_id is set, estimates stay off');
SELECT pg_temp.ok((SELECT instructions !~* 'password|@' FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001'), 'no password in the instructions');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_ai_ev_parts(uuid,text,text[],text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.bodyshop_ai_ev_parts(uuid,text,text[],text)', 'EXECUTE'), 'app users cannot call it');

INSERT INTO public.job_card_closed_data (job_card_number, parent_product_line, product_line, chassis_number, created_date_time) VALUES
  ('JC-T-1', 'Tiago EV', 'Tiago EV LR XZ+', 'MAT999001AAAA0001', '2026-10-01'), ('JC-T-2', 'Tiago EV', 'Tiago EV MR', 'MAT999002AAAA0002', '2026-10-02'),
  ('JC-T-3', 'Tiago EV', 'Tiago EV MR', 'MAT999002AAAA0003', '2026-10-03'), ('JC-N-1', 'Nexon EV 3.0', 'Nexon', 'MAT998001AAAA0001', '2026-10-01'),
  ('JC-X-1', 'Nexon EV', 'N', 'MAT997001AAAA0001', '2026-10-01'), ('JC-X-2', 'Nexon EV 2.0', 'N', 'MAT997001AAAA0002', '2026-10-01');
INSERT INTO public.part_master VALUES ('5424AA01', 'REAR BUMPER SKIN'), ('5424AA02', 'REAR BUMPER LOWER'), ('5424AA03', 'REAR BUMPER CORNER'), ('5438BB01', 'REAR BUMPER SKIN'), ('8855SEAL', 'BODY SEALANT'), ('5424AA04', 'TAIL LAMP ASSY,LH');
SELECT pg_temp.bill('JC-T-1', '2026-10-01', '5424AA01', 1, 3000), pg_temp.bill('JC-T-2', '2026-11-01', '5424AA01', 2, 6400), pg_temp.bill('CPOTC-9', '2026-12-01', '5424AA01', 1, 2000),
  pg_temp.bill('JC-T-2', '2026-11-01', '8855SEAL', 1, 450), pg_temp.bill('JC-T-3', '2026-11-05', '5424AA04', 1, 1600), pg_temp.bill('JC-N-1', '2026-11-20', '5438BB01', 1, 5000), pg_temp.bill('CPOTC-9', '2026-12-01', '5424AA02', 1, 700);
INSERT INTO public.warranty_labour_data VALUES ('5424AA03', 800, '8708.99.00', '2026-09-01'), ('5424AA03', 820, '8708.99.00', '2026-12-01'), ('5424AA01', 9999, '8708.10.90', '2026-12-20');
INSERT INTO public.rto_idspay VALUES ('RJ00XX0001', 'Pristin Whte');

CREATE TEMP TABLE t AS SELECT pg_temp.task('MAT999001AAAA0001', 'RJ00XX0001') AS own, pg_temp.task('MAT999002ZZZZ7777', 'RJ00XX0002') AS bytype, pg_temp.task('MAT997001ZZZZ7777', 'RJ00XX0003') AS unclear, pg_temp.task(NULL, 'RJ00XX0004') AS nochassis;
CREATE TEMP TABLE a AS SELECT public.bodyshop_ai_ev_parts(own) AS car, public.bodyshop_ai_ev_parts(own, 'rear bumper') AS bumper, public.bodyshop_ai_ev_parts(own, NULL, ARRAY['5424aa01', 'NOSUCH']) AS nos,
  public.bodyshop_ai_ev_parts(own, NULL, NULL, '5424AA01') AS together FROM t;
SELECT pg_temp.ok((SELECT car->>'family' = 'Tiago EV' AND car->>'product_line' = 'Tiago EV LR XZ+' AND car->>'colour' = 'Pristin Whte' AND car->'parts' = '[]' FROM a), 'the car comes from the task');
SELECT pg_temp.ok((SELECT pg_temp.part(bumper, '5424AA01') @> '{"rate": 3200, "rate_source": "Billed on JC, 1 Nov 2026", "hsn": "8708.10.90", "jobs_same_type": 1, "jobs_same_model": 2}' FROM a), 'last job card price per piece; not the counter sale, not the claim price');
SELECT pg_temp.ok((SELECT pg_temp.part(bumper, '5424AA02')->'rate' = 'null' AND pg_temp.part(bumper, '5424AA02')->'rate_source' = 'null' FROM a), 'only a counter sale: no price');
SELECT pg_temp.ok((SELECT pg_temp.part(bumper, '5424AA03') @> '{"rate": 820, "rate_source": "Tata list price on warranty claim, 1 Dec 2026"}' FROM a), 'never billed: newest list price from a claim');
SELECT pg_temp.ok((SELECT pg_temp.part(bumper, '5438BB01') IS NULL FROM a), 'a bumper of another model is not offered');
SELECT pg_temp.ok((SELECT pg_temp.part(nos, '5424AA01') IS NOT NULL AND pg_temp.part(nos, 'NOSUCH')->'rate' = 'null' FROM a), 'part numbers, unknown one without a price');
SELECT pg_temp.ok((SELECT pg_temp.part(together, '8855SEAL')->>'jobs_together' = '1' AND pg_temp.part(together, '5424AA04') IS NULL FROM a), 'parts billed on the same job card');
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_parts(bytype)->>'family' = 'Tiago EV' FROM t), 'new car: model from its chassis type');
SELECT pg_temp.ok((SELECT NOT (public.bodyshop_ai_ev_parts(unclear)->>'ok')::boolean AND NOT (public.bodyshop_ai_ev_parts(nochassis, 'bumper')->>'ok')::boolean FROM t), 'two possible models or no chassis: no guess');
UPDATE public.bodyshop_ai_estimates SET status = 'draft' WHERE task_id = (SELECT own FROM t);
SELECT pg_temp.ok((SELECT NOT (public.bodyshop_ai_ev_parts(own)->>'ok')::boolean FROM t) AND NOT (public.bodyshop_ai_ev_parts(gen_random_uuid())->>'ok')::boolean, 'closed or unknown task: nothing');
\o
SELECT count(*) || ' checks passed (DBL-0329 EV estimate employee)' AS result FROM _r;
ROLLBACK;
