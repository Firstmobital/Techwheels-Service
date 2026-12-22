-- Techwheels AI OS — integrated multi-agent platform.
--
-- Builds on ai_control_agent_registry (20261215164425). Adds department rooms,
-- direct / group conversations, task orchestration with agent-to-agent
-- delegation, approvals, connectors (MCP + built-in + external messaging),
-- agent memory and knowledge, workflows, schedules, events, usage/cost, runner
-- health and an audit trail.
--
-- Access model
--   * Humans: the CRM's module permissions. Every policy calls
--     public.ai_os_allowed(right), which requires an active user and rights on
--     the ai_control_centre module: view -> can_view, create/edit -> can_modify,
--     delete -> can_delete, approve -> admins only.
--   * Execution engines (Techwheels agent server, Switch shim, self-hosted
--     runners) use the service role and the ai_os_runner_* functions, which are
--     not executable by anon/authenticated.
--   * No secret is stored in the database. Connectors reference an environment
--     variable name that must start with AI_OS_SECRET_; the value lives only on
--     the execution server / edge function.
--   * Execution is OFF by default (ai_os_settings.execution_enabled = false).

-- ─────────────────────────────────────────────────────────────────────────────
-- Access helper
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_allowed(p_right text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and exists (select 1 from public.users u where u.id = auth.uid() and u.is_active is true)
    and coalesce(case p_right
      when 'view' then public.has_module_view('ai_control_centre')
      when 'create' then public.has_module_modify('ai_control_centre')
      when 'edit' then public.has_module_modify('ai_control_centre')
      when 'delete' then public.has_module_delete('ai_control_centre')
      -- The module table has no approve column: approvals and security settings are for admins.
      when 'approve' then public.is_admin()
      else false end, false);
$$;
revoke all on function public.ai_os_allowed(text) from public, anon;
grant execute on function public.ai_os_allowed(text) to authenticated;

create or replace function public.ai_os_touch()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- AI Employees: extend the registry created by 20261215164425
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.ai_control_agent_registry
  drop constraint if exists ai_control_agent_registry_provider_check,
  drop constraint if exists ai_control_agent_registry_department_check;

alter table public.ai_control_agent_registry
  add constraint ai_control_agent_registry_provider_check
    check (provider in ('Claude Code','Codex','Gemini','Cursor','CRM Native','Custom')),
  add constraint ai_control_agent_registry_department_check
    check (department in ('Management','Sales','Accounts','Stock','Service','HR','IT','CRM','Marketing','Insurance'));

alter table public.ai_control_agent_registry
  add column if not exists role text not null default '' check (char_length(role) <= 200),
  add column if not exists model text not null default '' check (char_length(model) <= 100),
  add column if not exists execution_environment text not null default 'techwheels_runner'
    check (execution_environment in ('techwheels_runner','switch','self_hosted','crm_native')),
  add column if not exists engine_config jsonb not null default '{}'::jsonb
    check (jsonb_typeof(engine_config) = 'object'),
  add column if not exists tools text[] not null default '{}'::text[],
  add column if not exists access jsonb not null default '{"branches":[],"modules":[],"operations":["read"],"include_contact_details":false}'::jsonb
    check (jsonb_typeof(access) = 'object'),
  add column if not exists execution_mode text not null default 'manual'
    check (execution_mode in ('manual','scheduled','event','continuous')),
  add column if not exists trigger_config jsonb not null default '{}'::jsonb
    check (jsonb_typeof(trigger_config) = 'object'),
  add column if not exists can_message uuid[] not null default '{}'::uuid[],
  add column if not exists can_delegate_to uuid[] not null default '{}'::uuid[],
  add column if not exists approval_required text[] not null default '{external_send,crm_write,github_write}'::text[],
  add column if not exists monthly_budget_usd numeric(10,2) not null default 25 check (monthly_budget_usd >= 0 and monthly_budget_usd <= 100000),
  add column if not exists timeout_seconds integer not null default 300 check (timeout_seconds between 10 and 3600),
  add column if not exists max_turns integer not null default 12 check (max_turns between 1 and 50),
  add column if not exists status text not null default 'idle'
    check (status in ('idle','working','waiting','error','paused')),
  add column if not exists status_detail text,
  add column if not exists last_active_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

drop trigger if exists ai_os_agent_touch on public.ai_control_agent_registry;
create trigger ai_os_agent_touch before update on public.ai_control_agent_registry
  for each row execute function public.ai_os_touch();

-- Replace the super-admin-only policies with RBAC-driven ones.
drop policy if exists ai_control_registry_read on public.ai_control_agent_registry;
drop policy if exists ai_control_registry_insert on public.ai_control_agent_registry;
drop policy if exists ai_control_registry_update on public.ai_control_agent_registry;
revoke all on public.ai_control_agent_registry from public, anon, authenticated;
grant select on public.ai_control_agent_registry to authenticated;
-- Security-relevant columns (approval_required, access, tools, can_delegate_to,
-- can_message, execution_environment, engine_config, monthly_budget_usd) are not
-- writable by users directly: they change only through ai_os_configure_agent,
-- which needs the 'approve' right. New agents get safe defaults.
grant insert (name, department, provider, instructions, role, model, execution_mode, trigger_config,
              timeout_seconds, max_turns)
  on public.ai_control_agent_registry to authenticated;
grant update (name, department, provider, instructions, role, model, execution_mode, trigger_config,
              timeout_seconds, max_turns, archived)
  on public.ai_control_agent_registry to authenticated;
create policy ai_os_agents_read on public.ai_control_agent_registry for select to authenticated
  using ((select public.ai_os_allowed('view')));
create policy ai_os_agents_insert on public.ai_control_agent_registry for insert to authenticated
  with check (created_by = (select auth.uid()) and (select public.ai_os_allowed('create')));
create policy ai_os_agents_update on public.ai_control_agent_registry for update to authenticated
  using ((select public.ai_os_allowed('edit'))) with check ((select public.ai_os_allowed('edit')));

-- ─────────────────────────────────────────────────────────────────────────────
-- Settings (singleton)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_settings (
  id smallint primary key default 1 check (id = 1),
  execution_enabled boolean not null default false,
  org_monthly_budget_usd numeric(12,2) not null default 500 check (org_monthly_budget_usd >= 0),
  max_delegation_depth integer not null default 3 check (max_delegation_depth between 0 and 10),
  approval_expiry_hours integer not null default 48 check (approval_expiry_hours between 1 and 720),
  default_model jsonb not null default '{"Claude Code":"claude-opus-5-5","Codex":"gpt-5","Gemini":"gemini-2.5-pro"}'::jsonb,
  data_policy text not null default 'Agents may read only the CRM modules and branches granted to them. External sends, CRM writes and code changes require human approval.',
  -- Security settings: changed only through ai_os_update_security_settings ('approve' right).
  mandatory_approvals text[] not null default '{external_send,crm_write,github_write}'::text[]
    check (mandatory_approvals <@ '{external_send,crm_write,github_write,delete,payment}'::text[]),
  allowed_engine_hosts text[] not null default '{}'::text[] check (cardinality(allowed_engine_hosts) <= 50),
  guardrails jsonb not null default '{"enabled":true,"block_contact_details":true,"block_price_commitments":true,"max_chars":4000}'::jsonb
    check (jsonb_typeof(guardrails) = 'object'),
  -- Loop guard: agent messages in a conversation since the last human message.
  max_agent_turns_without_human integer not null default 6 check (max_agent_turns_without_human between 1 and 100),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.ai_os_settings (id) values (1) on conflict (id) do nothing;

-- Mandatory approvals are always part of every agent's approval_required,
-- whoever writes the row.
create or replace function public.ai_os_agent_enforce_approvals()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.approval_required := array(
    select distinct x from unnest(coalesce(new.approval_required, '{}'::text[])
                                  || coalesce((select s.mandatory_approvals from public.ai_os_settings s where s.id = 1),
                                              '{external_send,crm_write,github_write}'::text[])) x
    where x is not null order by x);
  return new;
end; $$;
revoke all on function public.ai_os_agent_enforce_approvals() from public, anon, authenticated;
drop trigger if exists ai_os_agent_enforce_approvals on public.ai_control_agent_registry;
create trigger ai_os_agent_enforce_approvals before insert or update of approval_required on public.ai_control_agent_registry
  for each row execute function public.ai_os_agent_enforce_approvals();

-- ─────────────────────────────────────────────────────────────────────────────
-- Rooms (department workspaces)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(trim(name)) between 1 and 100),
  department text not null,
  description text not null default '' check (char_length(description) <= 2000),
  -- Standing instructions added to every agent's system prompt in this room's conversation.
  instructions text not null default '' check (char_length(instructions) <= 8000),
  archived boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.ai_os_room_agents (
  room_id uuid not null references public.ai_os_rooms(id) on delete cascade,
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (room_id, agent_id)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- Connectors (Integration Centre + external messaging channels)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_connectors (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name text not null check (char_length(trim(name)) between 1 and 100),
  kind text not null check (kind in ('crm','gmail','github','browser','mcp','webhook','slack','teams','telegram','whatsapp','switch')),
  endpoint_url text check (endpoint_url is null or endpoint_url ~ '^https://'),
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  secret_env text check (secret_env is null or secret_env ~ '^AI_OS_SECRET_[A-Z0-9_]{1,60}$'),
  enabled boolean not null default false,
  status text not null default 'unknown' check (status in ('unknown','ok','error')),
  status_detail text,
  last_checked_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────────────────────
-- Conversations and messages
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct','group','room','channel')),
  title text not null check (char_length(trim(title)) between 1 and 200),
  room_id uuid references public.ai_os_rooms(id) on delete set null,
  channel_connector_id uuid references public.ai_os_connectors(id) on delete set null,
  external_ref text,
  archived boolean not null default false,
  -- Read-only: no human or agent message may be added while frozen (loop guard / manual stop).
  frozen_at timestamptz,
  -- Agent messages since the last human message (reset by ai_os_post_message).
  agent_turns_without_human integer not null default 0 check (agent_turns_without_human >= 0),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_message_at timestamptz
);
create unique index if not exists ai_os_conversations_room_uq on public.ai_os_conversations(room_id) where kind = 'room';
create unique index if not exists ai_os_conversations_channel_uq on public.ai_os_conversations(channel_connector_id, external_ref) where kind = 'channel';

create table if not exists public.ai_os_conversation_agents (
  conversation_id uuid not null references public.ai_os_conversations(id) on delete cascade,
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  primary key (conversation_id, agent_id)
);

create table if not exists public.ai_os_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.ai_os_conversations(id) on delete cascade,
  sender_type text not null check (sender_type in ('human','agent','system','external')),
  sender_user_id uuid,
  sender_agent_id uuid references public.ai_control_agent_registry(id) on delete set null,
  sender_label text,
  body text not null check (char_length(body) between 1 and 20000),
  mentions uuid[] not null default '{}'::uuid[],
  task_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  -- Runner idempotency key ('task:<task id>:<n>'); a retried post is stored once.
  client_txn_id text check (client_txn_id is null or char_length(client_txn_id) between 1 and 200),
  created_at timestamptz not null default now()
);
create index if not exists ai_os_messages_conv_idx on public.ai_os_messages(conversation_id, created_at desc);
create unique index if not exists ai_os_messages_txn_uq on public.ai_os_messages(conversation_id, sender_agent_id, client_txn_id)
  where client_txn_id is not null;

-- Agent messages are refused in frozen or archived conversations, whichever path inserts them.
create or replace function public.ai_os_messages_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.sender_type = 'agent' and exists (
       select 1 from public.ai_os_conversations c
        where c.id = new.conversation_id and (c.frozen_at is not null or c.archived)) then
    raise exception 'conversation_read_only' using errcode = 'P0001';
  end if;
  return new;
end; $$;
revoke all on function public.ai_os_messages_guard() from public, anon, authenticated;
drop trigger if exists ai_os_messages_guard on public.ai_os_messages;
create trigger ai_os_messages_guard before insert on public.ai_os_messages
  for each row execute function public.ai_os_messages_guard();

-- A message from a person (staff or an external chat participant) ends an
-- agent-only streak, whichever path stored it (RPC, inbound webhook, bridge).
create or replace function public.ai_os_messages_reset_turns()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.sender_type in ('human','external') then
    update public.ai_os_conversations set agent_turns_without_human = 0
     where id = new.conversation_id and agent_turns_without_human <> 0;
  end if;
  return null;
end; $$;
revoke all on function public.ai_os_messages_reset_turns() from public, anon, authenticated;
drop trigger if exists ai_os_messages_reset_turns on public.ai_os_messages;
create trigger ai_os_messages_reset_turns after insert on public.ai_os_messages
  for each row execute function public.ai_os_messages_reset_turns();
-- Inbound platforms retry deliveries; the same external message is stored once.
create unique index if not exists ai_os_messages_external_uq on public.ai_os_messages(conversation_id, (metadata ->> 'external_id'))
  where metadata ? 'external_id';

-- ─────────────────────────────────────────────────────────────────────────────
-- Workflows, schedules
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_workflows (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 4000),
  department text,
  trigger_type text not null default 'manual' check (trigger_type in ('manual','schedule','event')),
  trigger_config jsonb not null default '{}'::jsonb check (jsonb_typeof(trigger_config) = 'object'),
  steps jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) <= 50),
  enabled boolean not null default true,
  version integer not null default 1,
  archived boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_os_workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references public.ai_os_workflows(id) on delete cascade,
  workflow_version integer not null,
  steps_snapshot jsonb not null,
  status text not null default 'running' check (status in ('running','completed','failed','cancelled')),
  input jsonb not null default '{}'::jsonb,
  step_state jsonb not null default '{}'::jsonb,
  triggered_by text not null default 'manual' check (triggered_by in ('manual','schedule','event')),
  trigger_ref text,
  error text,
  created_by uuid,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists ai_os_workflow_runs_status_idx on public.ai_os_workflow_runs(status, started_at);

