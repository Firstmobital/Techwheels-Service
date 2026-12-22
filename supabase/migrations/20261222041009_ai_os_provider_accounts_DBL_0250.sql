-- Techwheels AI OS: AI provider accounts.
--
-- Agents can now run on the official coding-agent CLIs (Claude Code, Codex,
-- Gemini CLI, Cursor, GitHub Copilot, OpenCode) signed in with a person's own
-- provider account, or with an API key, on an AI OS agent host.
--
--   ai_os_agent_hosts        machines that run agents: AI OS agent hosts (with
--                            the CLIs) and the serverless runner ('edge', API
--                            keys only). Each publishes an ECDH P-256 public key.
--   ai_os_provider_accounts  one row per signed-in account or key. Several per
--                            provider are allowed; each lives in its own
--                            isolated home on its host. A pasted credential is
--                            stored only as ciphertext sealed in the browser to
--                            the host's key (src/lib/aiOs/seal.js): the database
--                            cannot read it. Account sign-ins are kept on the host.
--   ai_os_provider_ops       work for a host: sign in, apply a credential, check,
--                            test, log out. A sign-in relays the CLI's page link,
--                            device code and the code pasted back (sealed).
--
-- These credentials are AI OS's own: nothing here reads the CRM's existing
-- AI keys (ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY edge secrets).
-- Every change needs the 'approve' right on admin.ai-control-centre.

