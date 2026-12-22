-- AI OS: persistent browser sessions (live view, human takeover, teaching)
-- and a credential vault for AI employees.
--
-- Credentials: the secret value is stored only in Supabase Vault (encrypted).
-- Staff with the 'approve' right can save or replace it but never read it.
-- Only the service role (the agent host) can read it, for one named agent,
-- and the browser host types it straight into a field on an allowed site:
-- it never reaches the model, the logs or the UI.

-- ---------------------------------------------------------------- credentials
create table if not exists public.ai_os_credentials (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (name ~ '^[a-z0-9][a-z0-9_.-]{1,63}$'),
  label text not null default '',
  username text,
  allowed_hosts text[] not null check (cardinality(allowed_hosts) between 1 and 10),
  agent_ids uuid[] not null default '{}',
  secret_id uuid,
  secret_set boolean not null default false,
  last_used_at timestamptz,
  last_used_by_agent uuid,
  created_by uuid default auth.uid(),
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.ai_os_credentials enable row level security;
drop policy if exists ai_os_credentials_read on public.ai_os_credentials;
create policy ai_os_credentials_read on public.ai_os_credentials for select to authenticated using ((select public.ai_os_allowed('view')));
-- Staff may list credentials but never see the Vault secret id (column grants).
revoke all on public.ai_os_credentials from anon, authenticated;
grant select (id, name, label, username, allowed_hosts, agent_ids, secret_set, last_used_at, last_used_by_agent, created_by, updated_by, created_at, updated_at)
  on public.ai_os_credentials to authenticated;

create or replace function public.ai_os_credential_save(
  p_name text, p_label text, p_username text, p_secret text,
  p_allowed_hosts text[], p_agent_ids uuid[]
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.ai_os_credentials;
  v_hosts text[];
  v_secret uuid;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can manage credentials'; end if;
  if p_name is null or p_name !~ '^[a-z0-9][a-z0-9_.-]{1,63}$' then raise exception 'Name: lowercase letters, digits, dot, dash or underscore (2-64)'; end if;
  select array_agg(distinct lower(trim(h))) into v_hosts from unnest(coalesce(p_allowed_hosts, '{}')) h where trim(h) <> '';
  if v_hosts is null or cardinality(v_hosts) = 0 then raise exception 'Give at least one allowed site (host name)'; end if;
  if exists (select 1 from unnest(v_hosts) h where h !~ '^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$') then
    raise exception 'Allowed sites must be host names such as dms.example.com or *.example.com';
  end if;
  if p_agent_ids is not null and exists (select 1 from unnest(p_agent_ids) a where not exists (select 1 from public.ai_control_agent_registry g where g.id = a)) then
    raise exception 'Unknown agent';
  end if;
  select * into v_row from public.ai_os_credentials where name = p_name for update;
  if v_row.id is null then
    if coalesce(p_secret, '') = '' then raise exception 'Enter the password for a new credential'; end if;
    v_secret := vault.create_secret(p_secret, 'ai_os_cred_' || p_name || '_' || substr(gen_random_uuid()::text, 1, 8), 'AI OS credential ' || p_name);
    insert into public.ai_os_credentials(name, label, username, allowed_hosts, agent_ids, secret_id, secret_set, updated_by)
    values (p_name, coalesce(p_label, ''), nullif(trim(p_username), ''), v_hosts, coalesce(p_agent_ids, '{}'), v_secret, true, auth.uid())
    returning * into v_row;
  else
    if coalesce(p_secret, '') <> '' then
      if v_row.secret_id is null then
        v_secret := vault.create_secret(p_secret, 'ai_os_cred_' || p_name || '_' || substr(gen_random_uuid()::text, 1, 8), 'AI OS credential ' || p_name);
        update public.ai_os_credentials set secret_id = v_secret, secret_set = true where id = v_row.id;
      else
        perform vault.update_secret(v_row.secret_id, p_secret);
      end if;
    end if;
    update public.ai_os_credentials
       set label = coalesce(p_label, label), username = nullif(trim(p_username), ''),
           allowed_hosts = v_hosts, agent_ids = coalesce(p_agent_ids, agent_ids),
           updated_by = auth.uid(), updated_at = now()
     where id = v_row.id returning * into v_row;
  end if;
  insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary, detail)
  values ('user', auth.uid(), 'credential.saved', 'credential', v_row.id::text,
          'Credential ' || p_name || case when coalesce(p_secret, '') <> '' then ' saved (secret replaced)' else ' updated' end,
          jsonb_build_object('hosts', v_hosts, 'agents', v_row.agent_ids));
  return v_row.id;
end $$;
revoke all on function public.ai_os_credential_save(text, text, text, text, text[], uuid[]) from public, anon;
grant execute on function public.ai_os_credential_save(text, text, text, text, text[], uuid[]) to authenticated;

create or replace function public.ai_os_credential_delete(p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_row public.ai_os_credentials;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can manage credentials'; end if;
  delete from public.ai_os_credentials where name = p_name returning * into v_row;
  if v_row.id is null then return; end if;
  -- Removes only this credential's own secret (by id, and only an AI OS credential secret).
  if v_row.secret_id is not null then
    delete from vault.secrets where id = v_row.secret_id and name like 'ai\_os\_cred\_%';
  end if;
  insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary)
  values ('user', auth.uid(), 'credential.deleted', 'credential', v_row.id::text, 'Credential ' || p_name || ' deleted');
end $$;
revoke all on function public.ai_os_credential_delete(text) from public, anon;
grant execute on function public.ai_os_credential_delete(text) to authenticated;

-- Service role only: the agent host fetches the secret to fill it into a page.
create or replace function public.ai_os_credential_for_agent(p_name text, p_agent_id uuid)
returns table(label text, username text, secret text, allowed_hosts text[])
language plpgsql security definer set search_path = '' as $$
declare v_row public.ai_os_credentials;
begin
  select * into v_row from public.ai_os_credentials c where c.name = p_name;
  if v_row.id is null or not (p_agent_id = any(v_row.agent_ids)) then raise exception 'Credential % is not available to this agent', p_name; end if;
  update public.ai_os_credentials set last_used_at = now(), last_used_by_agent = p_agent_id where id = v_row.id;
  return query select v_row.label, v_row.username, (select d.decrypted_secret from vault.decrypted_secrets d where d.id = v_row.secret_id), v_row.allowed_hosts;
end $$;
revoke all on function public.ai_os_credential_for_agent(text, uuid) from public, anon, authenticated;
grant execute on function public.ai_os_credential_for_agent(text, uuid) to service_role;

-- ------------------------------------------------------------ browser sessions
create table if not exists public.ai_os_browser_sessions (
  agent_id uuid primary key references public.ai_control_agent_registry(id) on delete cascade,
  status text not null default 'closed' check (status in ('open', 'closed', 'error')),
  controller text not null default 'agent' check (controller in ('agent', 'human')),
  controlled_by uuid,
  url text,
  title text,
  screenshot_path text,
  screenshot_at timestamptz,
  watch_until timestamptz,
  recording jsonb not null default '[]',
  dialogs jsonb not null default '[]',
  last_error text,
  host_id text,
  updated_at timestamptz not null default now()
);
alter table public.ai_os_browser_sessions enable row level security;
drop policy if exists ai_os_browser_sessions_read on public.ai_os_browser_sessions;
create policy ai_os_browser_sessions_read on public.ai_os_browser_sessions for select to authenticated using ((select public.ai_os_allowed('view')));
revoke insert, update, delete on public.ai_os_browser_sessions from anon, authenticated;

create table if not exists public.ai_os_browser_commands (
  id bigint generated always as identity primary key,
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  kind text not null check (kind in ('open', 'goto', 'click', 'type', 'press', 'scroll', 'back', 'takeover', 'release', 'reset', 'close', 'fill_credential')),
  args jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'error')),
  result text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists ai_os_browser_commands_pending on public.ai_os_browser_commands(created_at) where status = 'pending';