create table if not exists public.ai_os_schedules (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  cron text not null check (char_length(cron) between 5 and 120),
  timezone text not null default 'Asia/Kolkata',
  target_type text not null check (target_type in ('agent','workflow')),
  agent_id uuid references public.ai_control_agent_registry(id) on delete cascade,
  workflow_id uuid references public.ai_os_workflows(id) on delete cascade,
  instruction text not null default '' check (char_length(instruction) <= 8000),
  enabled boolean not null default true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((target_type = 'agent' and agent_id is not null and char_length(trim(instruction)) > 0)
      or (target_type = 'workflow' and workflow_id is not null))
);

-- ─────────────────────────────────────────────────────────────────────────────
-- Tasks (orchestration, delegation) and approvals
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) between 1 and 200),
  instruction text not null check (char_length(instruction) between 1 and 20000),
  kind text not null default 'task' check (kind in ('chat','task','delegation','workflow_step','schedule','event','continuous')),
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  status text not null default 'queued'
    check (status in ('queued','running','awaiting_approval','waiting','completed','failed','cancelled')),
  priority integer not null default 5 check (priority between 0 and 9),
  parent_task_id uuid references public.ai_os_tasks(id) on delete set null,
  wait_for_children boolean not null default false,
  delegated_by_agent_id uuid references public.ai_control_agent_registry(id) on delete set null,
  depth integer not null default 0 check (depth between 0 and 10),
  conversation_id uuid references public.ai_os_conversations(id) on delete set null,
  workflow_run_id uuid references public.ai_os_workflow_runs(id) on delete cascade,
  workflow_step_key text,
  schedule_id uuid references public.ai_os_schedules(id) on delete set null,
  input jsonb not null default '{}'::jsonb,
  output text,
  result jsonb,
  error text,
  state jsonb,
  attempts integer not null default 0,
  max_attempts integer not null default 2 check (max_attempts between 1 and 5),
  runner_id text,
  claimed_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  not_before timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_os_tasks_queue_idx on public.ai_os_tasks(status, priority desc, created_at) where status = 'queued';
create index if not exists ai_os_tasks_agent_idx on public.ai_os_tasks(agent_id, created_at desc);
create index if not exists ai_os_tasks_parent_idx on public.ai_os_tasks(parent_task_id) where parent_task_id is not null;
create index if not exists ai_os_tasks_run_idx on public.ai_os_tasks(workflow_run_id) where workflow_run_id is not null;
-- Idempotency guards so several execution servers can run side by side.
create unique index if not exists ai_os_tasks_run_step_uq on public.ai_os_tasks(workflow_run_id, workflow_step_key) where workflow_run_id is not null;
create unique index if not exists ai_os_tasks_continuous_uq on public.ai_os_tasks(agent_id)
  where kind = 'continuous' and status in ('queued','running','awaiting_approval','waiting');

