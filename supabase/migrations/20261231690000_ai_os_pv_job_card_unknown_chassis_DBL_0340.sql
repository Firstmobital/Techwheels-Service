-- DBL-0340: PV Accident Job Card employee also works when our records do not have the chassis number of the car.
-- Before, such a car was left for a person. Now the task says CHASSIS: UNKNOWN and the employee reads the number in DMS, from the
-- SR of the same registration number (the gate SR, or an older SR). It still holds when DMS has no number or shows two.
-- The job card number is saved only with a 17-character chassis read from DMS and the same registration number.
-- Edits the live text in place and stops if it is not the expected version. Rollback: supabase/sql_checks/rollback/ai_os_pv_job_card_unknown_chassis_rollback_DBL_0340.sql
BEGIN;

DO $do$
DECLARE c_agent constant uuid := 'e7a0c0de-0322-4000-a000-000000000001'; r text[]; d text; v_fn text; v_pairs text[];
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)', 'public.trg_ai_os_pv_job_card_done()'] LOOP
    d := pg_get_functiondef(v_fn::regprocedure);
    v_pairs := CASE WHEN v_fn LIKE '%queue%' THEN ARRAY[ARRAY[$x$WHEN coalesce(cardinality(v_ch), 0) <> 1 THEN 'chassis number is not known for this car'$x$, $x$WHEN cardinality(v_ch) > 1 THEN 'chassis number is not known for this car: our records show more than one'$x$], ARRAY[$x$v_reg, v_ch[1], e.km_reading,
$x$, $x$v_reg, coalesce(v_ch[1], 'UNKNOWN'), e.km_reading,
$x$]]
                    ELSE ARRAY[ARRAY[$x$v_ch = NEW.input->>'chassis' AND$x$, $x$v_ch = coalesce(NEW.input->>'chassis', substring(v_ch from '^[A-Z0-9]{17}$')) AND$x$]] END;
    FOREACH r SLICE 1 IN ARRAY v_pairs LOOP
      IF strpos(d, r[2]) > 0 AND strpos(d, r[1]) = 0 THEN CONTINUE; END IF; -- already done
      IF (length(d) - length(replace(d, r[1], ''))) / length(r[1]) <> 1 THEN RAISE EXCEPTION '% is not the expected version', v_fn; END IF;
      d := replace(d, r[1], r[2]);
    END LOOP;
    EXECUTE d;
  END LOOP;
  SELECT instructions INTO STRICT d FROM public.ai_control_agent_registry WHERE id = c_agent;
  FOREACH r SLICE 1 IN ARRAY ARRAY[ARRAY[$x$Use only these values; never guess or change one.$x$, $x$Use only these values; never guess or change one. If CHASSIS is UNKNOWN, see CHASSIS UNKNOWN below.$x$], ARRAY[$x$
STEPS
1. $x$, $x$
CHASSIS UNKNOWN
- Our records do not have the chassis number of this car, so read it in DMS. Do steps 1 and 2 as usual.
- Step 2 f: open the gate SR. Its registration number must equal REG. Its Chassis No. (17 characters) is CHASSIS from now on.
- Step 2 g with NEW_SR yes: open the newest older SR in the list whose registration number equals REG and read its Chassis No.; that is CHASSIS from now on. Change nothing on that SR. Then search REG again and go to step 3.
- Report HOLD with REASON "chassis number is not in DMS either", and do not click "Service Requests:New", if there is no such SR or the chassis is not 17 characters. Report HOLD too if two SRs of REG show different chassis numbers, or if the car on the SR is an EV.

STEPS
1. $x$]] LOOP
    IF strpos(d, r[2]) > 0 THEN CONTINUE; END IF; -- already done
    IF (length(d) - length(replace(d, r[1], ''))) / length(r[1]) <> 1 THEN RAISE EXCEPTION 'the instructions are not the expected version'; END IF;
    d := replace(d, r[1], r[2]);
  END LOOP;
  UPDATE public.ai_control_agent_registry SET instructions = d WHERE id = c_agent;
END $do$;

COMMIT;
