-- One test employee for the self-hosted AI server, with synthetic data only.
-- Run once per CRM, after the server is Online in AI Providers. It is manual,
-- read-only, local only, and has no CRM modules. Safe to run again.
insert into public.ai_control_agent_registry(id, name, department, role, provider, model, instructions, execution_mode, tools, access, engine_config,
    monthly_budget_usd, timeout_seconds, max_turns, created_by, provider_account_id)
select 'a10c0000-0000-4000-8000-000000000001', 'Local AI Test', 'IT', 'Tests the local AI server with made-up data', 'Self-Hosted AI / Ollama', 'qwen3:8b',
  'You test the local AI server. Always look up facts with the search_knowledge tool before you answer; never guess. Use only what the tool returns.',
  'manual', '{}', '{"branches":[],"modules":[],"operations":["read"]}',
  '{"execution_policy":"local_only","response_schema":{"type":"object","additionalProperties":false,"required":["car_model","cars_in_stock","branch"],"properties":{"car_model":{"type":"string"},"cars_in_stock":{"type":"integer","minimum":0},"branch":{"type":"string"}}}}',
  1, 1800, 8, (select a.created_by from public.ai_control_agent_registry a where a.created_by is not null order by a.created_at limit 1),
  (select id from public.ai_os_provider_accounts where runtime = 'self_hosted' order by is_default desc, created_at limit 1)
on conflict (id) do nothing;

insert into public.ai_os_knowledge(id, scope, agent_id, kind, title, content, source)
values ('a10c0000-0000-4000-8000-000000000002', 'agent', 'a10c0000-0000-4000-8000-000000000001', 'knowledge', 'Synthetic stock list (test data)',
  'SYNTHETIC TEST DATA, not real stock. Model Falcon EV: 7 cars at branch Testpur. Model Sparrow: 3 cars at branch Demo Nagar.', 'self-hosted test')
on conflict (id) do nothing;

-- A test task:
-- insert into public.ai_os_tasks(title, instruction, agent_id) values ('Local AI test', 'How many Falcon EV cars are in stock, and where?', 'a10c0000-0000-4000-8000-000000000001');
-- Expected: completed, one search_knowledge call, {"car_model":"Falcon EV","cars_in_stock":7,"branch":"Testpur"}, cost 0.
