-- Self-hosted inference servers (Ollama, vLLM and compatible) as an AI OS
-- provider: "Self-Hosted AI / Ollama". A server is a row in the existing
-- ai_os_provider_accounts, so sealed keys, Check / Test, default account,
-- installed models and usage per account all work as they do for the others.
-- Employees on it run in the existing self_hosted environment, which only the
-- long-running server on Oracle serves (it alone can reach the private AI
-- gateway). Additive: no existing account, employee or function body changes,
-- except two small vocabulary functions/constraints that gain one entry.
-- Same file in TECHWHEELS-WEB and Techwheels-Service. Rollback alongside.

-- ── Vocabulary ───────────────────────────────────────────────────────────────
alter table public.ai_os_agent_hosts drop constraint if exists ai_os_agent_hosts_kind_check;
alter table public.ai_os_agent_hosts add constraint ai_os_agent_hosts_kind_check check (kind in ('agent_host','edge','inference'));

alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_runtime_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_runtime_check
  check (runtime in ('claude_code','codex','gemini','cursor','copilot','opencode','openai_api','self_hosted'));
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_auth_method_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_auth_method_check
  check (auth_method in ('browser','api_key','setup_token','auth_json','github_token','none'));
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_sealed_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_sealed_check check (
  (auth_method in ('browser','none') and sealed_credential is null)
  or (auth_method not in ('browser','none') and (sealed_credential is not null or status = 'signed_out')));

alter table public.ai_control_agent_registry drop constraint if exists ai_control_agent_registry_provider_check;
alter table public.ai_control_agent_registry add constraint ai_control_agent_registry_provider_check
  check (provider in ('Claude Code','Codex','Gemini','Cursor','GitHub Copilot','OpenCode','OpenAI API','Self-Hosted AI / Ollama','CRM Native','Custom'));

create or replace function public.ai_os_runtime_provider(p_runtime text)
returns text language sql immutable set search_path = '' as $$
  select case p_runtime
    when 'claude_code' then 'Claude Code' when 'codex' then 'Codex' when 'gemini' then 'Gemini'
    when 'cursor' then 'Cursor' when 'copilot' then 'GitHub Copilot' when 'opencode' then 'OpenCode'
    when 'openai_api' then 'OpenAI API' when 'self_hosted' then 'Self-Hosted AI / Ollama' end;
$$;

-- ── The server's own settings ────────────────────────────────────────────────
-- A private IPv4 address and port, nothing else. The gateway on Oracle checks
-- again, and allows only the WireGuard network.
create or replace function public.ai_os_inference_endpoint_ok(p text)
returns boolean language plpgsql immutable set search_path = '' as $$
declare m text[]; a int; b int; c int; d int; port int;
begin
  m := regexp_match(coalesce(p, ''), '^http://(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{4,5})$');
  if m is null then return false; end if;
  a := m[1]; b := m[2]; c := m[3]; d := m[4]; port := m[5];
  return greatest(a, b, c, d) <= 255 and port between 1024 and 65535
     and (a = 10 or (a = 172 and b between 16 and 31) or (a = 192 and b = 168));
end; $$;

alter table public.ai_os_provider_accounts
  add column if not exists endpoint_url text,
  add column if not exists server_kind text,
  add column if not exists max_concurrency integer,
  add column if not exists request_timeout_seconds integer,
  add column if not exists max_retries integer,
  add column if not exists context_tokens integer,
  add column if not exists server_info jsonb not null default '{}'::jsonb,
  add column if not exists last_online_at timestamptz;
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_inference_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_inference_check check (
  case when runtime = 'self_hosted' then
    endpoint_url is not null and public.ai_os_inference_endpoint_ok(endpoint_url)
    and server_kind is not null and server_kind in ('ollama','vllm','openai_compatible')
    and max_concurrency is not null and max_concurrency between 1 and 64
    and request_timeout_seconds is not null and request_timeout_seconds between 10 and 3600
    and max_retries is not null and max_retries between 0 and 5
    and context_tokens is not null and context_tokens between 2048 and 1048576
    and auth_method in ('none','api_key')
  else endpoint_url is null and server_kind is null and auth_method <> 'none' end);