alter table public.ai_os_messages
  drop constraint if exists ai_os_messages_task_fk,
  add constraint ai_os_messages_task_fk foreign key (task_id) references public.ai_os_tasks(id) on delete set null;

create table if not exists public.ai_os_approvals (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.ai_os_tasks(id) on delete cascade,
  agent_id uuid references public.ai_control_agent_registry(id) on delete set null,
  kind text not null check (kind in ('tool_call','workflow_step')),
  action text not null,
  summary text not null check (char_length(summary) <= 4000),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired','cancelled')),
  requested_at timestamptz not null default now(),
  expires_at timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 2000)
);
create index if not exists ai_os_approvals_pending_idx on public.ai_os_approvals(status, requested_at) where status = 'pending';

-- ─────────────────────────────────────────────────────────────────────────────
-- Knowledge and memory
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_knowledge (
  id uuid primary key default gen_random_uuid(),
  scope text not null default 'global' check (scope in ('global','department','agent')),
  department text,
  agent_id uuid references public.ai_control_agent_registry(id) on delete cascade,
  kind text not null default 'knowledge' check (kind in ('knowledge','sop','memory')),
  title text not null check (char_length(trim(title)) between 1 and 200),
  content text not null check (char_length(content) between 1 and 50000),
  tags text[] not null default '{}'::text[],
  pinned boolean not null default false,
  source text not null default 'human' check (source in ('human','agent')),
  created_by uuid default auth.uid(),
  created_by_agent uuid references public.ai_control_agent_registry(id) on delete set null,
  archived boolean not null default false,
  search tsvector generated always as (to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(content,''))) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((scope = 'agent' and agent_id is not null) or (scope = 'department' and department is not null) or scope = 'global')
);
create index if not exists ai_os_knowledge_search_idx on public.ai_os_knowledge using gin(search);
create index if not exists ai_os_knowledge_agent_idx on public.ai_os_knowledge(agent_id) where agent_id is not null;

-- ─────────────────────────────────────────────────────────────────────────────
-- Events, usage, runners, activity
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_events (
  id bigint generated always as identity primary key,
  event_type text not null check (event_type ~ '^[a-z][a-z0-9_.:-]{1,79}$'),
  payload jsonb not null default '{}'::jsonb,
  source text not null default 'crm',
  created_by uuid,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  processed_by text
);
create index if not exists ai_os_events_unprocessed_idx on public.ai_os_events(id) where processed_at is null;

create table if not exists public.ai_os_usage (
  id bigint generated always as identity primary key,
  agent_id uuid references public.ai_control_agent_registry(id) on delete set null,
  task_id uuid references public.ai_os_tasks(id) on delete set null,
  provider text not null,
  model text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cache_read_tokens integer not null default 0,
  cost_usd numeric(12,6) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ai_os_usage_created_idx on public.ai_os_usage(created_at);
create index if not exists ai_os_usage_agent_idx on public.ai_os_usage(agent_id, created_at);

create table if not exists public.ai_os_runners (
  id text primary key check (id ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  kind text not null default 'techwheels_runner' check (kind in ('techwheels_runner','switch','self_hosted')),
  environments text[] not null default '{}'::text[],
  version text,
  host text,
  status text not null default 'online' check (status in ('online','draining','offline')),
  capabilities jsonb not null default '{}'::jsonb,
  active_tasks integer not null default 0,
  stats jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  last_heartbeat_at timestamptz not null default now()
);

-- Per-agent connection state for external engines (Switch). Service role only.
create table if not exists public.ai_os_engine_cursors (
  connector_id uuid not null references public.ai_os_connectors(id) on delete cascade,
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  connection_id text not null,
  generation integer,
  position jsonb not null default '{}'::jsonb,
  server_version text,
  last_pong_at timestamptz,
  updated_at timestamptz default now(),
  primary key (connector_id, agent_id)
);
alter table public.ai_os_engine_cursors enable row level security;
revoke all on public.ai_os_engine_cursors from public, anon, authenticated;
grant select, insert, update, delete on public.ai_os_engine_cursors to service_role;

create table if not exists public.ai_os_activity (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('human','agent','system','runner')),
  actor_user uuid,
  actor_agent uuid,
  action text not null,
  entity_type text not null,
  entity_id text,
  summary text not null default '',
  detail jsonb not null default '{}'::jsonb
);
create index if not exists ai_os_activity_created_idx on public.ai_os_activity(created_at desc);
create index if not exists ai_os_activity_entity_idx on public.ai_os_activity(entity_type, entity_id);

create or replace view public.ai_os_usage_daily with (security_invoker = true) as
  select (u.created_at at time zone 'Asia/Kolkata')::date as day,
         u.agent_id, u.provider, u.model,
         count(*)::integer as calls,
         sum(u.input_tokens)::bigint as input_tokens,
         sum(u.output_tokens)::bigint as output_tokens,
         sum(u.cache_read_tokens)::bigint as cache_read_tokens,
         sum(u.cost_usd)::numeric(14,6) as cost_usd
  from public.ai_os_usage u
  group by 1, 2, 3, 4;

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['ai_os_rooms','ai_os_connectors','ai_os_conversations','ai_os_workflows',
                           'ai_os_schedules','ai_os_tasks','ai_os_knowledge']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.ai_os_touch()', t || '_touch', t);
  end loop;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Audit trail for configuration changes
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_changed text[];
begin
  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into v_changed
    from jsonb_object_keys(v_row) k
    where k not in ('updated_at','search','last_active_at','status_detail','last_checked_at','next_run_at','last_run_at','last_status')
      and v_row -> k is distinct from v_old -> k;
    if v_changed is null then return new; end if;
  end if;
  insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary, detail)
  values (case when auth.uid() is null then 'system' else 'human' end, auth.uid(),
          lower(tg_op), tg_table_name, v_row ->> 'id',
          coalesce(v_row ->> 'name', v_row ->> 'title', v_row ->> 'key', ''),
          case when v_changed is null then '{}'::jsonb else jsonb_build_object('changed', to_jsonb(v_changed)) end);
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.ai_os_audit() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['ai_control_agent_registry','ai_os_rooms','ai_os_connectors','ai_os_workflows',
                           'ai_os_schedules','ai_os_knowledge','ai_os_settings']
  loop
    execute format('drop trigger if exists %I on public.%I', 'ai_os_audit_' || t, t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.ai_os_audit()', 'ai_os_audit_' || t, t);
  end loop;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Row level security and grants
-- ─────────────────────────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['ai_os_settings','ai_os_rooms','ai_os_room_agents','ai_os_connectors','ai_os_conversations',
                           'ai_os_conversation_agents','ai_os_messages','ai_os_workflows','ai_os_workflow_runs',
                           'ai_os_schedules','ai_os_tasks','ai_os_approvals','ai_os_knowledge','ai_os_events',
                           'ai_os_usage','ai_os_runners','ai_os_activity']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.ai_os_allowed(''view'')))', t || '_read', t);
  end loop;
end $$;
revoke all on public.ai_os_usage_daily from public, anon, authenticated;
grant select on public.ai_os_usage_daily to authenticated;

-- Configuration tables humans edit directly (column grants keep runner-owned fields out of reach).
-- mandatory_approvals, allowed_engine_hosts and guardrails: ai_os_update_security_settings only.
grant update (execution_enabled, org_monthly_budget_usd, max_delegation_depth, approval_expiry_hours, default_model, data_policy,
              max_agent_turns_without_human)
  on public.ai_os_settings to authenticated;
create policy ai_os_settings_update on public.ai_os_settings for update to authenticated
  using ((select public.ai_os_allowed('edit'))) with check ((select public.ai_os_allowed('edit')));
create or replace function public.ai_os_settings_stamp() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end; $$;
create trigger ai_os_settings_stamp before update on public.ai_os_settings for each row execute function public.ai_os_settings_stamp();

grant insert (name, department, description, instructions) on public.ai_os_rooms to authenticated;
grant update (name, department, description, instructions, archived) on public.ai_os_rooms to authenticated;
create policy ai_os_rooms_insert on public.ai_os_rooms for insert to authenticated with check ((select public.ai_os_allowed('create')));
create policy ai_os_rooms_update on public.ai_os_rooms for update to authenticated
  using ((select public.ai_os_allowed('edit'))) with check ((select public.ai_os_allowed('edit')));

