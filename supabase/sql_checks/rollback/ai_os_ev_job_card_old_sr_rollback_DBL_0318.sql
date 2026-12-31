-- Rollback of DBL-0318: step 2 of the instructions as in DBL-0310.
BEGIN;

DO $do$
DECLARE n int;
BEGIN
  UPDATE public.ai_control_agent_registry
     SET instructions = replace(instructions, $a$2. Click the "Service Request" tab. In the search form fill only Registration No. = REG (leave SR Date empty), then click "Search:Go".
   - Any row dated before SEARCH_FROM that is not Closed or Cancelled: DMS allows no new SR while it is open. Create nothing: HOLD, and give its SR number, date, type and Job Card # in REASON.
   - Ignore older rows that are Closed or Cancelled. The rules below are for rows dated SEARCH_FROM or later.
   - No such rows, or "No Records": there is nothing yet, go to step 3.
$a$, $b$2. Click the "Service Request" tab. In the search form fill Registration No. = REG and SR Date = ">= " and the SEARCH_FROM date, then click "Search:Go".
   - "No Records" on the list: there is nothing yet, go to step 3.
$b$)
   WHERE id = 'e7a0c0de-0310-4000-a000-000000000001' AND position($a$2. Click the "Service Request" tab. In the search form fill only Registration No. = REG (leave SR Date empty), then click "Search:Go".
   - Any row dated before SEARCH_FROM that is not Closed or Cancelled: DMS allows no new SR while it is open. Create nothing: HOLD, and give its SR number, date, type and Job Card # in REASON.
   - Ignore older rows that are Closed or Cancelled. The rules below are for rows dated SEARCH_FROM or later.
   - No such rows, or "No Records": there is nothing yet, go to step 3.
$a$ in instructions) > 0;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'step 2 of the instructions is not the expected text'; END IF;
END $do$;

COMMIT;