alter table public.ai_os_browser_commands enable row level security;
drop policy if exists ai_os_browser_commands_read on public.ai_os_browser_commands;
create policy ai_os_browser_commands_read on public.ai_os_browser_commands for select to authenticated using ((select public.ai_os_allowed('view')));
revoke insert, update, delete on public.ai_os_browser_commands from anon, authenticated;

-- Staff actions on an agent's browser. Taking control, acting while in control,
-- resetting the profile and filling a saved credential need the 'approve' right.
create or replace function public.ai_os_browser_command(p_agent_id uuid, p_kind text, p_args jsonb default '{}')
returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_args jsonb := coalesce(p_args, '{}');
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can operate an agent''s browser'; end if;
  if not exists (select 1 from public.ai_control_agent_registry where id = p_agent_id) then raise exception 'Unknown agent'; end if;
  if p_kind not in ('open', 'goto', 'click', 'type', 'press', 'scroll', 'back', 'takeover', 'release', 'reset', 'close', 'fill_credential') then raise exception 'Unknown browser command'; end if;
  if p_kind in ('click', 'type', 'press', 'scroll', 'back', 'goto', 'fill_credential')
     and not exists (select 1 from public.ai_os_browser_sessions s where s.agent_id = p_agent_id and s.controller = 'human') then
    raise exception 'Take control of the browser first';
  end if;
  if p_kind = 'type' and length(coalesce(v_args->>'text', '')) > 2000 then raise exception 'Text too long'; end if;
  if (select count(*) from public.ai_os_browser_commands c where c.agent_id = p_agent_id and c.status = 'pending') >= 30 then
    raise exception 'Too many pending browser commands; wait for the browser to catch up';
  end if;
  insert into public.ai_os_browser_commands(agent_id, kind, args) values (p_agent_id, p_kind, v_args) returning id into v_id;
  if p_kind in ('takeover', 'release', 'reset', 'fill_credential') then
    insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary)
    values ('user', auth.uid(), 'browser.' || p_kind, 'agent', p_agent_id::text, 'Browser ' || p_kind || coalesce(' (' || (v_args->>'credential') || ')', ''));
  end if;
  return v_id;
