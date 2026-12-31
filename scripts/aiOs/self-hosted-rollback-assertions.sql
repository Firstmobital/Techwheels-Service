-- After the rollback: nothing of the feature is left and other employees are untouched.
\set ON_ERROR_STOP 1
do $$ begin
  if exists (select 1 from information_schema.columns where table_name in ('ai_os_provider_accounts','ai_os_usage') and column_name in ('endpoint_url','server_info','queue_ms')) then raise exception 'columns left'; end if;
  if exists (select 1 from public.ai_os_provider_accounts where runtime = 'self_hosted') or exists (select 1 from public.ai_os_agent_hosts where kind = 'inference') then raise exception 'rows left'; end if;
  if not exists (select 1 from public.ai_control_agent_registry where name = 'Local test' and archived and status = 'paused' and provider = 'Custom') then raise exception 'local employee not retired'; end if;
  if not exists (select 1 from public.ai_control_agent_registry where name = 'Cloud' and not archived and provider = 'Claude Code') then raise exception 'cloud employee changed'; end if;
  if public.ai_os_runtime_provider('openai_api') <> 'OpenAI API' then raise exception 'provider names broken'; end if;
end $$;
delete from public.ai_control_agent_registry where name in ('Local test','Cloud');
