-- DBL-0391: TMI Intimation, reading task: a town is written as the city, not its district (the two readings differed).
-- Needs DBL-0387. Safe to run again. Rollback: replace the added sentence with nothing in bodyshop_tmi_intimation_tick_run().
DO $m$
DECLARE
  v_def text := pg_get_functiondef('public.bodyshop_tmi_intimation_tick_run()'::regprocedure);
  v_old text := $a$'Damage: name a side only when$a$;
BEGIN
  IF position('write that town as the city' IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'DBL-0391: the reading task was not found'; END IF;
  EXECUTE replace(v_def, v_old, $b$'City: when the accident place is itself a town, write that town as the city, not its district. '
          || $b$ || v_old);
END $m$;
