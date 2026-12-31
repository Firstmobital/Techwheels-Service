-- Production has this table; the throwaway test database does not.
create table if not exists public.ai_os_live_approvals (task_id uuid);
-- Assertions for DBL-0341 (Ollama on agent host). Run after self-hosted inference forward migrate.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if not coalesce(p_ok,false) then raise exception 'assertion failed: %', p_label; end if; end $$;
grant execute on function pg_temp.check(boolean,text) to public;
reset role;

-- Browser-capable Self-Hosted stays on agent_host; plain Self-Hosted stays self_hosted.
insert into public.ai_control_agent_registry(id, name, department, provider, instructions, model, access, created_by) values
 ('55555555-5555-4555-8555-000000000001','Ollama browser','IT','Self-Hosted AI / Ollama','Test','qwen3:8b',
  '{"browser":{"allowed_hosts":["dms.example"]},"operations":["read"]}'::jsonb,
  (select a.created_by from public.ai_control_agent_registry a where a.created_by is not null order by a.created_at limit 1));
select pg_temp.check((select execution_environment from public.ai_control_agent_registry where id='55555555-5555-4555-8555-000000000001')='agent_host', 'browser sets agent_host');
insert into public.ai_control_agent_registry(id, name, department, provider, instructions, model, created_by) values
 ('55555555-5555-4555-8555-000000000002','Ollama plain','IT','Self-Hosted AI / Ollama','Test','qwen3:4b-instruct',
  (select a.created_by from public.ai_control_agent_registry a where a.created_by is not null order by a.created_at limit 1));
select pg_temp.check((select execution_environment from public.ai_control_agent_registry where id='55555555-5555-4555-8555-000000000002')='self_hosted', 'no browser stays self_hosted');

-- Claim: agent_host + inference account (host_id on oracle-inference, not the CLI host).
-- Server for this test (the rollback before it removed the earlier one).
insert into public.ai_os_agent_hosts(id, name, kind, public_key, key_id) values
 ('oracle-inference','Oracle inference gateway','inference','{"kty":"EC","crv":"P-256","x":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","y":"yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"}','00000000000000c1') on conflict (id) do nothing;
insert into public.ai_os_provider_accounts(id, runtime, label, host_id, auth_method, status, is_default, endpoint_url, server_kind, max_concurrency, request_timeout_seconds, max_retries, context_tokens)
 values ('22222222-2222-4222-8222-000000000001','self_hosted','Server 01','oracle-inference','none','signed_in',true,'http://10.77.0.2:11434','ollama',1,300,1,8192) on conflict (id) do nothing;
update public.ai_os_settings set execution_enabled = true where id = 1;
insert into public.ai_os_tasks(id, title, instruction, agent_id) values
 ('66666666-6666-4666-8666-000000000001','jc','go','55555555-5555-4555-8555-000000000001');
select pg_temp.check(
  (select count(*) from public.ai_os_runner_claim_tasks('service-agent-host-1','{agent_host}',5,'service-agent-host-1') where id='66666666-6666-4666-8666-000000000001')=1,
  'agent host claims Ollama browser employee');
delete from public.ai_os_tasks where id='66666666-6666-4666-8666-000000000001';
update public.ai_control_agent_registry set provider_account_id='22222222-2222-4222-8222-000000000001' where id='55555555-5555-4555-8555-000000000001';
insert into public.ai_os_tasks(id, title, instruction, agent_id) values
 ('66666666-6666-4666-8666-000000000002','jc2','go','55555555-5555-4555-8555-000000000001');
select pg_temp.check(
  (select count(*) from public.ai_os_runner_claim_tasks('service-agent-host-1','{agent_host}',5,'service-agent-host-1') where id='66666666-6666-4666-8666-000000000002')=1,
  'bound inference account still claims on agent host');
delete from public.ai_os_tasks where id='66666666-6666-4666-8666-000000000002';