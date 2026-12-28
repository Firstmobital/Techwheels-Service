-- DBL-0322: EV job card employee also sets the delivery date (job card created + 10 days) and, where DMS lets it, the gate-in time.
-- Gate In Date/Time was read-only on a saved SR (28 Dec 2026), so it is only tried on the saved SR before the job card is made and never blocks it.
-- Changes the employee's instructions (steps 5, 8, 9) and the go-ahead in the task text.
-- Rollback: supabase/sql_checks/rollback/ai_os_ev_job_card_delivery_rollback_DBL_0322.sql
BEGIN;

DO $do$
DECLARE v text; d text;
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';
  IF v IS NULL OR length(v) - length(replace(v, $t$Press Control+s and check that all three stayed.
$t$, '')) <> length($t$Press Control+s and check that all three stayed.
$t$) THEN RAISE EXCEPTION 'the instructions are not the expected text'; END IF;
  v := replace(v, $t$Press Control+s and check that all three stayed.
$t$, $t$Press Control+s and check that all three stayed.
   Then, only when all that is saved: if Gate In Date/Time is empty and its cell can be edited, set it to the current time (dd/mm/yyyy hh:mm AM/PM, India time, never later than now), Tab, Control+s. If it is read-only or refused, press Escape, leave it empty and go on: this is never a reason for HOLD.
$t$);
  IF v IS NULL OR length(v) - length(replace(v, $t$8. Sign out: browser_open$t$, '')) <> length($t$8. Sign out: browser_open$t$) THEN RAISE EXCEPTION 'the instructions are not the expected text'; END IF;
  v := replace(v, $t$8. Sign out: browser_open$t$, $t$8. Delivery date: in the job card row on the SR page, if Initial Delivery Estimate is empty, type the job card's Created Date/Time plus 10 days (same time, dd/mm/yyyy hh:mm AM/PM), press Tab, press Control+s, check that it stayed. Never tick Freeze Initial Estimate. If it is refused, press Escape and go on: the result stays OPENED; write DELIVERY NOT SET and the message in REASON.
9. Sign out: browser_open$t$);
  UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';

  d := pg_get_functiondef('public.ai_os_ev_job_card_queue(bigint,timestamptz,jsonb)'::regprocedure);
  IF length(d) - length(replace(d, $t$and "Job Card:New Job Card" once. '$t$, '')) <> length($t$and "Job Card:New Job Card" once. '$t$) THEN RAISE EXCEPTION 'the task text is not the expected text'; END IF;
  EXECUTE replace(d, $t$and "Job Card:New Job Card" once. '$t$, $t$"Job Card:New Job Card" once, and setting Gate In Date/Time and the Initial Delivery Estimate (created + 10 days). '$t$);
END $do$;

COMMIT;
