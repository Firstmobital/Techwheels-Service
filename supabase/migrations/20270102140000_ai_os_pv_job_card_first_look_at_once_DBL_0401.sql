-- DBL-0401: the PV Accident Job Card employee looks in the DMS at once, not 30 minutes after the Reception entry (owner, 2 Jan 2027).
-- Most gate SRs are already there when Reception enters the car (3 of the last 5 were made at least a day before).
-- No gate SR yet: looked at again after about 30 minutes and at 60 minutes, when a new SR is allowed. That 60-minute rule is not changed.
-- Other waits (Gate In missing, DMS refusal, session clash) keep their own times.
-- Rollback: supabase/sql_checks/rollback/ai_os_pv_job_card_first_look_at_once_rollback_DBL_0401.sql
SET LOCAL lock_timeout = '10s';

DO $mig$
DECLARE
  d text := pg_get_functiondef('public.ai_os_job_card_finish'::regproc);
  v_old constant text := $o$    v_checks := coalesce((t.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(t.agent_id, v_first, v_checks);
$o$;
  v_new constant text := v_old || $n$    -- No gate SR yet: look again at the latest when a new SR is allowed (DBL-0401).
    IF p_kind = 'PV' AND v_reason ~* 'no gate SR' THEN
      v_next := coalesce((SELECT least(v_next, x.due) FROM (
        SELECT e.created_at + make_interval(mins => coalesce((a.access->'pv_job_card'->>'new_sr_after_minutes')::int, 60)) AS due
          FROM public.service_reception_entries e, public.ai_control_agent_registry a WHERE e.id = v_id AND a.id = t.agent_id) x
        WHERE x.due > now()), v_next);
    END IF;
$n$;
BEGIN
  IF (length(d) - length(replace(d, v_old, ''))) / length(v_old) <> 1 THEN RAISE EXCEPTION 'DBL-0401: ai_os_job_card_finish is not as expected'; END IF;
  EXECUTE replace(d, v_old, v_new);

  UPDATE public.ai_control_agent_registry SET access = jsonb_set(access, '{pv_job_card,first_check_minutes}', '0')
   WHERE id = 'e7a0c0de-0322-4000-a000-000000000001' AND access ? 'pv_job_card';
  IF NOT FOUND THEN RAISE EXCEPTION 'DBL-0401: PV Accident Job Card employee not found'; END IF;
END $mig$;
