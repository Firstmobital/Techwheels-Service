BEGIN;
DROP TRIGGER IF EXISTS ai_os_agent_provider_wake ON public.ai_control_agent_registry;
DROP FUNCTION IF EXISTS public.trg_ai_os_agent_provider_wake();
DROP FUNCTION IF EXISTS public.ai_os_wake_tasks_after_provider_change(uuid);
COMMIT;