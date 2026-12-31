-- Rollback of DBL-0335. Deploy the agent host without the new read_ev_labour first: it needs bodyshop_ai_ev_paint.
BEGIN;

DO $do$
DECLARE
  v text;
  v_pairs text[] := ARRAY[
    [$a$- Paint type: read_ev_labour finds the factory colour of the chassis and its paint type by itself. Use what it says; never decide it from the photos. (Only if the tool still asks for paint_type: Pearlsent = pearl, every other colour, Pristine White too, = metallic, and rate_source ends with "paint type not confirmed, please check".) Two-tone car: the first colour is the body, the second the roof.$a$,
     $a$- paint_type: decide from COLOUR in find_ev_parts (short names, e.g. Pristin Whte = Pristine White, solid; Pearlsent_Wh = pearl) and the photos. Always write in the note which type you used, so the approver can check it.$a$],
    [$a$FIND OUT YOURSELF: model, colour, paint type, part version, side, job code and hours come from the tools, not from staff. If the tools leave something open, search again with other words, then take the best supported choice, mark it "please check" in rate_source and in the note, and finish the draft. estimate_needs_staff is only for a photo or video that shows no damage, is unclear or shows another car, or when the model is not known.

NOTE for the approver,$a$,
     $a$NOTE for the approver,$a$]
  ];
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001' FOR UPDATE;
  IF v IS NULL THEN RAISE EXCEPTION 'EV Estimate is not installed (DBL-0329)'; END IF;
  IF position('FIND OUT YOURSELF' IN v) = 0 THEN RETURN; END IF; -- already done
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF position(v_pairs[i][1] IN v) = 0 THEN RAISE EXCEPTION 'The instructions were changed by hand; text % not found', i; END IF;
    v := replace(v, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = 'e7a0c0de-0329-4000-a000-000000000001';
END $do$;

DROP FUNCTION IF EXISTS public.bodyshop_ai_ev_paint(uuid, text, text);
DROP TABLE IF EXISTS public.bodyshop_ai_ev_colours, public.bodyshop_ai_ev_paint_types;

COMMIT;