grant insert, delete on public.ai_os_room_agents to authenticated;
create policy ai_os_room_agents_insert on public.ai_os_room_agents for insert to authenticated with check ((select public.ai_os_allowed('edit')));
create policy ai_os_room_agents_delete on public.ai_os_room_agents for delete to authenticated using ((select public.ai_os_allowed('edit')));

-- The room's conversation follows room membership (added and removed agents).
create or replace function public.ai_os_room_agents_sync()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.ai_os_conversation_agents(conversation_id, agent_id)
    select c.id, new.agent_id from public.ai_os_conversations c where c.room_id = new.room_id and c.kind = 'room'
    on conflict do nothing;
    return new;
  end if;
  delete from public.ai_os_conversation_agents ca
   using public.ai_os_conversations c
   where c.id = ca.conversation_id and c.room_id = old.room_id and c.kind = 'room' and ca.agent_id = old.agent_id;
  return old;
end; $$;
revoke all on function public.ai_os_room_agents_sync() from public, anon, authenticated;
drop trigger if exists ai_os_room_agents_sync on public.ai_os_room_agents;
create trigger ai_os_room_agents_sync after insert or delete on public.ai_os_room_agents
  for each row execute function public.ai_os_room_agents_sync();

-- endpoint_url, secret_env and enabled change only through ai_os_configure_connector
-- ('approve' right); connectors created by users always start disabled.
grant insert (key, name, kind, config) on public.ai_os_connectors to authenticated;
grant update (name, config) on public.ai_os_connectors to authenticated;
grant delete on public.ai_os_connectors to authenticated;
create policy ai_os_connectors_insert on public.ai_os_connectors for insert to authenticated with check ((select public.ai_os_allowed('create')));
create policy ai_os_connectors_update on public.ai_os_connectors for update to authenticated
  using ((select public.ai_os_allowed('edit'))) with check ((select public.ai_os_allowed('edit')));
create policy ai_os_connectors_delete on public.ai_os_connectors for delete to authenticated using ((select public.ai_os_allowed('delete')));

-- Conversations: the creator (with 'create') or anyone with 'edit' may rename,
-- archive, freeze/unfreeze and change participants. Channel conversations
-- (external Slack/Teams/... chats) are created by the inbound service; their
-- participants cannot be changed by users.
create or replace function public.ai_os_can_manage_conversation(p_conversation uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.ai_os_conversations c
     where c.id = p_conversation
       and (public.ai_os_allowed('edit')
            or (c.created_by = auth.uid() and public.ai_os_allowed('create'))));
$$;
revoke all on function public.ai_os_can_manage_conversation(uuid) from public, anon;
grant execute on function public.ai_os_can_manage_conversation(uuid) to authenticated;

grant update (title, archived, frozen_at) on public.ai_os_conversations to authenticated;
create policy ai_os_conversations_update on public.ai_os_conversations for update to authenticated
  using ((select public.ai_os_allowed('edit')) or (created_by = (select auth.uid()) and (select public.ai_os_allowed('create'))))
  with check ((select public.ai_os_allowed('edit')) or (created_by = (select auth.uid()) and (select public.ai_os_allowed('create'))));
-- Unfreezing starts a fresh loop-guard count.
create or replace function public.ai_os_conversation_unfreeze() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.frozen_at is not null and new.frozen_at is null then new.agent_turns_without_human := 0; end if;
  return new;
end; $$;
revoke all on function public.ai_os_conversation_unfreeze() from public, anon, authenticated;
drop trigger if exists ai_os_conversation_unfreeze on public.ai_os_conversations;
create trigger ai_os_conversation_unfreeze before update of frozen_at on public.ai_os_conversations
  for each row execute function public.ai_os_conversation_unfreeze();

grant insert, delete on public.ai_os_conversation_agents to authenticated;
create policy ai_os_conv_agents_insert on public.ai_os_conversation_agents for insert to authenticated
  with check (public.ai_os_can_manage_conversation(conversation_id)
              and not exists (select 1 from public.ai_os_conversations c where c.id = conversation_id and c.kind = 'channel'));
create policy ai_os_conv_agents_delete on public.ai_os_conversation_agents for delete to authenticated
  using (public.ai_os_can_manage_conversation(conversation_id)
         and not exists (select 1 from public.ai_os_conversations c where c.id = conversation_id and c.kind = 'channel'));

grant insert (name, description, department, trigger_type, trigger_config, steps, enabled) on public.ai_os_workflows to authenticated;
grant update (name, description, department, trigger_type, trigger_config, steps, enabled, archived) on public.ai_os_workflows to authenticated;
create policy ai_os_workflows_insert on public.ai_os_workflows for insert to authenticated with check ((select public.ai_os_allowed('create')));
create policy ai_os_workflows_update on public.ai_os_workflows for update to authenticated
  using ((select public.ai_os_allowed('edit'))) with check ((select public.ai_os_allowed('edit')));
create or replace function public.ai_os_workflow_version() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.steps is distinct from old.steps or new.trigger_config is distinct from old.trigger_config then
    new.version := old.version + 1;
  end if;
  return new;
end; $$;
create trigger ai_os_workflow_version before update on public.ai_os_workflows for each row execute function public.ai_os_workflow_version();

grant insert (name, cron, timezone, target_type, agent_id, workflow_id, instruction, enabled) on public.ai_os_schedules to authenticated;
grant update (name, cron, timezone, target_type, agent_id, workflow_id, instruction, enabled) on public.ai_os_schedules to authenticated;
grant delete on public.ai_os_schedules to authenticated;
create policy ai_os_schedules_insert on public.ai_os_schedules for insert to authenticated with check ((select public.ai_os_allowed('create')));
create policy ai_os_schedules_update on public.ai_os_schedules for update to authenticated
  using ((select public.ai_os_allowed('edit'))) with check ((select public.ai_os_allowed('edit')));
create policy ai_os_schedules_delete on public.ai_os_schedules for delete to authenticated using ((select public.ai_os_allowed('delete')));
-- Any change to the cron expression makes the runner recompute next_run_at.
create or replace function public.ai_os_schedule_reset() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.cron is distinct from old.cron or new.timezone is distinct from old.timezone
     or (new.enabled and not old.enabled) then
    new.next_run_at := null;
  end if;
  return new;
end; $$;
create trigger ai_os_schedule_reset before insert or update on public.ai_os_schedules for each row execute function public.ai_os_schedule_reset();

grant insert (scope, department, agent_id, kind, title, content, tags, pinned) on public.ai_os_knowledge to authenticated;
grant update (scope, department, agent_id, kind, title, content, tags, pinned, archived) on public.ai_os_knowledge to authenticated;
create policy ai_os_knowledge_insert on public.ai_os_knowledge for insert to authenticated with check ((select public.ai_os_allowed('create')));
create policy ai_os_knowledge_update on public.ai_os_knowledge for update to authenticated
  using ((select public.ai_os_allowed('edit'))) with check ((select public.ai_os_allowed('edit')));

