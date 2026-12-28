-- Rollback of DBL-0325: the instructions and task text of DBL-0323/0324 again.
BEGIN;

DO $do$
DECLARE t text; d text;
BEGIN
  SELECT instructions INTO t FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001' FOR UPDATE;
  IF coalesce(position($a$REASON: one line, for WAITING or HOLD, or DELIVERY NOT SET$a$ in t), 0) = 0 THEN RAISE EXCEPTION 'instructions part 1 is not the expected text'; END IF;
  t := replace(t, $a$REASON: one line, for WAITING or HOLD, or DELIVERY NOT SET$a$, $b$REASON: one line, for WAITING or HOLD$b$);
  IF coalesce(position($a$8. Delivery date: in the job card row on the SR page, if Initial Delivery Estimate is empty, type the job card's Created Date/Time plus 10 days (same time, dd/mm/yyyy hh:mm AM/PM), press Tab, press Control+s, check that it stayed. Only for a job card you opened now, never for EXISTS. Never tick Freeze Initial Estimate. If it is read-only or refused, press Escape and go on: the result stays OPENED; write DELIVERY NOT SET and the message in REASON.
9. Sign out: browser_open$a$ in t), 0) = 0 THEN RAISE EXCEPTION 'instructions part 2 is not the expected text'; END IF;
  t := replace(t, $a$8. Delivery date: in the job card row on the SR page, if Initial Delivery Estimate is empty, type the job card's Created Date/Time plus 10 days (same time, dd/mm/yyyy hh:mm AM/PM), press Tab, press Control+s, check that it stayed. Only for a job card you opened now, never for EXISTS. Never tick Freeze Initial Estimate. If it is read-only or refused, press Escape and go on: the result stays OPENED; write DELIVERY NOT SET and the message in REASON.
9. Sign out: browser_open$a$, $b$8. Sign out: browser_open$b$);
  IF coalesce(position($a$Leave a list that is already filled. Press Control+s and check that all three stayed.
   Then, only when all that is saved: if Gate In Date/Time is empty and its cell can be edited, set it to the current time (dd/mm/yyyy hh:mm AM/PM, India time, never later than now), Tab, Control+s. If it is read-only or refused, leave it empty and go on: this is never a reason for HOLD.
$a$ in t), 0) = 0 THEN RAISE EXCEPTION 'instructions part 3 is not the expected text'; END IF;
  t := replace(t, $a$Leave a list that is already filled. Press Control+s and check that all three stayed.
   Then, only when all that is saved: if Gate In Date/Time is empty and its cell can be edited, set it to the current time (dd/mm/yyyy hh:mm AM/PM, India time, never later than now), Tab, Control+s. If it is read-only or refused, leave it empty and go on: this is never a reason for HOLD.
$a$, $b$Leave a list that is already filled. Press Control+s and check that all three stayed.
$b$);
  UPDATE public.ai_control_agent_registry SET instructions = t WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';

  d := pg_get_functiondef('public.ai_os_pv_job_card_queue(bigint,timestamptz,jsonb)'::regprocedure);
  IF position($a$Gate In Date/Time on the SR if empty, "Job Card:New Job Card" once, and the Initial Delivery Estimate (created + 10 days) on that new job card. $a$ in d) = 0 THEN RAISE EXCEPTION 'the task text is not the expected text'; END IF;
  EXECUTE replace(d, $a$Gate In Date/Time on the SR if empty, "Job Card:New Job Card" once, and the Initial Delivery Estimate (created + 10 days) on that new job card. $a$, $b$and "Job Card:New Job Card" once. $b$);
  -- checks already planned get the same go-ahead
  UPDATE public.ai_os_tasks SET instruction = replace(instruction, $a$Gate In Date/Time on the SR if empty, "Job Card:New Job Card" once, and the Initial Delivery Estimate (created + 10 days) on that new job card. $a$, $b$and "Job Card:New Job Card" once. $b$)
   WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND status = 'queued' AND input ? 'reception_entry_id';
END $do$;

COMMIT;
