-- Stand-ins for DBL-0387: the employee on Claude Code, and a signed-in Cursor account.
ALTER TABLE public.ai_control_agent_registry ADD COLUMN IF NOT EXISTS instructions text, ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS model text, ADD COLUMN IF NOT EXISTS provider_account_id uuid;
CREATE TABLE IF NOT EXISTS public.ai_os_provider_accounts (id uuid PRIMARY KEY, runtime text, is_default boolean, status text);
INSERT INTO public.ai_os_provider_accounts VALUES ('95000000-0000-0000-0000-0000000000cc', 'cursor', true, 'signed_in');
INSERT INTO public.ai_control_agent_registry (id, instructions, provider, model) VALUES ('95000000-0000-0000-0000-0000000000aa', E'You file claims.\n\nSTEPS', 'Claude Code', 'x');
UPDATE public.bodyshop_tmi_settings SET agent_id = '95000000-0000-0000-0000-0000000000aa' WHERE id = 1;
