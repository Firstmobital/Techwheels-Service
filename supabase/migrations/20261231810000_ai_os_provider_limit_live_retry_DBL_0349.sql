-- DBL-0349: provider-limit recovery also covers supervised live tasks (PV/EV job cards).
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_wake_tasks_after_provider_change(p_agent uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_q int := 0; v_f int := 0; v_id uuid;
BEGIN
  UPDATE public.ai_os_tasks t
     SET not_before = NULL, error = NULL, runner_id = NULL
   WHERE t.agent_id = p_agent
     AND t.status = 'queued'
     AND t.not_before IS NOT NULL AND t.not_before > now()
     AND public.ai_os_error_is_provider_limit(t.error);
  GET DIAGNOSTICS v_q = ROW_COUNT;

  FOR v_id IN
    SELECT DISTINCT ON (t.input->>'subject') t.id
      FROM public.ai_os_tasks t
     WHERE t.agent_id = p_agent
       AND t.status = 'failed'
       AND public.ai_os_error_is_provider_limit(t.error)
       AND NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks o
          WHERE o.agent_id = p_agent
            AND o.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND o.status NOT IN ('completed', 'failed', 'cancelled'))
     ORDER BY t.input->>'subject', t.finished_at DESC NULLS LAST
     LIMIT 50
  LOOP
    UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
           claimed_at = NULL, finished_at = NULL, output = NULL
     WHERE id = v_id AND status = 'failed';
    IF FOUND THEN
      v_f := v_f + 1;
      PERFORM public.ai_os_log('system', 'task.retried', 'task', v_id::text, 'Re-queued after provider change', '{}'::jsonb, p_agent);
    END IF;
  END LOOP;

  IF v_q > 0 OR v_f > 0 THEN
    PERFORM public.ai_os_log('system', 'agent.provider_wake', 'agent', p_agent::text,
      format('Provider or account changed: %s queued task(s) ready now, %s failed task(s) re-queued without a duplicate', v_q, v_f),
      jsonb_build_object('queued_woken', v_q, 'failed_retried', v_f), p_agent);
    BEGIN PERFORM public.ai_os_kick_runner('provider', true); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN jsonb_build_object('queued_woken', v_q, 'failed_retried', v_f);
END $function$;

CREATE OR REPLACE FUNCTION public.ai_os_retry_failed_tasks(p_agent uuid DEFAULT NULL, p_provider_limit_only boolean DEFAULT true, p_limit integer DEFAULT 50)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_n int := 0; v_id uuid;
BEGIN
  IF NOT public.ai_os_allowed('edit') THEN RAISE EXCEPTION 'Access denied' USING errcode = '42501'; END IF;
  IF p_limit < 1 OR p_limit > 200 THEN RAISE EXCEPTION 'limit must be 1..200'; END IF;
  FOR v_id IN
    SELECT t.id FROM public.ai_os_tasks t
     WHERE t.status IN ('failed', 'cancelled')
       AND (p_agent IS NULL OR t.agent_id = p_agent)
       AND (NOT p_provider_limit_only OR public.ai_os_error_is_provider_limit(t.error))
     ORDER BY t.finished_at DESC NULLS LAST
     LIMIT p_limit
  LOOP
    PERFORM public.ai_os_retry_task(v_id);
    v_n := v_n + 1;
  END LOOP;
  IF v_n > 0 THEN
    PERFORM public.ai_os_log('human', 'task.retried_bulk', 'agent', coalesce(p_agent::text, 'all'),
      format('Re-queued %s task(s)%s', v_n, CASE WHEN p_provider_limit_only THEN ' after provider limit' ELSE '' END), '{}'::jsonb);
  END IF;
  RETURN v_n;
END $function$;

COMMIT;