create unique index if not exists ai_os_provider_accounts_endpoint_idx on public.ai_os_provider_accounts(endpoint_url) where endpoint_url is not null;
grant select (endpoint_url, server_kind, max_concurrency, request_timeout_seconds, max_retries, context_tokens, server_info, last_online_at)
  on public.ai_os_provider_accounts to authenticated;

-- Add a server or change its settings (approve right).
create or replace function public.ai_os_inference_server_save(p_id uuid, p_config jsonb, p_sealed jsonb default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  c_host constant text := 'oracle-inference';
  v public.ai_os_provider_accounts; v_host public.ai_os_agent_hosts; v_new boolean; k text;
  v_label text; v_url text; v_kind text; v_clear boolean; v_info jsonb;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_id is null or p_config is null or jsonb_typeof(p_config) <> 'object' then raise exception 'A server id and settings are required' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_config) loop
    if k not in ('label','endpoint_url','server_kind','max_concurrency','request_timeout_seconds','max_retries','context_tokens','capabilities','clear_key') then
      raise exception 'Unknown server setting: %', k using errcode = '22023';
    end if;
  end loop;
  select * into v_host from public.ai_os_agent_hosts where id = c_host and kind = 'inference';
  if v_host.id is null or v_host.key_id is null then raise exception 'The Oracle inference gateway has not reported in yet' using errcode = '55000'; end if;
  select * into v from public.ai_os_provider_accounts where id = p_id for update;
  v_new := v.id is null;
  if not v_new and v.runtime <> 'self_hosted' then raise exception 'That is not a self-hosted server' using errcode = '22023'; end if;
  v_label := coalesce(nullif(btrim(p_config->>'label'), ''), v.label);
  v_url := regexp_replace(coalesce(nullif(btrim(p_config->>'endpoint_url'), ''), v.endpoint_url), '/+$', '');
  v_kind := coalesce(p_config->>'server_kind', v.server_kind, 'ollama');
  v_clear := coalesce((p_config->>'clear_key')::boolean, false);
  if v_label is null then raise exception 'Give the server a name' using errcode = '22023'; end if;
  if not public.ai_os_inference_endpoint_ok(v_url) then
    raise exception 'The address must look like http://10.77.0.2:11434 (a private address and port)' using errcode = '22023';
  end if;
  if exists (select 1 from public.ai_os_provider_accounts a where a.endpoint_url = v_url and a.id <> p_id) then
    raise exception 'A server with this address already exists' using errcode = '23505';
  end if;
  if p_sealed is not null and (not public.ai_os_is_sealed(p_sealed) or p_sealed->>'key_id' <> v_host.key_id) then
    raise exception 'The key must be sealed for the Oracle inference gateway; reload and try again' using errcode = '22023';
  end if;
  -- A saved key is only ever sent to the address it was entered for.
  if not v_new and v.sealed_credential is not null and v_url <> v.endpoint_url and p_sealed is null and not v_clear then
    raise exception 'Enter the key again (or remove it) when you change the address' using errcode = '22023';
  end if;
  v_info := coalesce(v.server_info, '{}'::jsonb);
  if p_config ? 'capabilities' then
    if jsonb_typeof(p_config->'capabilities') <> 'object' then raise exception 'capabilities must be an object' using errcode = '22023'; end if;
    v_info := v_info || jsonb_build_object('capabilities', p_config->'capabilities');
  end if;
  if v_new then
    insert into public.ai_os_provider_accounts(id, runtime, label, host_id, auth_method, sealed_credential, credential_revision, status, is_default,
        endpoint_url, server_kind, max_concurrency, request_timeout_seconds, max_retries, context_tokens, server_info)
    values (p_id, 'self_hosted', v_label, c_host, case when p_sealed is null then 'none' else 'api_key' end, p_sealed, case when p_sealed is null then 0 else 1 end, 'pending',
        not exists (select 1 from public.ai_os_provider_accounts a where a.runtime = 'self_hosted' and a.host_id = c_host and a.is_default),
        v_url, v_kind, coalesce((p_config->>'max_concurrency')::int, 1), coalesce((p_config->>'request_timeout_seconds')::int, 300),
        coalesce((p_config->>'max_retries')::int, 1), coalesce((p_config->>'context_tokens')::int, 8192), v_info)
    returning * into v;
  else
    update public.ai_os_provider_accounts set
        label = v_label, endpoint_url = v_url, server_kind = v_kind, server_info = v_info,
        max_concurrency = coalesce((p_config->>'max_concurrency')::int, max_concurrency),
        request_timeout_seconds = coalesce((p_config->>'request_timeout_seconds')::int, request_timeout_seconds),
        max_retries = coalesce((p_config->>'max_retries')::int, max_retries),
        context_tokens = coalesce((p_config->>'context_tokens')::int, context_tokens),
        auth_method = case when p_sealed is not null then 'api_key' when v_clear or sealed_credential is null then 'none' else auth_method end,
        sealed_credential = case when p_sealed is not null then p_sealed when v_clear then null else sealed_credential end,
        credential_revision = credential_revision + case when p_sealed is not null or v_clear then 1 else 0 end,
        status = 'pending', status_detail = null
     where id = p_id returning * into v;
  end if;
  perform public.ai_os_log('human', 'inference_server.' || case when v_new then 'created' else 'updated' end, 'provider_account', p_id::text,
    format('Self-hosted server "%s" %s (%s, %s at a time)', v.label, case when v_new then 'added' else 'changed' end, v.endpoint_url, v.max_concurrency));
  return public.ai_os_provider_queue_op(v, 'check');
