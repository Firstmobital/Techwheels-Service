-- Rollback of the self-hosted inference migration. First set the Oracle
-- agent-server back (remove AI_OS_INFERENCE_GATEWAY_URL), then run this.
-- Employees on the provider are paused and archived, never moved to a paid AI.
begin;
drop trigger if exists ai_os_agent_self_hosted on public.ai_control_agent_registry;
drop function if exists public.ai_os_agent_self_hosted();
update public.ai_control_agent_registry set provider = 'Custom', execution_environment = 'techwheels_runner', provider_account_id = null, archived = true,
       status = 'paused', status_detail = 'Its provider (Self-Hosted AI) was removed'
 where provider = 'Self-Hosted AI / Ollama';
update public.ai_os_tasks set status = 'cancelled', finished_at = now(), error = 'Self-Hosted AI was removed'
 where status in ('queued','waiting','awaiting_approval')
   and agent_id in (select id from public.ai_control_agent_registry where status_detail = 'Its provider (Self-Hosted AI) was removed');
drop function if exists public.ai_os_inference_server_save(uuid, jsonb, jsonb);
drop view if exists public.ai_os_inference_performance;
delete from public.ai_os_provider_accounts where runtime = 'self_hosted';
delete from public.ai_os_agent_hosts where kind = 'inference';
drop index if exists public.ai_os_provider_accounts_endpoint_idx;
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_inference_check;
alter table public.ai_os_provider_accounts
  drop column if exists endpoint_url, drop column if exists server_kind, drop column if exists max_concurrency, drop column if exists request_timeout_seconds,
  drop column if exists max_retries, drop column if exists context_tokens, drop column if exists server_info, drop column if exists last_online_at;
drop function if exists public.ai_os_inference_endpoint_ok(text);
alter table public.ai_os_usage drop column if exists queue_ms, drop column if exists duration_ms, drop column if exists load_ms,
  drop column if exists first_token_ms, drop column if exists tokens_per_second;
alter table public.ai_os_agent_hosts drop constraint if exists ai_os_agent_hosts_kind_check;
alter table public.ai_os_agent_hosts add constraint ai_os_agent_hosts_kind_check check (kind in ('agent_host','edge'));
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_runtime_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_runtime_check check (runtime in ('claude_code','codex','gemini','cursor','copilot','opencode','openai_api'));
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_sealed_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_sealed_check check (
  (auth_method = 'browser' and sealed_credential is null) or (auth_method <> 'browser' and (sealed_credential is not null or status = 'signed_out')));
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_auth_method_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_auth_method_check check (auth_method in ('browser','api_key','setup_token','auth_json','github_token'));
alter table public.ai_control_agent_registry drop constraint if exists ai_control_agent_registry_provider_check;
alter table public.ai_control_agent_registry add constraint ai_control_agent_registry_provider_check
  check (provider in ('Claude Code','Codex','Gemini','Cursor','GitHub Copilot','OpenCode','OpenAI API','CRM Native','Custom'));
create or replace function public.ai_os_runtime_provider(p_runtime text)
returns text language sql immutable set search_path = '' as $$
  select case p_runtime
    when 'claude_code' then 'Claude Code' when 'codex' then 'Codex' when 'gemini' then 'Gemini'
    when 'cursor' then 'Cursor' when 'copilot' then 'GitHub Copilot' when 'opencode' then 'OpenCode'
    when 'openai_api' then 'OpenAI API' end;
$$;
commit;
