-- DBL-0356: stop meaningless Cursor empty-CLI retries; clear invalid model override; recover RJ25/RJ60 once.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_error_is_empty_cli(p_error text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_error, '') ~* 'returned no result';
$$;

CREATE OR REPLACE FUNCTION public.ai_os_subject_empty_cli_failures(p_agent uuid, p_subject text, p_since interval DEFAULT interval '24 hours')
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT count(*)::int FROM public.ai_os_tasks t
   WHERE t.agent_id = p_agent AND t.input->>'subject' IS NOT DISTINCT FROM p_subject
     AND t.status = 'failed' AND public.ai_os_error_is_empty_cli(t.error)
     AND t.finished_at > now() - p_since
     AND NOT EXISTS (
       SELECT 1 FROM public.ai_os_activity a
        WHERE a.action = 'tool.called' AND a.detail->>'task_id' = t.id::text);
$$;

UPDATE public.ai_control_agent_registry
   SET model = '', status = 'idle', status_detail = NULL
 WHERE id IN (
   'e7a0c0de-0310-4000-a000-000000000001',
   'e7a0c0de-0322-4000-a000-000000000001',
   'e7a0c0de-0329-4000-a000-000000000001',
   'e7a0c0de-0330-4000-a000-000000000001'
 );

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
            AND public.ai_os_error_is_provider_limit(f.error))
       OR EXISTS (
         SELECT 1 FROM public.ai_os_tasks f
          WHERE f.agent_id = p_agent
            AND f.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND f.status = 'failed'
            AND NOT public.ai_os_error_is_empty_cli(f.error)
            AND coalesce(f.error, '') ~* 'timed out'));

  GET DIAGNOSTICS v_q = ROW_COUNT;

  UPDATE public.bodyshop_ai_estimates e
     SET status = 'queued', staff_reason = NULL, updated_at = now()
    FROM public.ai_os_tasks t
   WHERE e.task_id = t.id AND t.agent_id = p_agent AND t.status = 'failed'
     AND (
       public.ai_os_error_is_provider_limit(t.error)
       OR (NOT public.ai_os_error_is_empty_cli(t.error) AND coalesce(t.error, '') ~* 'timed out'))
     AND e.status = 'needs_staff';

  FOR v_id IN
    SELECT DISTINCT ON (t.input->>'subject') t.id
      FROM public.ai_os_tasks t
     WHERE t.agent_id = p_agent
       AND t.status = 'failed'
       AND public.ai_os_error_is_provider_limit(t.error)
       AND public.ai_os_subject_empty_cli_failures(p_agent, t.input->>'subject') < 3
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
     AND public.ai_os_error_is_provider_limit(f.error)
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
       OR v_q > 0 OR v_f > 0
       OR NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks t
          WHERE t.agent_id = p_agent AND t.status = 'failed'
            AND NOT public.ai_os_error_is_provider_limit(t.error)
            AND NOT public.ai_os_error_is_empty_cli(t.error)));

  RETURN jsonb_build_object('queued_woken', v_q, 'failed_retried', v_f, 'failed_superseded', v_n);
END $function$;

DO $patch$
DECLARE d text; v_old text; v_new text;
BEGIN
  v_old := $o$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND public.ai_os_task_counts_as_job_card_try(t.agent_id, t.input->>'subject', t.status, t.error, t.output)) >= 3
       THEN 'tried 3 times: open it by hand'$o$;
  v_new := $n$WHEN public.ai_os_subject_empty_cli_failures(c_agent, v_subject) >= 2 THEN 'Cursor CLI returned no result repeatedly without using DMS tools: check AI Providers on the agent host'
       WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND public.ai_os_task_counts_as_job_card_try(t.agent_id, t.input->>'subject', t.status, t.error, t.output)) >= 3
       THEN 'tried 3 times: open it by hand'$n$;
  d := pg_get_functiondef('public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb)'::regprocedure);
  IF strpos(d, v_new) = 0 THEN
    IF strpos(d, v_old) = 0 THEN RAISE EXCEPTION 'ev_job_card_queue missing try counter'; END IF;
    EXECUTE replace(d, v_old, v_new);
  END IF;
  d := pg_get_functiondef('public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)'::regprocedure);
  IF strpos(d, v_new) = 0 THEN
    IF strpos(d, v_old) = 0 THEN RAISE EXCEPTION 'pv_job_card_queue missing try counter'; END IF;
    EXECUTE replace(d, v_old, v_new);
  END IF;
END $patch$;

DO $recover$ BEGIN
  UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(),
    error = 'Superseded: Cursor CLI compatibility fix (DBL-0356)'
  WHERE agent_id IN ('e7a0c0de-0310-4000-a000-000000000001','e7a0c0de-0322-4000-a000-000000000001')
    AND status IN ('queued','running','failed') AND input->>'reception_entry_id' IN ('16257','16369');
  PERFORM public.ai_os_pv_job_card_queue(16257, now(), NULL);
  PERFORM public.ai_os_ev_job_card_queue(16369, now(), NULL);
  PERFORM public.ai_os_kick_runner('cursor-fix', true);
END $recover$;

COMMIT;