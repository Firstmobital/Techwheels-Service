-- DBL-0348: when an employee's AI provider or account changes, wake provider-limit-blocked tasks immediately.
-- Requires DBL-0347 (ai_os_error_is_provider_limit). Rollback: supabase/sql_checks/rollback/ai_os_provider_switch_wake_rollback_DBL_0348.sql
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
    SELECT t.id FROM public.ai_os_tasks t
     WHERE t.agent_id = p_agent
       AND t.status = 'failed'
       AND public.ai_os_error_is_provider_limit(t.error)
       AND coalesce(t.input->>'live', 'false') <> 'true'
       AND NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks o
          WHERE o.agent_id = p_agent AND o.id <> t.id
            AND o.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND o.status NOT IN ('completed', 'failed', 'cancelled'))
     ORDER BY t.finished_at DESC NULLS LAST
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
REVOKE ALL ON FUNCTION public.ai_os_wake_tasks_after_provider_change(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_os_wake_tasks_after_provider_change(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_ai_os_agent_provider_wake()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    OLD.provider IS DISTINCT FROM NEW.provider
    OR OLD.provider_account_id IS DISTINCT FROM NEW.provider_account_id
  ) THEN
    PERFORM public.ai_os_wake_tasks_after_provider_change(NEW.id);
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_agent_provider_wake() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ai_os_agent_provider_wake ON public.ai_control_agent_registry;
CREATE TRIGGER ai_os_agent_provider_wake
  AFTER UPDATE OF provider, provider_account_id ON public.ai_control_agent_registry
  FOR EACH ROW EXECUTE FUNCTION public.trg_ai_os_agent_provider_wake();

COMMIT;