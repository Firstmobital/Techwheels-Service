-- DBL-0320: the EV Accident Job Card employee always types SA Attended Date/Time.
-- DMS showed a value in the new SR but refused the job card because the field was missing (RJ60CE8562, 28 Dec 2026).
-- Step 5 of the instructions only.
-- Rollback: supabase/sql_checks/rollback/ai_os_ev_job_card_sa_time_rollback_DBL_0320.sql
BEGIN;

DO $do$
DECLARE n int;
BEGIN
  UPDATE public.ai_control_agent_registry SET instructions = replace(instructions, $a$5. On the SR fill, if empty: SA Attended Date/Time = NOW from the task moved forward to the current time (dd/mm/yyyy hh:mm AM/PM, India time); Labour Rate List$a$, $b$5. On the SR always type SA Attended Date/Time yourself = NOW from the task moved forward to the current time (dd/mm/yyyy hh:mm AM/PM, India time), then Tab, also when a value is already shown: DMS shows one that is not stored and then refuses the job card. Fill, if empty: Labour Rate List$b$)
   WHERE id = 'e7a0c0de-0310-4000-a000-000000000001' AND position($a$5. On the SR fill, if empty: SA Attended Date/Time = NOW from the task moved forward to the current time (dd/mm/yyyy hh:mm AM/PM, India time); Labour Rate List$a$ in instructions) > 0;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'step 5 of the instructions is not the expected text'; END IF;
END $do$;

COMMIT;
