-- DBL-0335 EV Estimate: the employee finds the paint type by itself (owner's decision, 28 Dec 2026).
-- The tool reads the factory colour of the chassis in the Tata DMS. This function turns it into solid / metallic / pearl:
--   1. what people approved for the same body colour (paint codes PS / PM / PP of the last 5 approved EV estimates),
--   2. else the colour list below, 3. else metallic, marked as not confirmed. It never stops for a colour.
BEGIN;

CREATE TABLE IF NOT EXISTS public.bodyshop_ai_ev_paint_types (
  body        text PRIMARY KEY,
  pattern     text NOT NULL,     -- start of the Tata colour code, upper case, "_" read as a space
  paint_type  text NOT NULL CHECK (paint_type IN ('solid', 'metallic', 'pearl')),
  confirmed   boolean NOT NULL DEFAULT false,
  source      text NOT NULL
);
CREATE TABLE IF NOT EXISTS public.bodyshop_ai_ev_colours (
  chassis     text PRIMARY KEY,
  colour_code text NOT NULL,
  body        text NOT NULL,
  read_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.bodyshop_ai_ev_paint_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_ai_ev_colours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_ai_ev_paint_types, public.bodyshop_ai_ev_colours FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.bodyshop_ai_ev_paint_types, public.bodyshop_ai_ev_colours TO service_role;

INSERT INTO public.bodyshop_ai_ev_paint_types (body, pattern, paint_type, confirmed, source) VALUES
  ('Pristine White', '^(PRISTIN|PRESTINE|PREWT|PRSWT|PRSNWT|PRWT)', 'metallic', false, 'our own damage estimates of this colour: metallic 2, pearl 1, solid 0'),
  ('Pearlescent White', '^(PEARLSENT|PEARLESCENT)', 'pearl', true, 'the name of the colour'),
  ('Daytona Grey', '^(DAYTONA|DYNGR?Y)', 'metallic', true, 'our own damage estimates of this colour: metallic 3 of 3'),
  ('Teal Blue', '^(EV TEAL|TEABLU)', 'metallic', false, 'our own damage estimates of this colour: metallic 1')
ON CONFLICT (body) DO NOTHING;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_ev_paint(p_task_id uuid, p_code text DEFAULT NULL, p_name text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  t public.ai_os_tasks; k public.bodyshop_ai_ev_paint_types; v_ch text; v_code text; v_from text; v_key text; v_body text; v_type text; v_n integer; v_all integer;
BEGIN
  SELECT x.* INTO t FROM public.ai_os_tasks x JOIN public.bodyshop_ai_estimates e ON e.task_id = x.id
   WHERE x.id = p_task_id AND e.status IN ('queued', 'working') AND e.vehicle_kind = 'EV';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'This task has no open EV estimate. Stop here.'); END IF;
  v_ch := nullif(upper(btrim(t.input->>'chassis')), '');
  v_code := nullif(btrim(left(p_code, 60)), ''); v_from := 'Tata DMS, this chassis';
  IF v_code IS NULL THEN
    SELECT c.colour_code INTO v_code FROM public.bodyshop_ai_ev_colours c WHERE c.chassis = v_ch;
  END IF;
  IF v_code IS NULL THEN
    SELECT nullif(btrim(r.vehicle_colour), '') INTO v_code FROM public.rto_idspay r WHERE lower(btrim(r.registration_no)) = lower(btrim(coalesce(t.input->>'reg', ''))) LIMIT 1;
    v_from := 'registration data';
  END IF;
  IF v_code IS NULL THEN v_from := 'not in the DMS and not in the registration data'; END IF;

  v_key := upper(btrim(regexp_replace(v_code, '[_-]+', ' ', 'g')));
  SELECT p.* INTO k FROM public.bodyshop_ai_ev_paint_types p WHERE v_key ~ p.pattern ORDER BY p.body LIMIT 1;
  -- a colour that is not on the list is known by the first word of its code (the second word is the roof)
  v_body := coalesce(k.body, split_part(v_key, ' ', 1));
  IF v_ch IS NOT NULL AND nullif(btrim(p_code), '') IS NOT NULL THEN
    INSERT INTO public.bodyshop_ai_ev_colours AS c (chassis, colour_code, body) VALUES (v_ch, v_code, v_body)
      ON CONFLICT (chassis) DO UPDATE SET colour_code = excluded.colour_code, body = excluded.body, read_at = now();
  END IF;

  WITH done AS (
    SELECT DISTINCT ON (e.id) e.id, substr(l->>'labour_code', 1, 2) AS c
      FROM public.bodyshop_ai_estimates e JOIN public.ai_os_tasks x ON x.id = e.task_id
      JOIN public.bodyshop_ai_ev_colours c ON c.chassis = upper(btrim(x.input->>'chassis')) AND c.body = v_body
      CROSS JOIN LATERAL jsonb_array_elements(e.lines) l
     WHERE e.status IN ('approved', 'done') AND e.vehicle_kind = 'EV' AND l->>'kind' = 'paint' AND l->>'labour_code' ~ '^P[SMP]\d'
     ORDER BY e.id DESC, l->>'labour_code'
     LIMIT 5)
  SELECT CASE c WHEN 'PS' THEN 'solid' WHEN 'PM' THEN 'metallic' ELSE 'pearl' END, count(*), (SELECT count(*) FROM done) INTO v_type, v_n, v_all
    FROM done GROUP BY c ORDER BY count(*) DESC, max(id) DESC LIMIT 1;
  IF v_type IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'colour', concat_ws(', ', v_code, nullif(btrim(p_name), '')), 'colour_from', v_from, 'paint_type', v_type, 'sure', true,
      'why', format('%s of the last %s approved estimates of this colour used it.', v_n, v_all));
  END IF;
  RETURN jsonb_build_object('ok', true, 'colour', concat_ws(', ', v_code, nullif(btrim(p_name), '')), 'colour_from', v_from, 'paint_type', coalesce(k.paint_type, 'metallic'), 'sure', coalesce(k.confirmed, false),
    'why', CASE WHEN k.body IS NULL THEN 'This colour is not on our list, so the most usual type is taken.' ELSE 'From our colour list: ' || k.source || '.' END);
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_ai_ev_paint(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_ev_paint(uuid, text, text) TO service_role;

DO $do$
DECLARE
  v text;
  v_pairs text[] := ARRAY[
    [$a$- paint_type: decide from COLOUR in find_ev_parts (short names, e.g. Pristin Whte = Pristine White, solid; Pearlsent_Wh = pearl) and the photos. Always write in the note which type you used, so the approver can check it.$a$,
     $a$- Paint type: read_ev_labour finds the factory colour of the chassis and its paint type by itself. Use what it says; never decide it from the photos. (Only if the tool still asks for paint_type: Pearlsent = pearl, every other colour, Pristine White too, = metallic, and rate_source ends with "paint type not confirmed, please check".) Two-tone car: the first colour is the body, the second the roof.$a$],
    [$a$NOTE for the approver,$a$,
     $a$FIND OUT YOURSELF: model, colour, paint type, part version, side, job code and hours come from the tools, not from staff. If the tools leave something open, search again with other words, then take the best supported choice, mark it "please check" in rate_source and in the note, and finish the draft. estimate_needs_staff is only for a photo or video that shows no damage, is unclear or shows another car, or when the model is not known.

NOTE for the approver,$a$]
  ];
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001' FOR UPDATE;
  IF v IS NULL THEN RAISE EXCEPTION 'EV Estimate is not installed (DBL-0329)'; END IF;
  IF position('FIND OUT YOURSELF' IN v) > 0 THEN RETURN; END IF; -- already done
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF position(v_pairs[i][1] IN v) = 0 THEN RAISE EXCEPTION 'The instructions were changed by hand; text % not found', i; END IF;
    v := replace(v, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = 'e7a0c0de-0329-4000-a000-000000000001';
END $do$;

COMMIT;
