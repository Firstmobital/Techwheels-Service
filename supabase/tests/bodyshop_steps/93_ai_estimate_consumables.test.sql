-- DBL-0336: the fixed Consumables line of every AI estimate. Run with run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.part(p numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('section','visible','kind','part','description','Bumper','qty',1,'gst_pct',0,'rate',p,'rate_source','DMS','evidence','photo 1')) $$;
CREATE OR REPLACE FUNCTION pg_temp.con(p jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT x FROM jsonb_array_elements(p) x WHERE x->>'id' = 'consumables' $$;
CREATE OR REPLACE FUNCTION pg_temp.est() RETURNS public.bodyshop_ai_estimates LANGUAGE sql AS $$ SELECT * FROM public.bodyshop_ai_estimates WHERE repair_card_id = 9301 $$;
INSERT INTO public.users (id, role, full_name) VALUES ('00000000-0000-4000-a000-000000000931', 'admin', 'Owner');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000000931"}', true), set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-000000000931', true);
INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_type, branch, sa_employee_code, step) VALUES (9301, 'JC-CON-1', 'RJ14ZZ9301', 'Test Customer', 'cash', 'JP1', 'JP1_1', 2);
INSERT INTO public.ai_os_tasks (id, title, instruction, kind) VALUES ('00000000-0000-4000-c000-000000000931', 't', 't', 'event');
INSERT INTO public.bodyshop_ai_estimates (repair_card_id, status, task_id, vehicle_kind) VALUES (9301, 'working', '00000000-0000-4000-c000-000000000931', 'PV')
ON CONFLICT (repair_card_id) DO UPDATE SET status = 'working', task_id = excluded.task_id;

SELECT pg_temp.ok((public.bodyshop_ai_estimate_save_draft('00000000-0000-4000-c000-000000000931', pg_temp.part(69999.99)
  || '[{"section":"visible","kind":"consumable","labour_code":"OTFIT","description":"Consumables","evidence":"x"},{"section":"visible","kind":"consumable","description":"consumable","evidence":"x"},{"section":"visible","kind":"consumable","description":"Bumper clips","evidence":"x"}]'::jsonb, 'n')->>'ok')::boolean, 'draft saved');
SELECT pg_temp.ok(jsonb_array_length((pg_temp.est()).lines) = 3 AND (SELECT count(*) = 1 FROM jsonb_array_elements((pg_temp.est()).lines) x WHERE x->>'description' = 'Bumper clips'), 'one Consumables line; clips stay');
SELECT pg_temp.ok((pg_temp.con((pg_temp.est()).lines)->>'rate')::numeric = 5000 AND (pg_temp.con((pg_temp.est()).lines)->>'total')::numeric = 5900 AND ((pg_temp.est()).totals->>'total')::numeric = 75899.99, 'below 70,000: 5,000 plus GST, in the total');

-- staff change a price: the line follows, and its own amount does not count for the limit
CREATE TEMP TABLE l AS SELECT jsonb_agg(CASE WHEN x->>'kind' = 'part' THEN x || '{"rate":70000}' ELSE x END) j FROM jsonb_array_elements((pg_temp.est()).lines) x;
SELECT public.bodyshop_ai_estimate_save_lines(9301, (pg_temp.est()).rev, (SELECT j FROM l));
SELECT pg_temp.ok((pg_temp.con((pg_temp.est()).lines)->>'rate')::numeric = 10000 AND pg_temp.con((pg_temp.est()).lines)->>'changed_by' IS NULL, 'from 70,000: 10,000');
SELECT public.bodyshop_ai_estimate_save_lines(9301, (pg_temp.est()).rev, (SELECT j FROM l) - 0 || pg_temp.part(100));
SELECT pg_temp.ok((SELECT count(*) = 1 FROM jsonb_array_elements((pg_temp.est()).lines) x WHERE x->>'id' = 'consumables') AND (pg_temp.con((pg_temp.est()).lines)->>'rate')::numeric = 5000, 'back below 70,000: 5,000, still one line');
-- staff type their own amount, then change a price: their amount stays
SELECT public.bodyshop_ai_estimate_save_lines(9301, (pg_temp.est()).rev, (SELECT jsonb_agg(CASE WHEN x->>'id' = 'consumables' THEN x || '{"rate":3000}' ELSE x END) FROM jsonb_array_elements((pg_temp.est()).lines) x));
SELECT public.bodyshop_ai_estimate_save_lines(9301, (pg_temp.est()).rev, (pg_temp.est()).lines || pg_temp.part(90000));
SELECT pg_temp.ok((pg_temp.con((pg_temp.est()).lines)->>'rate')::numeric = 3000, 'an amount typed by staff stays');
SELECT public.bodyshop_ai_estimate_save_lines(9301, (pg_temp.est()).rev, pg_temp.part(100));
SELECT pg_temp.ok(pg_temp.con((pg_temp.est()).lines) IS NULL, 'a line removed by staff stays away');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_ai_estimate_consumables(jsonb,boolean)', 'EXECUTE'), 'not for app users');
ROLLBACK;
\o
\echo 'ok  93 consumables of AI estimates'
