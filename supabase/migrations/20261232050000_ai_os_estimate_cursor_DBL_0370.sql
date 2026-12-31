-- DBL-0370: EV/PV estimate on Cursor — explicit model, stall recovery, RJ25/RJ45 recovery.
-- Rollback: supabase/sql_checks/rollback/ai_os_estimate_cursor_rollback_DBL_0370.sql
BEGIN;

UPDATE public.ai_control_agent_registry
   SET model = 'composer-2.5',
       status = CASE WHEN status IN ('error', 'waiting') THEN 'idle' ELSE status END,
       status_detail = CASE WHEN status IN ('error', 'waiting') THEN NULL ELSE status_detail END
 WHERE id IN ('e7a0c0de-0329-4000-a000-000000000001', 'e7a0c0de-0330-4000-a000-000000000001');

CREATE OR REPLACE FUNCTION public.ai_os_runner_recover_stale(p_stale_seconds integer DEFAULT 120)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE n integer; m integer; e integer := 0;
BEGIN
  m := public.ai_os_sweep_stalled_live_runs(p_stale_seconds);

  -- Estimate tasks hung on the first Cursor CLI turn (runner online but no tools yet).
  UPDATE public.ai_os_tasks t
     SET status = 'queued',
         runner_id = NULL,
         error = 'Estimate run stalled waiting on the AI; retrying automatically',
         attempts = CASE WHEN t.attempts > 1 THEN t.attempts - 1 ELSE t.attempts END,
         state = CASE WHEN coalesce((t.state->>'turns')::int, 0) = 0 THEN NULL ELSE t.state END
   WHERE t.status = 'running'
     AND t.input ? 'bodyshop_estimate_id'
     AND t.claimed_at < now() - interval '35 minutes'
     AND coalesce((t.state->>'turns')::int, 0) = 0
     AND NOT EXISTS (
       SELECT 1 FROM public.ai_os_activity a
        WHERE a.action = 'tool.called' AND a.detail->>'task_id' = t.id::text);
  GET DIAGNOSTICS e = ROW_COUNT;

  UPDATE public.ai_os_tasks t
     SET status = case when t.attempts >= t.max_attempts then 'failed' else 'queued' end,
         error = case when t.attempts >= t.max_attempts then 'Execution server stopped responding' else t.error end,
         finished_at = case when t.attempts >= t.max_attempts then now() else null end,
         runner_id = null
   WHERE t.status = 'running'
     AND t.claimed_at < now() - make_interval(secs => p_stale_seconds)
     AND coalesce(t.input->>'live', '') <> 'true'
     AND (
       NOT EXISTS (SELECT 1 FROM public.ai_os_runners r WHERE r.id = t.runner_id
                   AND r.last_heartbeat_at > now() - make_interval(secs => p_stale_seconds))
       OR EXISTS (SELECT 1 FROM public.ai_os_runners r WHERE r.id = t.runner_id
                  AND (r.capabilities->>'max_task_seconds') ~ '^[0-9]{1,5}$'
                  AND t.claimed_at < now() - make_interval(secs => (r.capabilities->>'max_task_seconds')::integer + 30))
       OR (t.heartbeat_at IS NOT NULL AND t.heartbeat_at < now() - make_interval(secs => greatest(p_stale_seconds * 2, 180)))
     );
  GET DIAGNOSTICS n = ROW_COUNT;

  UPDATE public.ai_os_approvals SET status = 'expired' WHERE status = 'pending' AND expires_at < now();
  UPDATE public.ai_os_tasks t SET status = 'failed', error = 'Approval expired', finished_at = now()
   WHERE t.status = 'awaiting_approval'
     AND EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status = 'expired')
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status = 'pending');
  UPDATE public.ai_os_tasks t SET status = 'failed', error = 'Rejected by approver', finished_at = now()
   WHERE t.status = 'awaiting_approval'
     AND EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.kind = 'workflow_step' AND a.status = 'rejected')
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status = 'pending');
  UPDATE public.ai_os_tasks t SET status = 'queued'
   WHERE t.status = 'awaiting_approval'
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status IN ('pending', 'expired'))
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.kind = 'workflow_step' AND a.status = 'rejected')
     AND CASE WHEN t.kind = 'workflow_step'
              THEN EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.kind = 'workflow_step' AND a.status = 'approved')
              ELSE EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id AND a.status IN ('approved', 'rejected')) END;
  INSERT INTO public.ai_os_approvals(task_id, agent_id, kind, action, summary, payload)
  SELECT t.id, t.agent_id, 'workflow_step', 'workflow_step',
         left(format('Start workflow step "%s": %s', t.title, left(t.instruction, 500)), 4000),
         jsonb_build_object('run_id', t.workflow_run_id, 'step', t.workflow_step_key)
    FROM public.ai_os_tasks t
   WHERE t.status = 'awaiting_approval' AND t.kind = 'workflow_step'
     AND t.created_at < now() - make_interval(secs => greatest(p_stale_seconds, 60))
     AND NOT EXISTS (SELECT 1 FROM public.ai_os_approvals a WHERE a.task_id = t.id);
  PERFORM public.ai_os_wake_waiting_parents(array(SELECT p.id FROM public.ai_os_tasks p WHERE p.status = 'waiting'));
  UPDATE public.ai_os_runners SET status = 'offline'
   WHERE status <> 'offline' AND last_heartbeat_at < now() - make_interval(secs => p_stale_seconds);
  DELETE FROM public.ai_os_runners WHERE status = 'offline' AND last_heartbeat_at < now() - interval '7 days';
  RETURN n + m + e;
END $function$;

-- One-time: un-stick RJ25CB5581 and RJ45CW5313 without a duplicate estimate row.
DO $recover$
BEGIN
  UPDATE public.ai_os_tasks
     SET status = 'queued', runner_id = NULL, error = NULL,
         state = NULL, attempts = GREATEST(0, attempts - 1)
   WHERE id IN (
     '0b452ec6-ed63-4721-941c-3bbe258d73a5'::uuid,
     'a471afcc-421a-4f09-a002-c880597033b4'::uuid)
     AND status = 'running';

  UPDATE public.bodyshop_ai_estimates
     SET status = 'queued', staff_reason = NULL, updated_at = now()
   WHERE repair_card_id IN (1995, 1991) AND status = 'working';

  PERFORM public.ai_os_wake_tasks_after_provider_change('e7a0c0de-0329-4000-a000-000000000001'::uuid);
  PERFORM public.ai_os_wake_tasks_after_provider_change('e7a0c0de-0330-4000-a000-000000000001'::uuid);
  BEGIN PERFORM public.ai_os_kick_runner('estimate-cursor', true); EXCEPTION WHEN OTHERS THEN NULL; END;
END $recover$;

COMMIT;