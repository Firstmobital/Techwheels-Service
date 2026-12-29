-- Dry-run DBL-0341 + assertions + rollback inside one transaction (no production change).
\set ON_ERROR_STOP 1
BEGIN;
\ir supabase/migrations/20261231700000_ai_os_ollama_agent_host_DBL_0341.sql
\ir scripts/aiOs/ollama-agent-host-assertions.sql
\ir supabase/sql_checks/rollback/20261231700000_ai_os_ollama_agent_host_rollback_DBL_0341.sql
-- After rollback, Self-Hosted without browser must land on self_hosted again.
INSERT INTO public.ai_control_agent_registry(id, name, department, provider, instructions, model)
VALUES ('77777777-7777-4777-8777-000000000001','Rollback check','IT','Self-Hosted AI / Ollama','x','qwen3:8b');
DO $$ BEGIN
  IF (SELECT execution_environment FROM public.ai_control_agent_registry WHERE id='77777777-7777-4777-8777-000000000001') <> 'self_hosted' THEN
    RAISE EXCEPTION 'rollback trigger wrong';
  END IF;
END $$;
ROLLBACK;