-- Rollback of DBL-0394. Fails if an employee has more than 8,000 characters: shorten its instructions by hand first.
SET LOCAL lock_timeout = '10s';
ALTER TABLE public.ai_control_agent_registry DROP CONSTRAINT IF EXISTS ai_control_agent_registry_instructions_check;
ALTER TABLE public.ai_control_agent_registry ADD CONSTRAINT ai_control_agent_registry_instructions_check
  CHECK (char_length(TRIM(BOTH FROM instructions)) >= 1 AND char_length(TRIM(BOTH FROM instructions)) <= 8000);
-- context_auto stays: it was in production before this change.
