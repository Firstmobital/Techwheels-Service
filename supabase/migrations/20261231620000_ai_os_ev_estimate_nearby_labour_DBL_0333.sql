-- DBL-0333 EV Estimate: a labour job without an exact Tata code gets a nearby rate, marked for checking (owner's decision, 28 Dec 2026).
-- Only the instructions of the employee change. Part prices and paint are never nearby rates.
BEGIN;

DO $do$
DECLARE
  v text;
  v_pairs text[] := ARRAY[
    [$a$Then leave missing labour rates empty and say it in the note.$a$,
     $a$Then, only because the DMS could not be read, leave labour rates empty and say it in the note.$a$],
    [$a$- No job code found (dent repair, cutting and welding, liner, garnish, decal, bracket): still add the labour line, with labour_code, hours and rate empty.$a$,
     $a$- No exact job code: use a NEARBY rate (owner's rule). In the same read_ev_labour call also search simple words for such work: "liner" (wheel arch liner = MUD LINER), "sheet metal", "grill", "bonnet". Then:
  a) the closest similar job on this model that the DMS showed: same kind of work, similar size and fixing. Emblem, garnish, decal, cladding, bracket: a small fitting job, not a large one. Take its hours; labour_code null, because the code is for another job.
  b) dent repair: 1.5 hours for each dented panel, at the hourly rate (labour_code 980016 if the DMS showed it).
  c) nothing similar at all, e.g. cutting and welding: leave hours and rate empty and say it in the note.
  For a) and b) rate_source must start with "Nearby rate, please check: " and then name the job code and hours used, or "standard 1.5 h for dent repair". An exact code always comes first. This is only for labour: never a nearby price for a part or for paint.$a$],
    [$a$Never a price, part number, code or hours from memory.$a$,
     $a$Never a price, part number, code or hours from memory (only the 1.5 hours above is fixed).$a$],
    [$a$which rates are empty,$a$,
     $a$which labour rates are nearby rates, which rates are empty,$a$]
  ];
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001' FOR UPDATE;
  IF v IS NULL THEN RAISE EXCEPTION 'EV Estimate is not installed (DBL-0329)'; END IF;
  IF position($a$use a NEARBY rate$a$ IN v) > 0 THEN RETURN; END IF; -- already done
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF position(v_pairs[i][1] IN v) = 0 THEN RAISE EXCEPTION 'The instructions were changed by hand; text % not found', i; END IF;
    v := replace(v, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = 'e7a0c0de-0329-4000-a000-000000000001';
END $do$;

COMMIT;