end $$;
revoke all on function public.ai_os_browser_command(uuid, text, jsonb) from public, anon;
grant execute on function public.ai_os_browser_command(uuid, text, jsonb) to authenticated;

-- Viewers keep the live picture refreshing while they watch.
create or replace function public.ai_os_browser_watch(p_agent_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_os_allowed('view') then raise exception 'Not allowed'; end if;
  insert into public.ai_os_browser_sessions(agent_id, watch_until) values (p_agent_id, now() + interval '45 seconds')
  on conflict (agent_id) do update set watch_until = now() + interval '45 seconds';
end $$;
revoke all on function public.ai_os_browser_watch(uuid) from public, anon;
grant execute on function public.ai_os_browser_watch(uuid) to authenticated;

-- Teaching: save the steps a person demonstrated as a skill (SOP) of the agent.
create or replace function public.ai_os_browser_save_lesson(p_agent_id uuid, p_title text, p_notes text default '')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_steps jsonb; v_body text; v_id uuid;
begin
  if not public.ai_os_allowed('create') then raise exception 'Not allowed'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception 'Give the skill a title'; end if;
  select recording into v_steps from public.ai_os_browser_sessions where agent_id = p_agent_id;
  if v_steps is null or jsonb_array_length(v_steps) = 0 then raise exception 'No demonstrated steps to save'; end if;
  select string_agg(format('%s. %s', n, e->>'step'), E'\n' order by n) into v_body
    from jsonb_array_elements(v_steps) with ordinality as t(e, n);
  insert into public.ai_os_knowledge(scope, agent_id, kind, title, content, tags, pinned, source)
  values ('agent', p_agent_id, 'sop', left(trim(p_title), 200),
          coalesce(nullif(trim(p_notes), '') || E'\n\n', '') || E'Steps demonstrated in the browser:\n' || v_body,
          array['taught', 'browser'], false, 'human')
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.ai_os_browser_save_lesson(uuid, text, text) from public, anon;
grant execute on function public.ai_os_browser_save_lesson(uuid, text, text) to authenticated;

-- Live screenshots under browser/ are written only by the agent host (service
-- role); staff can read them ('view') but not upload into that path.
drop policy if exists ai_os_agent_files_insert on storage.objects;
create policy ai_os_agent_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'ai-os-agent-files'
  and name not like 'browser/%'
  and (select public.ai_os_allowed(case when name like 'migrations/%' then 'approve' else 'create' end))
);
