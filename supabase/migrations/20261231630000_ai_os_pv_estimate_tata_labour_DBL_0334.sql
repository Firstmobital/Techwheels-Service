-- DBL-0334 PV Estimate: labour and paint come first from Tata's own job list (tool pv_tata_labour); a job without an exact
-- code gets a nearby rate, marked for checking (the owner's rule of DBL-0333, same words as for EV).
-- Only the instructions of the employee change. Apply AFTER the agent host has the tool pv_tata_labour.
BEGIN;

DO $do$
DECLARE
  v text;
  v_pairs text[] := ARRAY[
    [$a$No source: leave it empty (null). The line stays in the estimate, and a person fills it.$a$,
     $a$No source: leave it empty (null). The line stays in the estimate, and a person fills it. The one exception is a NEARBY labour rate (below).$a$],
    [$a$4. pv_past_labour, twice, one after the other: scope family with 20 cars; then with_parts with all big parts you change and the glass that comes out (20 cars). Then ask again with words, which costs no time. A job from another model is right when its name fits: past cards of some models bill it at Rs. 0.$a$,
     $a$4. Labour, one after the other:
   a. pv_past_labour, scope family with 12 cars: shows the usual paint type of this family and today's price of an hour.
   b. pv_tata_labour, ONE call with every job of your list and every painted panel. Also ask simple words for work without a clear name: MUD, GRILL, LOCK, BEADING, TRIM, HARNESS. This is Tata's own list for this model and comes before everything else.
   c. Only for jobs that are not in Tata's list: pv_past_labour again with words (badges are called MASCOT), which costs no time; then, if something is still missing, with_parts (12 cars).$a$],
    [$a$- kind labour: labour_code, hours and rate as pv_past_labour gives them;$a$,
     $a$- kind labour: labour_code, hours and rate as pv_tata_labour gives them; only if Tata has no such job, as pv_past_labour gives them;$a$],
    [$a$  Use the job made for this part. A code for another job is a wrong code. If no past job fits, still add the line, with labour_code, hours and rate null.$a$,
     $a$  Use the job made for this part. A code for another job is a wrong code. A job of 4 hours or more for an inner metal panel (wheel arch inner, tail light housing) is not the plastic liner or the lamp.
  No exact job: use a NEARBY rate (owner's rule): the closest similar job of this model that a look-up showed, same kind of work, similar size and fixing. Emblem, garnish, spat, vent, bracket, number plate: a small fitting job, not a large one. Take its hours; labour_code null, because the code is for another job. rate_source must start with "Nearby rate, please check: " and then name the job code and hours used. Nothing similar at all, e.g. cutting and welding: leave hours and rate null. Never a nearby price for a part or for paint.$a$],
    [$a$- Dent repair and panel beating have no fixed rate in the DMS: add the line with an empty rate.$a$,
     $a$- Dent repair and panel beating: 1.5 hours for each dented panel at today's price of an hour, labour_code null, rate_source "Nearby rate, please check: standard 1.5 h for dent repair".$a$],
    [$a$in simple English: which rates are missing,$a$,
     $a$in simple English: which labour rates are nearby rates, which rates are missing,$a$]
  ];
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0330-4000-a000-000000000001' FOR UPDATE;
  IF v IS NULL THEN RAISE EXCEPTION 'PV Estimate is not installed (DBL-0330)'; END IF;
  IF position('pv_tata_labour' IN v) > 0 THEN RETURN; END IF; -- already done
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF position(v_pairs[i][1] IN v) = 0 THEN RAISE EXCEPTION 'The instructions were changed by hand; text % not found', i; END IF;
    v := replace(v, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  IF length(v) > 8000 THEN RAISE EXCEPTION 'The instructions are too long: %', length(v); END IF;
  UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = 'e7a0c0de-0330-4000-a000-000000000001';
END $do$;

COMMIT;
