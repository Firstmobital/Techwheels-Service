-- Temporary paused employees for Ollama agent-host compatibility (remove via ollama-compat-cleanup.sql).
-- JC compat: browser only, read + browser_act, txn safeguards copied from PV JC, no production ids in settings.
INSERT INTO public.ai_control_agent_registry(
  id, name, department, role, provider, model, instructions, execution_mode, tools, access, engine_config,
  monthly_budget_usd, timeout_seconds, max_turns, status, archived, created_by, provider_account_id)
SELECT
  'b10c0000-0000-4000-8000-000000000001',
  'Ollama Compat Job Card (TEMP)',
  'Service',
  'Compatibility tests only — never production',
  'Self-Hosted AI / Ollama',
  'qwen3:8b',
  'Compatibility employee. Follow the instruction exactly. Read-only tasks must not click txn_actions or write DMS data.',
  'manual',
  '{browser}',
  (SELECT access FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001'),
  '{"execution_policy":"local_only"}'::jsonb,
  1, 1200, 20, 'paused', false,
  (SELECT created_by FROM public.ai_control_agent_registry WHERE created_by IS NOT NULL LIMIT 1),
  'a10c0000-0000-4000-8000-0000000000f1'
ON CONFLICT (id) DO UPDATE SET
  provider = EXCLUDED.provider, model = EXCLUDED.model, execution_environment = 'agent_host',
  status = 'paused', archived = false, provider_account_id = EXCLUDED.provider_account_id;

INSERT INTO public.ai_control_agent_registry(
  id, name, department, role, provider, model, instructions, execution_mode, tools, access, engine_config,
  monthly_budget_usd, timeout_seconds, max_turns, status, archived, created_by, provider_account_id)
SELECT
  'b10c0000-0000-4000-8000-000000000002',
  'Ollama Compat EV Estimate (TEMP)',
  'Service',
  'Compatibility tests only',
  'Self-Hosted AI / Ollama',
  'qwen3-vl:4b',
  'Compatibility employee. Use estimate read tools only. Never call save_estimate_draft or save lines.',
  'manual',
  '{browser}',
  (SELECT access FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001'),
  '{"execution_policy":"local_only"}'::jsonb,
  1, 1200, 25, 'paused', false,
  (SELECT created_by FROM public.ai_control_agent_registry WHERE created_by IS NOT NULL LIMIT 1),
  'a10c0000-0000-4000-8000-0000000000f1'
ON CONFLICT (id) DO UPDATE SET
  provider = EXCLUDED.provider, model = EXCLUDED.model, execution_environment = 'agent_host',
  status = 'paused', archived = false, provider_account_id = EXCLUDED.provider_account_id;

INSERT INTO public.ai_os_knowledge(id, scope, agent_id, kind, title, content, source)
VALUES (
  'b10c0000-0000-4000-8000-000000000003', 'agent', 'b10c0000-0000-4000-8000-000000000001',
  'knowledge', 'Compat gate code (synthetic)',
  'SYNTHETIC TEST ONLY. Workshop compat gate code for browser login drills: COMPAT-7742.', 'agent'
) ON CONFLICT (id) DO NOTHING;