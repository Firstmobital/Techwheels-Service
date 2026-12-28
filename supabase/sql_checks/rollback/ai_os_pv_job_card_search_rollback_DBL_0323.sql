-- Rollback of DBL-0323: the instructions of DBL-0322 again.
BEGIN;

DO $do$
DECLARE t text;
BEGIN
  SELECT instructions INTO t FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001' FOR UPDATE;
  IF position($a$then click "Search:Go". The list has no Job Card column: to know the Job Card # of an SR, click its row, wait, and read the Job Card list below it. If the list says there are more than 10 rows, search a second time with REG and SR Date = ">= " and the SEARCH_FROM date, so that no new row is missed. Check these in order:$a$ in t) = 0 THEN RAISE EXCEPTION 'instructions part 1 is not the expected text'; END IF;
  t := replace(t, $a$then click "Search:Go". The list has no Job Card column: to know the Job Card # of an SR, click its row, wait, and read the Job Card list below it. If the list says there are more than 10 rows, search a second time with REG and SR Date = ">= " and the SEARCH_FROM date, so that no new row is missed. Check these in order:$a$, $b$then click "Search:Go". Check these in order:$b$);
  IF position($a$   c. More than one Accident row: HOLD. A row with another service type that is not Closed: the gate chose another type and staff can correct it. Create nothing, sign out, report WAITING, and give its SR number, type and Job Card # in REASON.$a$ in t) = 0 THEN RAISE EXCEPTION 'instructions part 2 is not the expected text'; END IF;
  t := replace(t, $a$   c. More than one Accident row: HOLD. A row with another service type that is not Closed: the gate chose another type and staff can correct it. Create nothing, sign out, report WAITING, and give its SR number, type and Job Card # in REASON.$a$, $b$   c. A row with another service type that is not Closed, or more than one Accident row: HOLD.$b$);
  IF position($a$- WAITING is for a block that others can clear (step 2 a, c, g, Session Warning)$a$ in t) = 0 THEN RAISE EXCEPTION 'instructions part 3 is not the expected text'; END IF;
  t := replace(t, $a$- WAITING is for a block that others can clear (step 2 a, c, g, Session Warning)$a$, $b$- WAITING is for a block that others can clear (step 2, Session Warning)$b$);
  UPDATE public.ai_control_agent_registry SET instructions = t WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
END $do$;

COMMIT;
