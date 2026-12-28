-- Local-only: the registry columns and checks DBL-0330 needs (copied from production, 28 Dec 2026).
ALTER TABLE public.ai_control_agent_registry
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS name text CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
  ADD COLUMN IF NOT EXISTS department text CHECK (department IN ('Management','Sales','Accounts','Stock','Service','HR','IT','CRM','Marketing','Insurance')),
  ADD COLUMN IF NOT EXISTS provider text CHECK (provider IN ('Claude Code','Codex','Gemini','Cursor','GitHub Copilot','OpenCode','OpenAI API','CRM Native','Custom')),
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT '' CHECK (char_length(role) <= 200),
  ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS execution_environment text CHECK (execution_environment IN ('techwheels_runner','switch','self_hosted','crm_native','agent_host')),
  ADD COLUMN IF NOT EXISTS execution_mode text CHECK (execution_mode IN ('manual','scheduled','event','continuous')),
  ADD COLUMN IF NOT EXISTS tools text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS max_turns integer NOT NULL DEFAULT 12 CHECK (max_turns BETWEEN 1 AND 50),
  ADD COLUMN IF NOT EXISTS timeout_seconds integer NOT NULL DEFAULT 300 CHECK (timeout_seconds BETWEEN 10 AND 3600),
  ADD COLUMN IF NOT EXISTS monthly_budget_usd numeric NOT NULL DEFAULT 25 CHECK (monthly_budget_usd BETWEEN 0 AND 100000),
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS access jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(access) = 'object'),
  ADD COLUMN IF NOT EXISTS instructions text CHECK (char_length(trim(instructions)) BETWEEN 1 AND 8000);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(), ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true;
