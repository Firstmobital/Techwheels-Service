-- DBL-0392: employees on our own AI servers (provider "Self-Hosted AI / Ollama") have no instruction length limit.
-- Every other provider keeps the 8,000 characters. No data is changed.
-- Also written down here: ai_os_provider_accounts.context_auto, which exists in production already but in no migration.
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.ai_control_agent_registry DROP CONSTRAINT IF EXISTS ai_control_agent_registry_instructions_check;
ALTER TABLE public.ai_control_agent_registry ADD CONSTRAINT ai_control_agent_registry_instructions_check
  CHECK (char_length(TRIM(BOTH FROM instructions)) >= 1
         AND (provider = 'Self-Hosted AI / Ollama' OR char_length(TRIM(BOTH FROM instructions)) <= 8000));

ALTER TABLE public.ai_os_provider_accounts ADD COLUMN IF NOT EXISTS context_auto boolean;
COMMENT ON COLUMN public.ai_os_provider_accounts.context_auto IS
  'true: the runner gives every task as much context as it needs, up to what its model can hold. false: context_tokens is used.';
COMMENT ON COLUMN public.ai_os_provider_accounts.request_timeout_seconds IS
  'Only for short questions to the server (is it there, which models). Answers have no time limit.';
COMMENT ON COLUMN public.ai_control_agent_registry.max_turns IS 'Not used for provider "Self-Hosted AI / Ollama": those tasks have no turn limit.';
COMMENT ON COLUMN public.ai_control_agent_registry.timeout_seconds IS 'Not used for provider "Self-Hosted AI / Ollama": those tasks have no time limit.';
