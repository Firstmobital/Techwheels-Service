-- DBL-0325: PV Accident Job Card employee also sets the delivery date (job card created + 10 days) and, where DMS lets it, the
-- gate-in time. Same owner rule as EV (DBL-0322). Only empty fields of a job card it opened itself; a refusal never loses the number.
-- Changes the instructions (steps 5, 8, 9) and the go-ahead in the task text.
-- Rollback: supabase/sql_checks/rollback/ai_os_pv_job_card_delivery_rollback_DBL_0325.sql
BEGIN;

DO $do$
DECLARE t text; d text;
BEGIN
  SELECT instructions INTO t FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001' FOR UPDATE;
  IF coalesce(position($a$Leave a list that is already filled. Press Control+s and check that all three stayed.
$a$ in t), 0) = 0 THEN RAISE EXCEPTION 'instructions part 1 is not the expected text'; END IF;
  t := replace(t, $a$Leave a list that is already filled. Press Control+s and check that all three stayed.
$a$, $b$Leave a list that is already filled. Press Control+s and check that all three stayed.
   Then, only when all that is saved: if Gate In Date/Time is empty and its cell can be edited, set it to the current time (dd/mm/yyyy hh:mm AM/PM, India time, never later than now), Tab, Control+s. If it is read-only or refused, leave it empty and go on: this is never a reason for HOLD.
$b$);
  IF coalesce(position($a$8. Sign out: browser_open$a$ in t), 0) = 0 THEN RAISE EXCEPTION 'instructions part 2 is not the expected text'; END IF;
  t := replace(t, $a$8. Sign out: browser_open$a$, $b$8. Delivery date: in the job card row on the SR page, if Initial Delivery Estimate is empty, type the job card's Created Date/Time plus 10 days (same time, dd/mm/yyyy hh:mm AM/PM), press Tab, press Control+s, check that it stayed. Only for a job card you opened now, never for EXISTS. Never tick Freeze Initial Estimate. If it is read-only or refused, press Escape and go on: the result stays OPENED; write DELIVERY NOT SET and the message in REASON.
9. Sign out: browser_open$b$);
  IF coalesce(position($a$REASON: one line, for WAITING or HOLD$a$ in t), 0) = 0 THEN RAISE EXCEPTION 'instructions part 3 is not the expected text'; END IF;
  t := replace(t, $a$REASON: one line, for WAITING or HOLD$a$, $b$REASON: one line, for WAITING or HOLD, or DELIVERY NOT SET$b$);
  UPDATE public.ai_control_agent_registry SET instructions = t WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';

  d := pg_get_functiondef('public.ai_os_pv_job_card_queue(bigint,timestamptz,jsonb)'::regprocedure);
  IF position($a$and "Job Card:New Job Card" once. $a$ in d) = 0 THEN RAISE EXCEPTION 'the task text is not the expected text'; END IF;
  EXECUTE replace(d, $a$and "Job Card:New Job Card" once. $a$, $b$Gate In Date/Time on the SR if empty, "Job Card:New Job Card" once, and the Initial Delivery Estimate (created + 10 days) on that new job card. $b$);
  -- checks already planned get the same go-ahead
  UPDATE public.ai_os_tasks SET instruction = replace(instruction, $a$and "Job Card:New Job Card" once. $a$, $b$Gate In Date/Time on the SR if empty, "Job Card:New Job Card" once, and the Initial Delivery Estimate (created + 10 days) on that new job card. $b$)
   WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND status = 'queued' AND input ? 'reception_entry_id';
END $do$;

COMMIT;