-- ─────────────────────────────────────────────────────────────────────────────
-- Hosts
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_agent_hosts (
  id text primary key check (id ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  name text not null default '' check (char_length(name) <= 80),
  kind text not null check (kind in ('agent_host','edge')),
  public_key jsonb check (public_key is null or (jsonb_typeof(public_key) = 'object'
    and public_key->>'kty' = 'EC' and public_key->>'crv' = 'P-256'
    and char_length(coalesce(public_key->>'x','')) between 40 and 50
    and char_length(coalesce(public_key->>'y','')) between 40 and 50
    and not (public_key ? 'd'))),
  key_id text check (key_id is null or key_id ~ '^[0-9a-f]{16}$'),
  runtimes jsonb not null default '{}'::jsonb check (jsonb_typeof(runtimes) = 'object'),
  version text check (char_length(version) <= 40),
  status text not null default 'online' check (status in ('online','offline')),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────────────────────
-- Accounts
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_is_sealed(p jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select p is not null and jsonb_typeof(p) = 'object'
     and p->>'v' = '1' and p->>'alg' = 'ECDH-P256-HKDF-SHA256-A256GCM'
     and coalesce(p->>'key_id','') ~ '^[0-9a-f]{16}$'
     and jsonb_typeof(p->'ephemeral_key') = 'string' and char_length(p->>'ephemeral_key') between 80 and 100
     and jsonb_typeof(p->'nonce') = 'string' and char_length(p->>'nonce') = 16
     and jsonb_typeof(p->'ciphertext') = 'string' and char_length(p->>'ciphertext') between 24 and 24000
     and (select count(*) from jsonb_object_keys(p)) = 6;
$$;

create table if not exists public.ai_os_provider_accounts (
  id uuid primary key,
  runtime text not null check (runtime in ('claude_code','codex','gemini','cursor','copilot','opencode')),
  label text not null check (char_length(btrim(label)) between 1 and 80),
  host_id text not null references public.ai_os_agent_hosts(id) on delete cascade,
  auth_method text not null check (auth_method in ('browser','api_key','setup_token','auth_json','github_token')),
  status text not null default 'pending'
    check (status in ('pending','signing_in','signed_in','unconfirmed','needs_sign_in','expired','failed','signed_out')),
  status_detail text check (char_length(status_detail) <= 300),
  identity text check (char_length(identity) <= 200),
  sealed_credential jsonb check (sealed_credential is null or public.ai_os_is_sealed(sealed_credential)),
  credential_revision integer not null default 0,
  is_default boolean not null default false,
  last_checked_at timestamptz,
  last_signed_in_at timestamptz,
  last_test_at timestamptz,
  last_test_ok boolean,
  last_test_detail text check (char_length(last_test_detail) <= 300),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A pasted credential is always sealed; an account sign-in never is (it stays on its host).
  constraint ai_os_provider_accounts_sealed_check check (
    (auth_method = 'browser' and sealed_credential is null)
    or (auth_method <> 'browser' and (sealed_credential is not null or status = 'signed_out')))
);
create index if not exists ai_os_provider_accounts_host_idx on public.ai_os_provider_accounts(host_id);
create unique index if not exists ai_os_provider_accounts_one_default
  on public.ai_os_provider_accounts(runtime, host_id) where is_default;

drop trigger if exists ai_os_provider_accounts_touch on public.ai_os_provider_accounts;
create trigger ai_os_provider_accounts_touch before update on public.ai_os_provider_accounts
  for each row execute function public.ai_os_touch();

-- ─────────────────────────────────────────────────────────────────────────────
-- Host operations
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_provider_ops (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.ai_os_provider_accounts(id) on delete cascade,
  host_id text not null references public.ai_os_agent_hosts(id) on delete cascade,
  kind text not null check (kind in ('sign_in','apply','check','test','logout')),
  status text not null default 'pending'
    check (status in ('pending','running','awaiting_user','succeeded','failed','cancelled','expired')),
  message text check (char_length(message) <= 300),
  url text check (url is null or (char_length(url) <= 4000 and url ~ '^https://')),
  user_code text check (char_length(user_code) <= 40),
  needs_code boolean not null default false,
  code_sealed jsonb check (code_sealed is null or public.ai_os_is_sealed(code_sealed)),
  code_taken boolean not null default false,
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  error text check (char_length(error) <= 600),
  requested_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  expires_at timestamptz not null default now() + interval '15 minutes'
);
create index if not exists ai_os_provider_ops_host_open_idx on public.ai_os_provider_ops(host_id, created_at)
  where status in ('pending','running','awaiting_user');
create index if not exists ai_os_provider_ops_account_idx on public.ai_os_provider_ops(account_id, created_at desc);

drop trigger if exists ai_os_provider_ops_touch on public.ai_os_provider_ops;
create trigger ai_os_provider_ops_touch before update on public.ai_os_provider_ops
  for each row execute function public.ai_os_touch();

-- ─────────────────────────────────────────────────────────────────────────────
-- Agents: bind to an account; new providers and the agent_host environment
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.ai_control_agent_registry
  add column if not exists provider_account_id uuid references public.ai_os_provider_accounts(id) on delete set null;

alter table public.ai_control_agent_registry
  drop constraint if exists ai_control_agent_registry_provider_check,
  drop constraint if exists ai_control_agent_registry_execution_environment_check;
alter table public.ai_control_agent_registry
  add constraint ai_control_agent_registry_provider_check
    check (provider in ('Claude Code','Codex','Gemini','Cursor','GitHub Copilot','OpenCode','CRM Native','Custom')),
  add constraint ai_control_agent_registry_execution_environment_check
    check (execution_environment in ('techwheels_runner','switch','self_hosted','crm_native','agent_host'));

-- ─────────────────────────────────────────────────────────────────────────────
-- Access: read with 'view' (ops with 'approve': they carry sign-in links and
-- codes). Sealed columns are never readable by users. Writes: RPCs only.
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.ai_os_agent_hosts enable row level security;
alter table public.ai_os_provider_accounts enable row level security;
alter table public.ai_os_provider_ops enable row level security;
revoke all on public.ai_os_agent_hosts, public.ai_os_provider_accounts, public.ai_os_provider_ops from public, anon, authenticated;

grant select on public.ai_os_agent_hosts to authenticated;
grant select (id, runtime, label, host_id, auth_method, status, status_detail, identity, credential_revision, is_default,
              last_checked_at, last_signed_in_at, last_test_at, last_test_ok, last_test_detail, created_by, created_at, updated_at)
  on public.ai_os_provider_accounts to authenticated;
grant select (id, account_id, host_id, kind, status, message, url, user_code, needs_code, code_taken, result, error,
              requested_by, created_at, updated_at, claimed_at, finished_at, expires_at)
  on public.ai_os_provider_ops to authenticated;

drop policy if exists ai_os_agent_hosts_read on public.ai_os_agent_hosts;
create policy ai_os_agent_hosts_read on public.ai_os_agent_hosts for select to authenticated
  using ((select public.ai_os_allowed('view')));
drop policy if exists ai_os_provider_accounts_read on public.ai_os_provider_accounts;
create policy ai_os_provider_accounts_read on public.ai_os_provider_accounts for select to authenticated
  using ((select public.ai_os_allowed('view')));
drop policy if exists ai_os_provider_ops_read on public.ai_os_provider_ops;
create policy ai_os_provider_ops_read on public.ai_os_provider_ops for select to authenticated
  using ((select public.ai_os_allowed('approve')));

-- ─────────────────────────────────────────────────────────────────────────────
-- Helpers
-- ─────────────────────────────────────────────────────────────────────────────
-- Methods each runtime offers, by host kind (keep in step with providerCatalog.js).
create or replace function public.ai_os_runtime_method_ok(p_runtime text, p_method text, p_host_kind text)
returns boolean language sql immutable set search_path = '' as $$
  select case
    when p_host_kind = 'edge' then p_method = 'api_key' and p_runtime in ('claude_code','codex','gemini')
    else (p_runtime, p_method) in (
      ('claude_code','browser'), ('claude_code','setup_token'), ('claude_code','api_key'),
      ('codex','browser'), ('codex','auth_json'), ('codex','api_key'),
      ('gemini','browser'), ('gemini','api_key'),
      ('cursor','browser'), ('cursor','api_key'),
      ('copilot','browser'), ('copilot','github_token'),
      ('opencode','browser'), ('opencode','api_key'), ('opencode','auth_json'))
  end;
$$;

create or replace function public.ai_os_runtime_provider(p_runtime text)
returns text language sql immutable set search_path = '' as $$
  select case p_runtime
    when 'claude_code' then 'Claude Code' when 'codex' then 'Codex' when 'gemini' then 'Gemini'
    when 'cursor' then 'Cursor' when 'copilot' then 'GitHub Copilot' when 'opencode' then 'OpenCode' end;
$$;

-- Queue work for a host; the serverless runner is woken so it does not wait for the next minute.
create or replace function public.ai_os_provider_queue_op(p_account public.ai_os_provider_accounts, p_kind text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_kind text;
begin
  update public.ai_os_provider_ops set status = 'cancelled', message = 'Replaced by a newer request', finished_at = now()
   where account_id = p_account.id and status in ('pending','running','awaiting_user')
     and (kind = p_kind or (p_kind in ('sign_in','apply','logout') and kind in ('sign_in','apply','logout')));
  insert into public.ai_os_provider_ops(account_id, host_id, kind,
                                         expires_at)
  values (p_account.id, p_account.host_id, p_kind,
          now() + case when p_kind = 'sign_in' then interval '15 minutes' else interval '10 minutes' end)
  returning id into v_id;
  select h.kind into v_kind from public.ai_os_agent_hosts h where h.id = p_account.host_id;
  if v_kind = 'edge' then
    begin perform public.ai_os_kick_runner('provider', true); exception when others then null; end;
  end if;
  return v_id;
end; $$;
revoke all on function public.ai_os_provider_queue_op(public.ai_os_provider_accounts, text) from public, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- Human-facing RPCs (approve right)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_provider_account_create(
  p_id uuid, p_runtime text, p_label text, p_host text, p_method text, p_sealed jsonb default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_host public.ai_os_agent_hosts; v_acct public.ai_os_provider_accounts;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_id is null then raise exception 'An account id is required' using errcode = '22023'; end if;
  select * into v_host from public.ai_os_agent_hosts where id = p_host;
  if v_host.id is null then raise exception 'Unknown host' using errcode = 'P0002'; end if;
  if v_host.public_key is null or v_host.key_id is null then raise exception 'That host has not published its key yet' using errcode = '55000'; end if;
  if not public.ai_os_runtime_method_ok(p_runtime, p_method, v_host.kind) then
    raise exception '% cannot use % on this host', coalesce(public.ai_os_runtime_provider(p_runtime), p_runtime), p_method using errcode = '22023';
  end if;
  if p_method = 'browser' then
    if p_sealed is not null then raise exception 'An account sign-in takes no pasted credential' using errcode = '22023'; end if;
  else
    if not public.ai_os_is_sealed(p_sealed) then raise exception 'The credential must be sealed for the host' using errcode = '22023'; end if;
    if p_sealed->>'key_id' <> v_host.key_id then raise exception 'The credential was sealed for a different host key; reload and try again' using errcode = '22023'; end if;
  end if;
  insert into public.ai_os_provider_accounts(id, runtime, label, host_id, auth_method, sealed_credential, credential_revision, status, is_default)
  values (p_id, p_runtime, btrim(p_label), p_host, p_method, p_sealed, case when p_sealed is null then 0 else 1 end,
          case when p_method = 'browser' then 'signing_in' else 'pending' end,
          not exists (select 1 from public.ai_os_provider_accounts a where a.runtime = p_runtime and a.host_id = p_host and a.is_default))
  returning * into v_acct;
  perform public.ai_os_provider_queue_op(v_acct, case when p_method = 'browser' then 'sign_in' else 'apply' end);
  perform public.ai_os_log('human','provider_account.created','provider_account', p_id::text,
    format('%s account "%s" added (%s)', public.ai_os_runtime_provider(p_runtime), btrim(p_label), p_method));
  return p_id;
end; $$;

create or replace function public.ai_os_provider_account_update(p_id uuid, p_label text default null, p_is_default boolean default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_provider_accounts;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v from public.ai_os_provider_accounts where id = p_id for update;
  if v.id is null then raise exception 'Account not found' using errcode = 'P0002'; end if;
  if p_is_default then
    update public.ai_os_provider_accounts set is_default = false where runtime = v.runtime and host_id = v.host_id and is_default and id <> p_id;
  end if;
  update public.ai_os_provider_accounts
     set label = coalesce(nullif(btrim(p_label), ''), label),
         is_default = coalesce(p_is_default, is_default)
   where id = p_id;
  perform public.ai_os_log('human','provider_account.updated','provider_account', p_id::text, format('Account "%s" updated', coalesce(nullif(btrim(p_label), ''), v.label)));
end; $$;

-- Reauthenticate with a new pasted credential (sealed to the same host).
create or replace function public.ai_os_provider_account_set_credential(p_id uuid, p_sealed jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_provider_accounts; v_key text;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v from public.ai_os_provider_accounts where id = p_id for update;
  if v.id is null then raise exception 'Account not found' using errcode = 'P0002'; end if;
  if v.auth_method = 'browser' then raise exception 'This account signs in with its provider account: use Sign in again' using errcode = '22023'; end if;
  select key_id into v_key from public.ai_os_agent_hosts where id = v.host_id;
  if not public.ai_os_is_sealed(p_sealed) or p_sealed->>'key_id' <> v_key then
    raise exception 'The credential must be sealed for this account''s host' using errcode = '22023';
  end if;
  update public.ai_os_provider_accounts
     set sealed_credential = p_sealed, credential_revision = credential_revision + 1, status = 'pending', status_detail = null
   where id = p_id returning * into v;
  perform public.ai_os_log('human','provider_account.credential_replaced','provider_account', p_id::text, format('New credential for "%s"', v.label));
  return public.ai_os_provider_queue_op(v, 'apply');
end; $$;

-- Sign in (again), check the sign-in, test it with a real request, or log out.
create or replace function public.ai_os_provider_account_op(p_id uuid, p_kind text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_provider_accounts;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_kind not in ('sign_in','check','test','logout') then raise exception 'Unknown action' using errcode = '22023'; end if;
  select * into v from public.ai_os_provider_accounts where id = p_id for update;
  if v.id is null then raise exception 'Account not found' using errcode = 'P0002'; end if;
  if p_kind = 'sign_in' and v.auth_method <> 'browser' then
    raise exception 'This account uses a pasted credential: replace it instead' using errcode = '22023';
  end if;
  if p_kind = 'sign_in' then update public.ai_os_provider_accounts set status = 'signing_in', status_detail = null where id = p_id; end if;
  perform public.ai_os_log('human','provider_account.' || p_kind,'provider_account', p_id::text, format('%s requested for "%s"', initcap(replace(p_kind,'_',' ')), v.label));
  return public.ai_os_provider_queue_op(v, p_kind);
end; $$;

-- The code the provider's page showed, sealed for the host, for a sign-in waiting on it.
create or replace function public.ai_os_provider_op_send_code(p_op uuid, p_sealed jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_provider_ops; v_key text;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v from public.ai_os_provider_ops where id = p_op for update;
  if v.id is null then raise exception 'Sign-in not found' using errcode = 'P0002'; end if;
  if v.kind <> 'sign_in' or v.status <> 'awaiting_user' or v.expires_at < now() then raise exception 'This sign-in is no longer waiting for a code' using errcode = '55000'; end if;
  if not v.needs_code then raise exception 'This sign-in does not take a code here' using errcode = '22023'; end if;
  if v.code_sealed is not null then raise exception 'A code was already sent for this sign-in' using errcode = '55000'; end if;
  select key_id into v_key from public.ai_os_agent_hosts where id = v.host_id;
  if not public.ai_os_is_sealed(p_sealed) or p_sealed->>'key_id' <> v_key then raise exception 'The code must be sealed for the host' using errcode = '22023'; end if;
  update public.ai_os_provider_ops set code_sealed = p_sealed, message = 'Checking the code' where id = p_op;
end; $$;

create or replace function public.ai_os_provider_op_cancel(p_op uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  update public.ai_os_provider_ops set status = 'cancelled', message = 'Cancelled', finished_at = now()
   where id = p_op and status in ('pending','running','awaiting_user');
  update public.ai_os_provider_accounts a set status = case when a.last_signed_in_at is null then 'needs_sign_in' else a.status end
    from public.ai_os_provider_ops o where o.id = p_op and a.id = o.account_id and o.kind = 'sign_in' and a.status = 'signing_in';
end; $$;

-- Remove an account. Agents using it are unbound; the host logs the CLI out and
-- deletes the account's home when it next sees the account is gone.
create or replace function public.ai_os_provider_account_remove(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_provider_accounts;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v from public.ai_os_provider_accounts where id = p_id for update;
  if v.id is null then return; end if;
  update public.ai_control_agent_registry
     set provider_account_id = null,
         execution_environment = case when execution_environment = 'agent_host' then 'techwheels_runner' else execution_environment end,
         status = case when execution_environment = 'agent_host' then 'paused' else status end,
         status_detail = case when execution_environment = 'agent_host' then 'Its AI provider account was removed' else status_detail end
   where provider_account_id = p_id;
  delete from public.ai_os_provider_accounts where id = p_id;
  perform public.ai_os_log('human','provider_account.removed','provider_account', p_id::text, format('Account "%s" removed', v.label));
end; $$;

-- Run an agent on an account (or, with null, back on the serverless runner's default).
create or replace function public.ai_os_bind_agent_account(p_agent uuid, p_account uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_provider_accounts; v_kind text; v_agent public.ai_control_agent_registry;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v_agent from public.ai_control_agent_registry where id = p_agent for update;
  if v_agent.id is null then raise exception 'Agent not found' using errcode = 'P0002'; end if;
  if v_agent.provider = 'CRM Native' or v_agent.execution_environment = 'crm_native' then
    raise exception 'CRM Native agents run inside the database and use no AI provider' using errcode = '22023';
  end if;
  if p_account is null then
    update public.ai_control_agent_registry
       set provider_account_id = null,
           execution_environment = case when execution_environment = 'agent_host' then 'techwheels_runner' else execution_environment end
     where id = p_agent;
    perform public.ai_os_log('human','agent.account_unbound','agent', p_agent::text, format('"%s" no longer uses a specific provider account', v_agent.name), '{}'::jsonb, p_agent);
    return;
  end if;
  select * into v from public.ai_os_provider_accounts where id = p_account;
  if v.id is null then raise exception 'Account not found' using errcode = 'P0002'; end if;
  select kind into v_kind from public.ai_os_agent_hosts where id = v.host_id;
  update public.ai_control_agent_registry
     set provider_account_id = v.id,
         provider = public.ai_os_runtime_provider(v.runtime),
         execution_environment = case when v_kind = 'edge' then 'techwheels_runner' else 'agent_host' end
   where id = p_agent;
  perform public.ai_os_log('human','agent.account_bound','agent', p_agent::text,
    format('"%s" now runs on %s account "%s"', v_agent.name, public.ai_os_runtime_provider(v.runtime), v.label), '{}'::jsonb, p_agent);
end; $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.ai_os_provider_account_create(uuid,text,text,text,text,jsonb)',
    'public.ai_os_provider_account_update(uuid,text,boolean)',
    'public.ai_os_provider_account_set_credential(uuid,jsonb)',
    'public.ai_os_provider_account_op(uuid,text)',
    'public.ai_os_provider_op_send_code(uuid,jsonb)',
    'public.ai_os_provider_op_cancel(uuid)',
    'public.ai_os_provider_account_remove(uuid)',
    'public.ai_os_bind_agent_account(uuid,uuid)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Host-facing RPCs (service role only)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_host_claim_ops(p_host text, p_limit integer default 4)
returns setof public.ai_os_provider_ops language plpgsql security definer set search_path = '' as $$
begin
  update public.ai_os_provider_ops set status = 'expired', message = 'Not picked up in time: is the host running?', finished_at = now()
   where host_id = p_host and status = 'pending' and expires_at < now();
  update public.ai_os_provider_accounts a set status = 'needs_sign_in', status_detail = 'The sign-in was not finished in time'
   where a.host_id = p_host and a.status = 'signing_in'
     and not exists (select 1 from public.ai_os_provider_ops o where o.account_id = a.id and o.kind = 'sign_in' and o.status in ('pending','running','awaiting_user'));
  return query
  update public.ai_os_provider_ops o set status = 'running', claimed_at = now(), message = coalesce(o.message, 'Started')
   where o.id in (select q.id from public.ai_os_provider_ops q
                   where q.host_id = p_host and q.status = 'pending' and q.expires_at >= now()
                   order by q.created_at for update skip locked
                   limit greatest(1, least(coalesce(p_limit, 4), 20)))
  returning o.*;
end; $$;
revoke all on function public.ai_os_host_claim_ops(text, integer) from public, anon, authenticated;
grant execute on function public.ai_os_host_claim_ops(text, integer) to service_role;

-- The serverless runner's private host key, kept in Vault. Created once, by the runner.
create or replace function public.ai_os_edge_host_key(p_new_private_jwk text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1' into v using 'ai_os_edge_host_key';
  if v is not null or p_new_private_jwk is null then return v; end if;
  begin
    perform vault.create_secret(p_new_private_jwk, 'ai_os_edge_host_key', 'AI OS serverless runner: private key that opens AI provider credentials sealed for it');
  exception when unique_violation then null;
  end;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1' into v using 'ai_os_edge_host_key';
  return v;
end; $$;
revoke all on function public.ai_os_edge_host_key(text) from public, anon, authenticated;
grant execute on function public.ai_os_edge_host_key(text) to service_role;

-- Task claiming: an agent_host agent is claimed only by the host holding its account.
create or replace function public.ai_os_runner_claim_tasks(p_runner text, p_environments text[], p_limit integer, p_host text)
returns setof public.ai_os_tasks language plpgsql security definer set search_path = '' as $$
begin
  if not (select s.execution_enabled from public.ai_os_settings s where s.id = 1) then return; end if;
  return query
  update public.ai_os_tasks t
     set status = 'running', runner_id = p_runner, claimed_at = now(),
         started_at = coalesce(t.started_at, now()), attempts = t.attempts + 1
   where t.id in (
     select q.id from public.ai_os_tasks q
     join public.ai_control_agent_registry a on a.id = q.agent_id
     where q.status = 'queued'
       and (q.not_before is null or q.not_before <= now())
       and not a.archived and a.status <> 'paused'
       and a.execution_environment = any(p_environments)
       and (a.execution_environment <> 'agent_host'
            or exists (select 1 from public.ai_os_provider_accounts pa
                        where pa.host_id = p_host
                          and (pa.id = a.provider_account_id
                               or (a.provider_account_id is null and pa.status not in ('signed_out','pending')
                                   and public.ai_os_runtime_provider(pa.runtime) = a.provider))))
     order by q.priority desc, q.created_at
     for update of q skip locked
     limit greatest(1, least(coalesce(p_limit,1), 20)))
  returning t.*;
end; $$;
revoke all on function public.ai_os_runner_claim_tasks(text, text[], integer, text) from public, anon, authenticated;
grant execute on function public.ai_os_runner_claim_tasks(text, text[], integer, text) to service_role;

-- The three-argument form (older runners) never claims agent_host work.
create or replace function public.ai_os_runner_claim_tasks(p_runner text, p_environments text[], p_limit integer default 1)
returns setof public.ai_os_tasks language sql security definer set search_path = '' as $$
  select * from public.ai_os_runner_claim_tasks(p_runner, array_remove(p_environments, 'agent_host'), p_limit, null::text);
$$;

-- Tidy: finished operations are kept a week.
create or replace function public.ai_os_provider_ops_prune()
returns integer language sql security definer set search_path = '' as $$
  with d as (delete from public.ai_os_provider_ops where status not in ('pending','running','awaiting_user')
               and created_at < now() - interval '7 days' returning 1)
  select count(*)::integer from d;
$$;
revoke all on function public.ai_os_provider_ops_prune() from public, anon, authenticated;
grant execute on function public.ai_os_provider_ops_prune() to service_role;
