-- DBL-0353: provider wake also clears scheduled retries after transient CLI failures on the same subject.
BEGIN;
CREATE OR REPLACE FUNCTION public.ai_os_wake_tasks_after_provider_change(p_agent uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_q int := 0; v_f int := 0; v_id uuid; v_n int;
BEGIN
  UPDATE public.ai_os_tasks t
     SET not_before = NULL, runner_id = NULL, error = NULL
   WHERE t.agent_id = p_agent
     AND t.status = 'queued'
     AND t.not_before IS NOT NULL AND t.not_before > now()
     AND (
       public.ai_os_error_is_provider_limit(t.error)
       OR EXISTS (
         SELECT 1 FROM public.ai_os_tasks f
          WHERE f.agent_id = p_agent
            AND f.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND f.status = 'failed'
            AND (
              public.ai_os_error_is_provider_limit(f.error)
              OR coalesce(f.error, '') ~* 'returned no result|timed out'))
     );
  GET DIAGNOSTICS v_q = ROW_COUNT;

  UPDATE public.bodyshop_ai_estimates e
     SET status = 'queued', staff_reason = NULL, updated_at = now()
    FROM public.ai_os_tasks t
   WHERE e.task_id = t.id AND t.agent_id = p_agent AND t.status = 'failed'
     AND (
       public.ai_os_error_is_provider_limit(t.error)
       OR coalesce(t.error, '') ~* 'returned no result|timed out')
     AND e.status = 'needs_staff';

  FOR v_id IN
    SELECT DISTINCT ON (t.input->>'subject') t.id
      FROM public.ai_os_tasks t
     WHERE t.agent_id = p_agent
       AND t.status = 'failed'
       AND (
         public.ai_os_error_is_provider_limit(t.error)
         OR coalesce(t.error, '') ~* 'returned no result|timed out')
       AND NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks o
          WHERE o.agent_id = p_agent
            AND o.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND o.status NOT IN ('completed', 'failed', 'cancelled'))
     ORDER BY t.input->>'subject', t.finished_at DESC NULLS LAST
     LIMIT 50
  LOOP
    UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
           claimed_at = NULL, finished_at = NULL, output = NULL, not_before = NULL
     WHERE id = v_id AND status = 'failed';
    IF FOUND THEN
      v_f := v_f + 1;
      PERFORM public.ai_os_log('system', 'task.retried', 'task', v_id::text, 'Re-queued after provider change', '{}'::jsonb, p_agent);
    END IF;
  END LOOP;

  UPDATE public.ai_os_tasks f
     SET status = 'cancelled', finished_at = now(),
         error = 'Superseded: an open recovery task exists for this car after provider change'
   WHERE f.agent_id = p_agent AND f.status = 'failed'
     AND (
       public.ai_os_error_is_provider_limit(f.error)
       OR coalesce(f.error, '') ~* 'returned no result|timed out')
     AND EXISTS (
       SELECT 1 FROM public.ai_os_tasks o
        WHERE o.agent_id = p_agent
          AND o.input->>'subject' IS NOT DISTINCT FROM f.input->>'subject'
          AND o.status IN ('queued', 'running'));
  GET DIAGNOSTICS v_n = ROW_COUNT;

  IF v_q > 0 OR v_f > 0 OR v_n > 0 THEN
    PERFORM public.ai_os_log('system', 'agent.provider_wake', 'agent', p_agent::text,
      format('Provider or account changed: %s queued task(s) ready now, %s failed task(s) re-queued, %s duplicate failure(s) cancelled',
        v_q, v_f, v_n),
      jsonb_build_object('queued_woken', v_q, 'failed_retried', v_f, 'failed_superseded', v_n), p_agent);
    BEGIN PERFORM public.ai_os_kick_runner('provider', true); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;

  UPDATE public.ai_control_agent_registry a
     SET status = 'idle', status_detail = NULL
   WHERE a.id = p_agent
     AND a.status IN ('error', 'waiting')
     AND (
       public.ai_os_error_is_provider_limit(a.status_detail)
       OR coalesce(a.status_detail, '') ~* 'returned no result|timed out'
       OR v_q > 0 OR v_f > 0
       OR NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks t
          WHERE t.agent_id = p_agent AND t.status = 'failed'
            AND NOT public.ai_os_error_is_provider_limit(t.error)
            AND coalesce(t.error, '') !~* 'returned no result|timed out'));

  RETURN jsonb_build_object('queued_woken', v_q, 'failed_retried', v_f, 'failed_superseded', v_n);
END $function$;

DO $r$ BEGIN
  PERFORM public.ai_os_wake_tasks_after_provider_change('e7a0c0de-0310-4000-a000-000000000001');
  PERFORM public.ai_os_wake_tasks_after_provider_change('e7a0c0de-0322-4000-a000-000000000001');
  PERFORM public.ai_os_pv_job_card_queue(16257, now(), NULL);
  PERFORM public.ai_os_ev_job_card_queue(16369, now(), NULL);
  PERFORM public.ai_os_kick_runner('transient-wake', true);
END $r$;
COMMIT;