-- Rollback of DBL-0322.
BEGIN;

DO $do$
DECLARE v text; d text;
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';
  IF v IS NULL OR length(v) - length(replace(v, $t$Press Control+s and check that all three stayed.
   Then, only when all that is saved: if Gate In Date/Time is empty and its cell can be edited, set it to the current time (dd/mm/yyyy hh:mm AM/PM, India time, never later than now), Tab, Control+s. If it is read-only or refused, press Escape, leave it empty and go on: this is never a reason for HOLD.
$t$, '')) <> length($t$Press Control+s and check that all three stayed.
   Then, only when all that is saved: if Gate In Date/Time is empty and its cell can be edited, set it to the current time (dd/mm/yyyy hh:mm AM/PM, India time, never later than now), Tab, Control+s. If it is read-only or refused, press Escape, leave it empty and go on: this is never a reason for HOLD.
$t$) THEN RAISE EXCEPTION 'the instructions are not the expected text'; END IF;
  v := replace(v, $t$Press Control+s and check that all three stayed.
   Then, only when all that is saved: if Gate In Date/Time is empty and its cell can be edited, set it to the current time (dd/mm/yyyy hh:mm AM/PM, India time, never later than now), Tab, Control+s. If it is read-only or refused, press Escape, leave it empty and go on: this is never a reason for HOLD.
$t$, $t$Press Control+s and check that all three stayed.
$t$);
  IF v IS NULL OR length(v) - length(replace(v, $t$8. Delivery date: in the job card row on the SR page, if Initial Delivery Estimate is empty, type the job card's Created Date/Time plus 10 days (same time, dd/mm/yyyy hh:mm AM/PM), press Tab, press Control+s, check that it stayed. Never tick Freeze Initial Estimate. If it is refused, press Escape and go on: the result stays OPENED; write DELIVERY NOT SET and the message in REASON.
9. Sign out: browser_open$t$, '')) <> length($t$8. Delivery date: in the job card row on the SR page, if Initial Delivery Estimate is empty, type the job card's Created Date/Time plus 10 days (same time, dd/mm/yyyy hh:mm AM/PM), press Tab, press Control+s, check that it stayed. Never tick Freeze Initial Estimate. If it is refused, press Escape and go on: the result stays OPENED; write DELIVERY NOT SET and the message in REASON.
9. Sign out: browser_open$t$) THEN RAISE EXCEPTION 'the instructions are not the expected text'; END IF;
  v := replace(v, $t$8. Delivery date: in the job card row on the SR page, if Initial Delivery Estimate is empty, type the job card's Created Date/Time plus 10 days (same time, dd/mm/yyyy hh:mm AM/PM), press Tab, press Control+s, check that it stayed. Never tick Freeze Initial Estimate. If it is refused, press Escape and go on: the result stays OPENED; write DELIVERY NOT SET and the message in REASON.
9. Sign out: browser_open$t$, $t$8. Sign out: browser_open$t$);
  UPDATE public.ai_control_agent_registry SET instructions = v WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';

  d := pg_get_functiondef('public.ai_os_ev_job_card_queue(bigint,timestamptz,jsonb)'::regprocedure);
  IF length(d) - length(replace(d, $t$"Job Card:New Job Card" once, and setting Gate In Date/Time and the Initial Delivery Estimate (created + 10 days). '$t$, '')) <> length($t$"Job Card:New Job Card" once, and setting Gate In Date/Time and the Initial Delivery Estimate (created + 10 days). '$t$) THEN RAISE EXCEPTION 'the task text is not the expected text'; END IF;
  EXECUTE replace(d, $t$"Job Card:New Job Card" once, and setting Gate In Date/Time and the Initial Delivery Estimate (created + 10 days). '$t$, $t$and "Job Card:New Job Card" once. '$t$);
END $do$;

COMMIT;
