-- Four TEMP Ollama clones of production DMS employees (read-only e2e). Run ollama-e2e-cleanup.sql after.
INSERT INTO public.ai_control_agent_registry(
  id, name, department, role, provider, model, instructions, execution_mode, tools, access, engine_config,
  monthly_budget_usd, timeout_seconds, max_turns, status, archived, created_by, provider_account_id)
SELECT
  v.id, v.name || ' [Ollama E2E TEMP]', src.department, 'Isolated e2e — not production', 'Self-Hosted AI / Ollama', v.model,
  src.instructions || E'\n\n[E2E] Never create SRs, job cards, or estimate drafts unless the task explicitly says READ ONLY drill. Prefer HOLD/WAITING reporting over writes.',
  src.execution_mode, src.tools, src.access,
  coalesce(src.engine_config, '{}'::jsonb) || jsonb_build_object('execution_policy', 'local_only', 'thinking', false),
  1, src.timeout_seconds, src.max_turns, 'paused', false,
  src.created_by, 'a10c0000-0000-4000-8000-0000000000f1'
FROM public.ai_control_agent_registry src
JOIN (VALUES
  ('c10c0000-0000-4000-8000-000000000001'::uuid, 'EV Accident Job Card', 'qwen3:8b', 'e7a0c0de-0310-4000-a000-000000000001'::uuid),
  ('c10c0000-0000-4000-8000-000000000002'::uuid, 'PV Accident Job Card', 'qwen3:8b', 'e7a0c0de-0322-4000-a000-000000000001'::uuid),
  ('c10c0000-0000-4000-8000-000000000003'::uuid, 'EV Estimate', 'qwen3-vl:4b-instruct', 'e7a0c0de-0329-4000-a000-000000000001'::uuid),
  ('c10c0000-0000-4000-8000-000000000004'::uuid, 'PV Estimate', 'qwen3-vl:4b-instruct', 'e7a0c0de-0330-4000-a000-000000000001'::uuid)
) AS v(id, name, model, src_id) ON src.id = v.src_id
ON CONFLICT (id) DO UPDATE SET
  provider = EXCLUDED.provider, model = EXCLUDED.model, instructions = EXCLUDED.instructions,
  access = EXCLUDED.access, tools = EXCLUDED.tools, execution_environment = 'agent_host',
  engine_config = EXCLUDED.engine_config, status = 'paused', archived = false;