end; $$;
revoke all on function public.ai_os_inference_server_save(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.ai_os_inference_server_save(uuid, jsonb, jsonb) to authenticated;

-- ── Employees ────────────────────────────────────────────────────────────────
-- Keeps provider and environment together whichever way an employee is saved.
-- Named to run after ai_os_agent_route.
create or replace function public.ai_os_agent_self_hosted()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_runtime text;
begin
  if new.provider = 'Self-Hosted AI / Ollama' then
    new.execution_environment := 'self_hosted';
    if new.provider_account_id is not null then
      select runtime into v_runtime from public.ai_os_provider_accounts where id = new.provider_account_id;
      if v_runtime is distinct from 'self_hosted' then new.provider_account_id := null; end if;
    end if;
  elsif tg_op = 'UPDATE' and old.provider = 'Self-Hosted AI / Ollama' and new.execution_environment = 'self_hosted' then
    new.execution_environment := 'techwheels_runner';
  end if;
  return new;
end; $$;
revoke all on function public.ai_os_agent_self_hosted() from public, anon, authenticated;
drop trigger if exists ai_os_agent_self_hosted on public.ai_control_agent_registry;
create trigger ai_os_agent_self_hosted before insert or update of provider, provider_account_id, execution_environment
  on public.ai_control_agent_registry for each row execute function public.ai_os_agent_self_hosted();

-- ── Performance ──────────────────────────────────────────────────────────────
alter table public.ai_os_usage
  add column if not exists queue_ms integer, add column if not exists duration_ms integer, add column if not exists load_ms integer,
  add column if not exists first_token_ms integer, add column if not exists tokens_per_second numeric(8,1);

create or replace view public.ai_os_inference_performance with (security_invoker = true) as
  select u.provider_account_id as account_id, u.model, count(*)::integer as calls,
         sum(u.input_tokens)::bigint as input_tokens, sum(u.output_tokens)::bigint as output_tokens,
         round(avg(u.duration_ms))::integer as avg_ms,
         round(percentile_cont(0.95) within group (order by u.duration_ms))::integer as p95_ms,
         round(avg(u.first_token_ms))::integer as avg_first_token_ms,
         round(avg(u.queue_ms))::integer as avg_queue_ms, max(u.queue_ms) as max_queue_ms,
         round(avg(u.tokens_per_second), 1) as avg_tokens_per_second, max(u.created_at) as last_used_at
  from public.ai_os_usage u
  where u.duration_ms is not null and u.provider_account_id is not null and u.created_at >= now() - interval '7 days'
  group by 1, 2;
revoke all on public.ai_os_inference_performance from public, anon;
grant select on public.ai_os_inference_performance to authenticated;