-- ─────────────────────────────────────────────────────────────────────────────
-- Human-facing RPCs (all re-check RBAC)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_log(p_actor_type text, p_action text, p_entity_type text, p_entity_id text,
                                             p_summary text, p_detail jsonb default '{}'::jsonb, p_agent uuid default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.ai_os_activity(actor_type, actor_user, actor_agent, action, entity_type, entity_id, summary, detail)
  values (p_actor_type, auth.uid(), p_agent, p_action, p_entity_type, p_entity_id, left(coalesce(p_summary,''), 500), coalesce(p_detail,'{}'::jsonb));
$$;
revoke all on function public.ai_os_log(text,text,text,text,text,jsonb,uuid) from public, anon, authenticated;

create or replace function public.ai_os_create_task(p_agent uuid, p_title text, p_instruction text,
                                                     p_priority integer default 5, p_input jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.ai_os_allowed('create') then raise exception 'Access denied' using errcode = '42501'; end if;
  if not exists (select 1 from public.ai_control_agent_registry a where a.id = p_agent and not a.archived) then
    raise exception 'Agent not found or archived' using errcode = 'P0002';
  end if;
  insert into public.ai_os_tasks(title, instruction, kind, agent_id, priority, input, created_by)
  values (left(trim(p_title), 200), p_instruction, 'task', p_agent, least(greatest(coalesce(p_priority,5),0),9),
          coalesce(p_input,'{}'::jsonb), auth.uid())
  returning id into v_id;
  perform public.ai_os_log('human','task.created','task',v_id::text,p_title);
  return v_id;
end; $$;

create or replace function public.ai_os_start_conversation(p_kind text, p_title text, p_agents uuid[], p_room uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_agents uuid[];
begin
  if not public.ai_os_allowed('create') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_kind not in ('direct','group','room') then raise exception 'Invalid conversation kind'; end if;
  if p_kind = 'room' then
    if p_room is null then raise exception 'Room required'; end if;
    select c.id into v_id from public.ai_os_conversations c where c.room_id = p_room and c.kind = 'room';
    if v_id is not null then return v_id; end if;
    select array_agg(ra.agent_id) into v_agents from public.ai_os_room_agents ra where ra.room_id = p_room;
  else
    select array_agg(a.id) into v_agents from public.ai_control_agent_registry a where a.id = any(p_agents) and not a.archived;
    if coalesce(array_length(v_agents,1),0) = 0 then raise exception 'Select at least one agent'; end if;
    if p_kind = 'direct' and array_length(v_agents,1) <> 1 then raise exception 'A direct chat has exactly one agent'; end if;
  end if;
  insert into public.ai_os_conversations(kind, title, room_id, created_by)
  values (p_kind, left(trim(p_title),200), case when p_kind = 'room' then p_room end, auth.uid())
  returning id into v_id;
  insert into public.ai_os_conversation_agents(conversation_id, agent_id)
  select v_id, x from unnest(coalesce(v_agents,'{}'::uuid[])) x on conflict do nothing;
  return v_id;
end; $$;

-- Posting a human message queues one 'chat' task per addressed agent.
-- Group/room: @mentioned agents, or every participant when nobody is mentioned.
create or replace function public.ai_os_post_message(p_conversation uuid, p_body text, p_mentions uuid[] default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_msg uuid; v_conv public.ai_os_conversations; v_targets uuid[]; v_label text; a uuid;
begin
  if not public.ai_os_allowed('create') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v_conv from public.ai_os_conversations where id = p_conversation and not archived for update;
  if v_conv.id is null then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  -- External chats are answered by their agents (behind the external_send gate), not by staff posts.
  if v_conv.kind = 'channel' then raise exception 'Staff cannot post into external channel conversations' using errcode = '42501'; end if;
  if v_conv.frozen_at is not null then raise exception 'conversation_read_only' using errcode = 'P0001'; end if;
  if char_length(trim(coalesce(p_body,''))) = 0 then raise exception 'Message is empty'; end if;
  if v_conv.kind = 'room' then
    -- Rooms follow room membership.
    insert into public.ai_os_conversation_agents(conversation_id, agent_id)
    select v_conv.id, ra.agent_id from public.ai_os_room_agents ra where ra.room_id = v_conv.room_id on conflict do nothing;
  end if;
  select array_agg(ca.agent_id) into v_targets
  from public.ai_os_conversation_agents ca
  join public.ai_control_agent_registry ag on ag.id = ca.agent_id and not ag.archived
  where ca.conversation_id = v_conv.id
    and (coalesce(array_length(p_mentions,1),0) = 0 or ca.agent_id = any(p_mentions));
  select coalesce(nullif(trim(u.full_name),''), 'Staff') into v_label from public.users u where u.id = auth.uid() limit 1;
  insert into public.ai_os_messages(conversation_id, sender_type, sender_user_id, sender_label, body, mentions)
  values (v_conv.id, 'human', auth.uid(), v_label, p_body, coalesce(p_mentions,'{}'))
  returning id into v_msg;
  foreach a in array coalesce(v_targets,'{}'::uuid[]) loop
    insert into public.ai_os_tasks(title, instruction, kind, agent_id, priority, conversation_id, input, created_by)
    values (left('Reply: ' || v_conv.title, 200), p_body, 'chat', a, 7, v_conv.id,
            jsonb_build_object('message_id', v_msg), auth.uid());
  end loop;
  update public.ai_os_conversations set last_message_at = now(), agent_turns_without_human = 0 where id = v_conv.id;
  return v_msg;
end; $$;

-- Wakes 'waiting' parents whose children have all finished (internal + runner).
create or replace function public.ai_os_wake_waiting_parents(p_parents uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.ai_os_tasks p set status = 'queued'
   where p.id = any(coalesce(p_parents, '{}'::uuid[])) and p.status = 'waiting'
     and exists (select 1 from public.ai_os_tasks c where c.parent_task_id = p.id)
     and not exists (select 1 from public.ai_os_tasks c where c.parent_task_id = p.id
                     and c.status not in ('completed','failed','cancelled'));
  get diagnostics n = row_count;
  return n;
end; $$;
revoke all on function public.ai_os_wake_waiting_parents(uuid[]) from public, anon, authenticated;
grant execute on function public.ai_os_wake_waiting_parents(uuid[]) to service_role;

-- Cancels a task, its delegated descendants and all their pending approvals,
-- then wakes the parent if it was waiting on this subtree.
create or replace function public.ai_os_cancel_task(p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; v_parent uuid;
begin
  if not public.ai_os_allowed('edit') then raise exception 'Access denied' using errcode = '42501'; end if;
  with recursive tree as (
    select id from public.ai_os_tasks where id = p_task
    union select t.id from public.ai_os_tasks t join tree on t.parent_task_id = tree.id
  )
  select array_agg(id) into v_ids from tree;
  update public.ai_os_tasks t set status = 'cancelled', finished_at = now(), error = coalesce(t.error, 'Cancelled by user')
   where t.id = any(coalesce(v_ids, '{}'::uuid[])) and t.status in ('queued','running','awaiting_approval','waiting');
  update public.ai_os_approvals set status = 'cancelled'
   where task_id = any(coalesce(v_ids, '{}'::uuid[])) and status = 'pending';
  select parent_task_id into v_parent from public.ai_os_tasks where id = p_task;
  if v_parent is not null then perform public.ai_os_wake_waiting_parents(array[v_parent]); end if;
  perform public.ai_os_log('human','task.cancelled','task',p_task::text,'Task cancelled');
end; $$;

create or replace function public.ai_os_retry_task(p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_os_allowed('edit') then raise exception 'Access denied' using errcode = '42501'; end if;
  update public.ai_os_tasks set status = 'queued', error = null, attempts = 0, state = null, runner_id = null,
         claimed_at = null, finished_at = null, output = null
  where id = p_task and status in ('failed','cancelled');
  if not found then raise exception 'Only failed or cancelled tasks can be retried'; end if;
  perform public.ai_os_log('human','task.retried','task',p_task::text,'Task re-queued');
end; $$;

create or replace function public.ai_os_decide_approval(p_approval uuid, p_approve boolean, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_approvals; v_task uuid;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select a.task_id into v_task from public.ai_os_approvals a where a.id = p_approval;
  if v_task is null then raise exception 'Approval not found' using errcode = 'P0002'; end if;
  -- Lock the task first so concurrent decisions on approvals of the same task
  -- serialise and the last one sees every other decision.
  perform 1 from public.ai_os_tasks where id = v_task for update;
  select * into v from public.ai_os_approvals where id = p_approval for update;
  if v.status <> 'pending' then raise exception 'Approval already %', v.status; end if;
  if v.expires_at is not null and v.expires_at < now() then
    -- Record the expiry (no exception, so it commits) and settle the task.
    update public.ai_os_approvals set status = 'expired', decided_at = now() where id = v.id;
    if not exists (select 1 from public.ai_os_approvals where task_id = v.task_id and status = 'pending') then
      update public.ai_os_tasks set status = 'failed', error = 'Approval expired', finished_at = now()
       where id = v.task_id and status = 'awaiting_approval';
    end if;
    perform public.ai_os_log('human', 'approval.expired', 'approval', v.id::text, v.summary, jsonb_build_object('task_id', v.task_id));
    raise notice 'Approval expired';
    return;
  end if;
  update public.ai_os_approvals
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = nullif(trim(coalesce(p_note,'')),'')
   where id = v.id;
  -- A rejected workflow-step gate fails the step; a rejected tool call is handed
  -- back to the agent as a denied tool result, so the task resumes either way.
  if not exists (select 1 from public.ai_os_approvals where task_id = v.task_id and status = 'pending') then
    if exists (select 1 from public.ai_os_approvals where task_id = v.task_id and kind = 'workflow_step' and status = 'rejected') then
      update public.ai_os_tasks set status = 'failed', error = 'Rejected by approver', finished_at = now()
       where id = v.task_id and status = 'awaiting_approval';
    else
      update public.ai_os_tasks set status = 'queued' where id = v.task_id and status = 'awaiting_approval';
    end if;
  end if;
  perform public.ai_os_log('human', case when p_approve then 'approval.approved' else 'approval.rejected' end,
                           'approval', v.id::text, v.summary, jsonb_build_object('task_id', v.task_id, 'note', p_note));
end; $$;

create or replace function public.ai_os_start_workflow(p_workflow uuid, p_input jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_wf public.ai_os_workflows; v_id uuid;
begin
  if not public.ai_os_allowed('create') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v_wf from public.ai_os_workflows where id = p_workflow and not archived and enabled;
  if v_wf.id is null then raise exception 'Workflow not found or disabled' using errcode = 'P0002'; end if;
  if jsonb_array_length(v_wf.steps) = 0 then raise exception 'Workflow has no steps'; end if;
  insert into public.ai_os_workflow_runs(workflow_id, workflow_version, steps_snapshot, input, triggered_by, created_by)
  values (v_wf.id, v_wf.version, v_wf.steps, coalesce(p_input,'{}'::jsonb), 'manual', auth.uid())
  returning id into v_id;
  perform public.ai_os_log('human','workflow.started','workflow_run',v_id::text,v_wf.name);
  return v_id;
end; $$;

create or replace function public.ai_os_cancel_workflow_run(p_run uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; v_parents uuid[];
begin
  if not public.ai_os_allowed('edit') then raise exception 'Access denied' using errcode = '42501'; end if;
  update public.ai_os_workflow_runs set status = 'cancelled', finished_at = now() where id = p_run and status = 'running';
  -- The run's step tasks and everything they delegated.
  with recursive tree as (
    select id from public.ai_os_tasks where workflow_run_id = p_run
    union select t.id from public.ai_os_tasks t join tree on t.parent_task_id = tree.id
  )
  select array_agg(id) into v_ids from tree;
  update public.ai_os_tasks set status = 'cancelled', finished_at = now(), error = coalesce(error, 'Workflow cancelled')
   where id = any(coalesce(v_ids, '{}'::uuid[])) and status in ('queued','running','awaiting_approval','waiting');
  update public.ai_os_approvals set status = 'cancelled'
   where task_id = any(coalesce(v_ids, '{}'::uuid[])) and status = 'pending';
  -- Parents outside the cancelled tree (a step started by another task) are woken.
  select array_agg(distinct t.parent_task_id) into v_parents from public.ai_os_tasks t
   where t.id = any(coalesce(v_ids, '{}'::uuid[])) and t.parent_task_id is not null
     and not (t.parent_task_id = any(v_ids));
  perform public.ai_os_wake_waiting_parents(v_parents);
  perform public.ai_os_log('human','workflow.cancelled','workflow_run',p_run::text,'Workflow run cancelled');
end; $$;

create or replace function public.ai_os_emit_event(p_type text, p_payload jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if not public.ai_os_allowed('create') then raise exception 'Access denied' using errcode = '42501'; end if;
  insert into public.ai_os_events(event_type, payload, source, created_by) values (p_type, coalesce(p_payload,'{}'::jsonb), 'manual', auth.uid())
  returning id into v_id;
  return v_id;
end; $$;

-- For CRM table triggers: `perform public.ai_os_emit_event_internal('job_card.created', to_jsonb(new));`
create or replace function public.ai_os_emit_event_internal(p_type text, p_payload jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.ai_os_events(event_type, payload, source) values (p_type, coalesce(p_payload,'{}'::jsonb), 'crm');
$$;
revoke all on function public.ai_os_emit_event_internal(text, jsonb) from public, anon, authenticated;

create or replace function public.ai_os_set_agent_paused(p_agent uuid, p_paused boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_os_allowed('edit') then raise exception 'Access denied' using errcode = '42501'; end if;
  update public.ai_control_agent_registry
     set status = case when p_paused then 'paused' else 'idle' end,
         status_detail = case when p_paused then 'Paused by user' else null end
   where id = p_agent;
  perform public.ai_os_log('human', case when p_paused then 'agent.paused' else 'agent.resumed' end, 'agent', p_agent::text, '');
end; $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Security configuration ('approve' right)
-- ─────────────────────────────────────────────────────────────────────────────
-- Validates an engine/connector secret reference.
create or replace function public.ai_os_valid_secret_env(p text)
returns boolean language sql immutable set search_path = '' as $$
  select p is not null and p ~ '^AI_OS_SECRET_[A-Z0-9_]{1,60}$';
$$;

-- Host of an https URL (lowercased), or null when the URL is not a plain https URL
-- (userinfo, non-https schemes and malformed hosts are rejected).
create or replace function public.ai_os_https_host(p_url text)
returns text language sql immutable set search_path = '' as $$
  select case when p_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?#]|$)' and p_url !~ '\s'
              then lower(substring(p_url from '^https://([A-Za-z0-9.-]+)')) end;
$$;

create or replace function public.ai_os_text_array(p jsonb, p_key text)
returns text[] language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p) <> 'array' or exists (select 1 from jsonb_array_elements(p) e where jsonb_typeof(e) <> 'string') then
    raise exception '% must be an array of strings', p_key using errcode = '22023';
  end if;
  return array(select distinct x from jsonb_array_elements_text(p) x order by x);
end; $$;

revoke all on function public.ai_os_valid_secret_env(text) from public, anon, authenticated;
revoke all on function public.ai_os_https_host(text) from public, anon, authenticated;
revoke all on function public.ai_os_text_array(jsonb, text) from public, anon, authenticated;

create or replace function public.ai_os_configure_agent(p_agent uuid, p_config jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_settings public.ai_os_settings;
  v_agent public.ai_control_agent_registry;
  k text;
  v_host text;
  v_ec jsonb;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then raise exception 'Configuration must be an object' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_config) loop
    if k not in ('approval_required','access','tools','can_delegate_to','can_message','execution_environment','engine_config','monthly_budget_usd') then
      raise exception 'Unknown agent setting: %', k using errcode = '22023';
    end if;
  end loop;
  select * into v_agent from public.ai_control_agent_registry where id = p_agent for update;
  if v_agent.id is null then raise exception 'Agent not found' using errcode = 'P0002'; end if;
  select * into v_settings from public.ai_os_settings where id = 1;

  if p_config ? 'approval_required' then
    v_agent.approval_required := array(select distinct x from unnest(public.ai_os_text_array(p_config->'approval_required','approval_required')
                                                                      || v_settings.mandatory_approvals) x order by x);
  end if;
  if p_config ? 'access' then
    if jsonb_typeof(p_config->'access') <> 'object' then raise exception 'access must be an object' using errcode = '22023'; end if;
    if p_config->'access' ? 'operations' then perform public.ai_os_text_array(p_config->'access'->'operations', 'access.operations'); end if;
    if p_config->'access' ? 'modules' then perform public.ai_os_text_array(p_config->'access'->'modules', 'access.modules'); end if;
    if p_config->'access' ? 'branches' and jsonb_typeof(p_config->'access'->'branches') <> 'array' then
      raise exception 'access.branches must be an array' using errcode = '22023';
    end if;
    if p_config->'access' ? 'include_contact_details' and jsonb_typeof(p_config->'access'->'include_contact_details') <> 'boolean' then
      raise exception 'access.include_contact_details must be a boolean' using errcode = '22023';
    end if;
    v_agent.access := p_config->'access';
  end if;
  if p_config ? 'tools' then v_agent.tools := public.ai_os_text_array(p_config->'tools', 'tools'); end if;
  if p_config ? 'can_delegate_to' then
    v_agent.can_delegate_to := array(select distinct x::uuid from unnest(public.ai_os_text_array(p_config->'can_delegate_to','can_delegate_to')) x);
  end if;
  if p_config ? 'can_message' then
    v_agent.can_message := array(select distinct x::uuid from unnest(public.ai_os_text_array(p_config->'can_message','can_message')) x);
  end if;
  if p_config ? 'execution_environment' then
    if jsonb_typeof(p_config->'execution_environment') <> 'string' then raise exception 'execution_environment must be text' using errcode = '22023'; end if;
    v_agent.execution_environment := p_config->>'execution_environment';
  end if;
  if p_config ? 'engine_config' then
    v_ec := p_config->'engine_config';
    if jsonb_typeof(v_ec) <> 'object' then raise exception 'engine_config must be an object' using errcode = '22023'; end if;
    if v_ec ? 'endpoint_url' and jsonb_typeof(v_ec->'endpoint_url') <> 'null' then
      v_host := case when jsonb_typeof(v_ec->'endpoint_url') = 'string' then public.ai_os_https_host(v_ec->>'endpoint_url') end;
      if v_host is null then raise exception 'engine endpoint_url must be an https URL' using errcode = '22023'; end if;
      if not (v_host = any(v_settings.allowed_engine_hosts)) then
        raise exception 'Engine host % is not in the allowed engine hosts', v_host using errcode = '42501';
      end if;
    end if;
    if v_ec ? 'secret_env' and jsonb_typeof(v_ec->'secret_env') <> 'null'
       and not (jsonb_typeof(v_ec->'secret_env') = 'string' and public.ai_os_valid_secret_env(v_ec->>'secret_env')) then
      raise exception 'secret_env must match AI_OS_SECRET_[A-Z0-9_]' using errcode = '22023';
    end if;
    v_agent.engine_config := v_ec;
  end if;
  if p_config ? 'monthly_budget_usd' then
    if jsonb_typeof(p_config->'monthly_budget_usd') <> 'number' then raise exception 'monthly_budget_usd must be a number' using errcode = '22023'; end if;
    v_agent.monthly_budget_usd := (p_config->>'monthly_budget_usd')::numeric;
  end if;

  update public.ai_control_agent_registry
     set approval_required = v_agent.approval_required, access = v_agent.access, tools = v_agent.tools,
         can_delegate_to = v_agent.can_delegate_to, can_message = v_agent.can_message,
         execution_environment = v_agent.execution_environment, engine_config = v_agent.engine_config,
         monthly_budget_usd = v_agent.monthly_budget_usd
   where id = p_agent;
  perform public.ai_os_log('human', 'agent.configured', 'agent', p_agent::text, v_agent.name,
                           jsonb_build_object('changed', (select jsonb_agg(x order by x) from jsonb_object_keys(p_config) x)));
end; $$;

create or replace function public.ai_os_configure_connector(p_connector uuid, p_patch jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_connectors; k text;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then raise exception 'Patch must be an object' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('enabled','endpoint_url','secret_env','config') then
      raise exception 'Unknown connector setting: %', k using errcode = '22023';
    end if;
  end loop;
  select * into v from public.ai_os_connectors where id = p_connector for update;
  if v.id is null then raise exception 'Connector not found' using errcode = 'P0002'; end if;
  if p_patch ? 'enabled' then
    if jsonb_typeof(p_patch->'enabled') <> 'boolean' then raise exception 'enabled must be a boolean' using errcode = '22023'; end if;
    v.enabled := (p_patch->>'enabled')::boolean;
  end if;
  if p_patch ? 'endpoint_url' then
    if jsonb_typeof(p_patch->'endpoint_url') = 'null' then v.endpoint_url := null;
    elsif jsonb_typeof(p_patch->'endpoint_url') = 'string' and public.ai_os_https_host(p_patch->>'endpoint_url') is not null then
      v.endpoint_url := p_patch->>'endpoint_url';
    else raise exception 'endpoint_url must be an https URL' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'secret_env' then
    if jsonb_typeof(p_patch->'secret_env') = 'null' then v.secret_env := null;
    elsif jsonb_typeof(p_patch->'secret_env') = 'string' and public.ai_os_valid_secret_env(p_patch->>'secret_env') then
      v.secret_env := p_patch->>'secret_env';
    else raise exception 'secret_env must match AI_OS_SECRET_[A-Z0-9_]' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'config' then
    if jsonb_typeof(p_patch->'config') <> 'object' then raise exception 'config must be an object' using errcode = '22023'; end if;
    v.config := p_patch->'config';
  end if;
  update public.ai_os_connectors set enabled = v.enabled, endpoint_url = v.endpoint_url, secret_env = v.secret_env, config = v.config
   where id = p_connector;
  perform public.ai_os_log('human', 'connector.configured', 'connector', p_connector::text, v.name,
                           jsonb_build_object('changed', (select jsonb_agg(x order by x) from jsonb_object_keys(p_patch) x)));
end; $$;

create or replace function public.ai_os_update_security_settings(p_patch jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_settings; k text; v_hosts text[]; v_g jsonb;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then raise exception 'Patch must be an object' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('mandatory_approvals','allowed_engine_hosts','guardrails') then
      raise exception 'Unknown security setting: %', k using errcode = '22023';
    end if;
  end loop;
  select * into v from public.ai_os_settings where id = 1 for update;
  if p_patch ? 'mandatory_approvals' then
    v.mandatory_approvals := public.ai_os_text_array(p_patch->'mandatory_approvals', 'mandatory_approvals');
    if not (v.mandatory_approvals <@ '{external_send,crm_write,github_write,delete,payment}'::text[]) then
      raise exception 'mandatory_approvals may contain only external_send, crm_write, github_write, delete, payment' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'allowed_engine_hosts' then
    v_hosts := public.ai_os_text_array(p_patch->'allowed_engine_hosts', 'allowed_engine_hosts');
    if exists (select 1 from unnest(v_hosts) h
               where h !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$' or char_length(h) > 253) then
      raise exception 'allowed_engine_hosts must be lowercase host names' using errcode = '22023';
    end if;
    v.allowed_engine_hosts := v_hosts;
  end if;
  if p_patch ? 'guardrails' then
    if jsonb_typeof(p_patch->'guardrails') <> 'object' then raise exception 'guardrails must be an object' using errcode = '22023'; end if;
    v_g := v.guardrails || (p_patch->'guardrails');
    for k in select jsonb_object_keys(v_g) loop
      if k not in ('enabled','block_contact_details','block_price_commitments','max_chars') then
        raise exception 'Unknown guardrail: %', k using errcode = '22023';
      end if;
    end loop;
    if jsonb_typeof(v_g->'enabled') is distinct from 'boolean' or jsonb_typeof(v_g->'block_contact_details') is distinct from 'boolean'
       or jsonb_typeof(v_g->'block_price_commitments') is distinct from 'boolean' then
      raise exception 'guardrail flags must be booleans' using errcode = '22023';
    end if;
    if jsonb_typeof(v_g->'max_chars') is distinct from 'number' or (v_g->>'max_chars') !~ '^[0-9]+$'
       or (v_g->>'max_chars')::bigint not between 100 and 20000 then
      raise exception 'guardrails.max_chars must be an integer between 100 and 20000' using errcode = '22023';
    end if;
    v.guardrails := v_g;
  end if;
  update public.ai_os_settings
     set mandatory_approvals = v.mandatory_approvals, allowed_engine_hosts = v.allowed_engine_hosts, guardrails = v.guardrails
   where id = 1;
  -- A newly mandatory approval applies to every agent at once (the trigger unions it in).
  if p_patch ? 'mandatory_approvals' then
    update public.ai_control_agent_registry a set approval_required = a.approval_required
     where not (a.approval_required @> v.mandatory_approvals);
  end if;
  perform public.ai_os_log('human', 'settings.security_updated', 'settings', '1', 'Security settings updated',
                           jsonb_build_object('changed', (select jsonb_agg(x order by x) from jsonb_object_keys(p_patch) x)));
end; $$;

-- Spend this month (Asia/Kolkata calendar month), aggregated on the server.
create or replace function public.ai_os_month_spend()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date; v_from timestamptz;
begin
  if not public.ai_os_allowed('view') then raise exception 'Access denied' using errcode = '42501'; end if;
  v_from := v_month::timestamp at time zone 'Asia/Kolkata';
  return jsonb_build_object(
    'month_start', v_month,
    'org_usd', (select coalesce(sum(u.cost_usd), 0) from public.ai_os_usage u where u.created_at >= v_from),
    'agents', coalesce((select jsonb_object_agg(x.agent_id::text, x.usd)
                          from (select u.agent_id, sum(u.cost_usd) as usd from public.ai_os_usage u
                                 where u.created_at >= v_from and u.agent_id is not null group by u.agent_id) x), '{}'::jsonb));
end; $$;

do $$
declare f text;
begin
  foreach f in array array['ai_os_create_task(uuid,text,text,integer,jsonb)','ai_os_start_conversation(text,text,uuid[],uuid)',
                           'ai_os_post_message(uuid,text,uuid[])','ai_os_cancel_task(uuid)','ai_os_retry_task(uuid)',
                           'ai_os_decide_approval(uuid,boolean,text)','ai_os_start_workflow(uuid,jsonb)',
                           'ai_os_cancel_workflow_run(uuid)','ai_os_emit_event(text,jsonb)','ai_os_set_agent_paused(uuid,boolean)',
                           'ai_os_configure_agent(uuid,jsonb)','ai_os_configure_connector(uuid,jsonb)',
                           'ai_os_update_security_settings(jsonb)','ai_os_month_spend()']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Runner-only functions (service role)
-- ─────────────────────────────────────────────────────────────────────────────
-- Atomically claims queued tasks for agents served by the given environments.
create or replace function public.ai_os_runner_claim_tasks(p_runner text, p_environments text[], p_limit integer default 1)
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
     order by q.priority desc, q.created_at
     for update of q skip locked
     limit greatest(1, least(coalesce(p_limit,1), 20)))
  returning t.*;
end; $$;

-- Re-queues (or fails) tasks whose runner stopped sending heartbeats.
create or replace function public.ai_os_runner_recover_stale(p_stale_seconds integer default 120)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.ai_os_tasks t
     set status = case when t.attempts >= t.max_attempts then 'failed' else 'queued' end,
         error = case when t.attempts >= t.max_attempts then 'Execution server stopped responding' else t.error end,
         finished_at = case when t.attempts >= t.max_attempts then now() else null end,
         runner_id = null
   where t.status = 'running'
     and t.claimed_at < now() - make_interval(secs => p_stale_seconds)
     and (
       -- The runner that claimed it stopped sending heartbeats ...
       not exists (select 1 from public.ai_os_runners r where r.id = t.runner_id
                   and r.last_heartbeat_at > now() - make_interval(secs => p_stale_seconds))
       -- ... or it is a serverless runner (one id, many short invocations) and the
       -- invocation that claimed it has certainly been terminated by its host.
       or exists (select 1 from public.ai_os_runners r where r.id = t.runner_id
                  and (r.capabilities->>'max_task_seconds') ~ '^[0-9]{1,5}$'
                  and t.claimed_at < now() - make_interval(secs => (r.capabilities->>'max_task_seconds')::integer + 30))
     );
  get diagnostics n = row_count;
  update public.ai_os_approvals set status = 'expired' where status = 'pending' and expires_at < now();
  update public.ai_os_tasks t set status = 'failed', error = 'Approval expired', finished_at = now()
   where t.status = 'awaiting_approval'
     and exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status = 'expired')
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status = 'pending');
  -- A rejected workflow-step gate fails the step.
  update public.ai_os_tasks t set status = 'failed', error = 'Rejected by approver', finished_at = now()
   where t.status = 'awaiting_approval'
     and exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.kind = 'workflow_step' and a.status = 'rejected')
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status = 'pending');
  -- Every approval decided but the task never resumed (e.g. concurrent decisions):
  -- re-queue it. A workflow step needs an approved gate; tool-call tasks resume
  -- with the decisions handed back to the agent.
  update public.ai_os_tasks t set status = 'queued'
   where t.status = 'awaiting_approval'
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status in ('pending','expired'))
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.kind = 'workflow_step' and a.status = 'rejected')
     and case when t.kind = 'workflow_step'
              then exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.kind = 'workflow_step' and a.status = 'approved')
              else exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status in ('approved','rejected')) end;
  -- A gated workflow step whose approval request was never written (the runner
  -- stopped between the two inserts) gets its approval now.
  insert into public.ai_os_approvals(task_id, agent_id, kind, action, summary, payload)
  select t.id, t.agent_id, 'workflow_step', 'workflow_step',
         left(format('Start workflow step "%s": %s', t.title, left(t.instruction, 500)), 4000),
         jsonb_build_object('run_id', t.workflow_run_id, 'step', t.workflow_step_key)
    from public.ai_os_tasks t
   where t.status = 'awaiting_approval' and t.kind = 'workflow_step'
     and t.created_at < now() - make_interval(secs => greatest(p_stale_seconds, 60))
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id);
  -- Parents waiting on children that have all finished (whatever ended them).
  perform public.ai_os_wake_waiting_parents(array(select p.id from public.ai_os_tasks p where p.status = 'waiting'));
  update public.ai_os_runners set status = 'offline'
   where status <> 'offline' and last_heartbeat_at < now() - make_interval(secs => p_stale_seconds);
  delete from public.ai_os_runners where status = 'offline' and last_heartbeat_at < now() - interval '7 days';
  return n;
end; $$;

-- Posts an agent message. Idempotent on client_txn_id ('task:<id>:<n>'),
-- refused in frozen/archived conversations, and counts toward the loop guard.
create or replace function public.ai_os_runner_post_agent_message(p_conversation uuid, p_agent uuid, p_task uuid, p_body text,
                                                                 p_client_txn_id text, p_metadata jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_conv public.ai_os_conversations; v_id uuid; v_label text;
begin
  select * into v_conv from public.ai_os_conversations where id = p_conversation for update;
  if v_conv.id is null then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if p_client_txn_id is not null then
    select m.id into v_id from public.ai_os_messages m
     where m.conversation_id = p_conversation and m.sender_agent_id = p_agent and m.client_txn_id = p_client_txn_id;
    if v_id is not null then return v_id; end if;
  end if;
  if v_conv.frozen_at is not null or v_conv.archived then
    raise exception 'conversation_read_only' using errcode = 'P0001';
  end if;
  select a.name into v_label from public.ai_control_agent_registry a where a.id = p_agent;
  if not found then raise exception 'Agent not found' using errcode = 'P0002'; end if;
  insert into public.ai_os_messages(conversation_id, sender_type, sender_agent_id, sender_label, body, task_id, metadata, client_txn_id)
  values (p_conversation, 'agent', p_agent, v_label, p_body, p_task, coalesce(p_metadata, '{}'::jsonb), p_client_txn_id)
  returning id into v_id;
  update public.ai_os_conversations
     set last_message_at = now(), agent_turns_without_human = agent_turns_without_human + 1
   where id = p_conversation;
  return v_id;
end; $$;

-- Claims unprocessed events (at-most-once per runner fleet).
create or replace function public.ai_os_runner_claim_events(p_runner text, p_limit integer default 50)
returns setof public.ai_os_events language plpgsql security definer set search_path = '' as $$
begin
  if not (select s.execution_enabled from public.ai_os_settings s where s.id = 1) then return; end if;
  return query
  update public.ai_os_events e set processed_at = now(), processed_by = p_runner
   where e.id in (select x.id from public.ai_os_events x where x.processed_at is null order by x.id
                  for update skip locked limit greatest(1, least(coalesce(p_limit,50), 500)))
  returning e.*;
end; $$;

do $$
declare f text;
begin
  foreach f in array array['ai_os_runner_claim_tasks(text,text[],integer)','ai_os_runner_recover_stale(integer)',
                           'ai_os_runner_claim_events(text,integer)',
                           'ai_os_runner_post_agent_message(uuid,uuid,uuid,text,text,jsonb)']
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Live updates for chat, task board and approvals.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.ai_os_messages; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.ai_os_tasks; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.ai_os_approvals; exception when duplicate_object then null; end;
  end if;
end $$;

-- Seed department rooms.
insert into public.ai_os_rooms(name, department, description, created_by) values
  ('Management Room','Management','Leadership agents: COO, reporting and cross-department coordination.', null),
  ('Service Room','Service','Job cards, service bookings, complaints and customer follow-ups.', null),
  ('Bodyshop Room','Service','Accident repairs, surveys, insurance approvals and settlements.', null),
  ('Parts Room','Stock','Parts stock, orders and pending part requests.', null),
  ('Accounts Room','Accounts','Invoices, credit, insurance recoveries and reconciliation.', null),
  ('IT Room','IT','Development, QA and CRM maintenance agents.', null)
on conflict (name) do nothing;

-- Seed the built-in CRM connector (read-only, enabled) and placeholders for the rest (disabled).
insert into public.ai_os_connectors(key, name, kind, config, enabled, created_by) values
  ('crm','Techwheels CRM (read-only)','crm','{"description":"Read-only access to CRM modules, scoped by each agent''s branch and module rights."}', true, null),
  ('browser','Web browser (read-only)','browser','{"max_bytes":200000}', false, null),
  ('gmail','Gmail / email','gmail','{"from":"","via":"send-email edge function"}', false, null),
  ('github','GitHub','github','{"repo":"Firstmobital/TECHWHEELS-WEB"}', false, null)
on conflict (key) do nothing;
