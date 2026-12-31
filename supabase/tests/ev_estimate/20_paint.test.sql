-- DBL-0335: colour of the chassis -> paint type; people's approvals come first; it never stops for a colour.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE TEMP TABLE _r (n serial, name text);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF; INSERT INTO _r (name) VALUES (p_name); END $$;
CREATE OR REPLACE FUNCTION pg_temp.task(ch text, reg text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE t uuid; c integer;
BEGIN
  INSERT INTO public.ai_os_tasks (title, instruction, agent_id, input) VALUES ('Estimate', 'x', 'e7a0c0de-0329-4000-a000-000000000001', jsonb_build_object('chassis', ch, 'reg', reg)) RETURNING id INTO t;
  SELECT k.id INTO c FROM public.bodyshop_repair_cards k WHERE NOT EXISTS (SELECT 1 FROM public.bodyshop_ai_estimates e WHERE e.repair_card_id = k.id) ORDER BY k.id LIMIT 1;
  INSERT INTO public.bodyshop_ai_estimates (repair_card_id, vehicle_kind, status, task_id) VALUES (c, 'EV', 'working', t);
  RETURN t;
END $$;
INSERT INTO public.rto_idspay VALUES ('RJ00XX0002', 'Pearlsent_Wh');
CREATE TEMP TABLE t AS SELECT pg_temp.task('MAT999001AAAA0001', 'RJ00XX0001') a, pg_temp.task('MAT999001AAAA0002', 'RJ00XX0002') b, pg_temp.task('MAT999001AAAA0003', 'RJ00XX0003') c;
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_paint(a, 'PREWT_CRNBKH', 'Prestine White Dual Tone') @> '{"ok": true, "paint_type": "metallic", "sure": false, "colour": "PREWT_CRNBKH, Prestine White Dual Tone"}' FROM t), 'Pristine White dual tone: from the list, not confirmed');
SELECT pg_temp.ok((SELECT body = 'Pristine White' FROM public.bodyshop_ai_ev_colours WHERE chassis = 'MAT999001AAAA0001'), 'the colour of the chassis is kept');
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_paint(b) @> '{"paint_type": "pearl", "sure": true, "colour_from": "registration data"}' FROM t), 'DMS not read: registration data');
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_paint(c) @> '{"ok": true, "paint_type": "metallic", "sure": false}' FROM t), 'no colour at all: still an answer, not confirmed');
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_paint(c, 'TEABLU_PREWT') @> '{"paint_type": "metallic"}' FROM t), 'two tone car: answered');
SELECT pg_temp.ok((SELECT body = 'Teal Blue' FROM public.bodyshop_ai_ev_colours WHERE chassis = 'MAT999001AAAA0003'), 'two tone: the first colour is the body');
UPDATE public.bodyshop_ai_estimates SET status = 'draft', lines = '[{"kind": "paint", "labour_code": "PP0310A"}, {"kind": "paint", "labour_code": "PP0340A"}]' WHERE task_id = (SELECT a FROM t);
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_paint(c, 'PRISTIN WHTE') @> '{"paint_type": "metallic", "sure": false}' FROM t), 'a draft teaches nothing');
UPDATE public.bodyshop_ai_estimates SET status = 'approved' WHERE task_id = (SELECT a FROM t);
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_paint(c, 'PRISTIN WHTE') @> '{"paint_type": "pearl", "sure": true}' FROM t), 'what people approved comes first');
SELECT pg_temp.ok((SELECT public.bodyshop_ai_ev_paint(c, 'NEWCOL X') @> '{"paint_type": "metallic", "sure": false}' FROM t), 'unknown colour: usual type, not confirmed');
SELECT pg_temp.ok((SELECT NOT (public.bodyshop_ai_ev_paint(a, 'X')->>'ok')::boolean FROM t), 'closed task: nothing');
SELECT pg_temp.ok(NOT has_function_privilege('authenticated', 'public.bodyshop_ai_ev_paint(uuid,text,text)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.bodyshop_ai_ev_colours', 'SELECT'), 'app users cannot use it');
\o
SELECT count(*) || ' checks passed (DBL-0335 paint type)' AS result FROM _r;
ROLLBACK;
