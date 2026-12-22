-- AI OS safety infrastructure for imported agents (all agents, not only BookingEV):
--   1. Queue watching: held/ignored rows, a record of every row already seen
--      (one notification and one pre-check per row version), and paused agents
--      may still run the watcher's read-only pre-checks.
--   2. Transaction ledger: one live record per (subject, kind), so the same
--      sales order / payment / quote can never be raised twice, including after
--      a crash or browser recovery (an interrupted step becomes 'unknown' and
--      blocks until a person clears it).
--   3. Credential leases: one agent at a time may hold a signed-in session for a
--      shared login (no simultaneous DMS sessions).

-- ── 1. Queue watching ──
create table if not exists public.ai_os_queue_holds (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  scope text not null,
  row_key text not null,
  kind text not null default 'hold' check (kind in ('hold', 'ignore')),
  reason text not null default '',
  -- Values the hold was placed against (e.g. crm_opty_id, child_vc). A 'hold'
  -- lifts by itself when the row no longer matches them; null = until lifted.
  snapshot jsonb,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_reason text
);
create unique index if not exists ai_os_queue_holds_active_uq on public.ai_os_queue_holds(agent_id, scope, row_key) where active;
alter table public.ai_os_queue_holds enable row level security;
drop policy if exists ai_os_queue_holds_read on public.ai_os_queue_holds;
create policy ai_os_queue_holds_read on public.ai_os_queue_holds for select to authenticated using ((select public.ai_os_allowed('view')));
-- Staff read through RLS only: no writes, truncate or triggers from clients.
revoke all on public.ai_os_queue_holds from anon, authenticated;
grant select on public.ai_os_queue_holds to authenticated;

create table if not exists public.ai_os_watch_seen (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  scope text not null,
  row_key text not null,
  fingerprint text not null,
  row_data jsonb not null default '{}',
  task_id uuid references public.ai_os_tasks(id) on delete set null,
  notified_at timestamptz,
  result_notified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (agent_id, scope, row_key, fingerprint)
);
create index if not exists ai_os_watch_seen_open_idx on public.ai_os_watch_seen(agent_id) where result_notified_at is null;
alter table public.ai_os_watch_seen enable row level security;
drop policy if exists ai_os_watch_seen_read on public.ai_os_watch_seen;
create policy ai_os_watch_seen_read on public.ai_os_watch_seen for select to authenticated using ((select public.ai_os_allowed('view')));
-- Staff read through RLS only: no writes, truncate or triggers from clients.
revoke all on public.ai_os_watch_seen from anon, authenticated;
grant select on public.ai_os_watch_seen to authenticated;

create or replace function public.ai_os_queue_hold(p_agent_id uuid, p_scope text, p_row_key text, p_kind text default 'hold', p_reason text default '', p_snapshot jsonb default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can hold queue rows'; end if;
  if p_kind not in ('hold', 'ignore') then raise exception 'kind must be hold or ignore'; end if;
  update public.ai_os_queue_holds set active = false, lifted_at = now(), lifted_reason = 'replaced'
   where agent_id = p_agent_id and scope = p_scope and row_key = p_row_key and active;
  insert into public.ai_os_queue_holds(agent_id, scope, row_key, kind, reason, snapshot)
  values (p_agent_id, p_scope, p_row_key, p_kind, left(coalesce(p_reason, ''), 500), p_snapshot) returning id into v_id;
  insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary)
  values ('user', auth.uid(), 'queue.' || p_kind, 'agent', p_agent_id::text, p_scope || ' row ' || p_row_key || ': ' || left(coalesce(p_reason, ''), 300));
  return v_id;
end $$;
revoke all on function public.ai_os_queue_hold(uuid, text, text, text, text, jsonb) from public, anon;
grant execute on function public.ai_os_queue_hold(uuid, text, text, text, text, jsonb) to authenticated;

create or replace function public.ai_os_queue_lift(p_hold_id uuid, p_reason text default '')
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can lift holds'; end if;
  update public.ai_os_queue_holds set active = false, lifted_at = now(), lifted_reason = left(coalesce(nullif(p_reason, ''), 'lifted by a person'), 300)
   where id = p_hold_id and active;
end $$;
revoke all on function public.ai_os_queue_lift(uuid, text) from public, anon;
grant execute on function public.ai_os_queue_lift(uuid, text) to authenticated;

-- A paused agent still runs the watcher's read-only pre-checks (the agent
-- server refuses every action that would need approval in such a task). All
-- other work of a paused agent stays queued.
create or replace function public.ai_os_runner_claim_tasks(p_runner text, p_environments text[], p_limit integer, p_host text)
 returns setof public.ai_os_tasks
 language plpgsql security definer set search_path to ''
as $function$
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
       and not a.archived
       and (a.status <> 'paused'
            or (coalesce(q.input->>'read_only', '') = 'true' and q.input ? 'watch'))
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
end; $function$;

-- ── 2. Transaction ledger ──
create table if not exists public.ai_os_txn_ledger (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  task_id uuid references public.ai_os_tasks(id) on delete set null,
  approval_id uuid,
  subject text not null,          -- e.g. 'opty:7-999Y6RJ9'
  kind text not null,             -- e.g. 'sales_order', 'payment', 'quote'
  status text not null default 'started' check (status in ('started', 'done', 'unknown', 'cleared')),
  detail jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  cleared_by uuid,
  cleared_reason text
);
create unique index if not exists ai_os_txn_ledger_live_uq on public.ai_os_txn_ledger(lower(subject), kind) where status in ('started', 'done', 'unknown');
alter table public.ai_os_txn_ledger enable row level security;
drop policy if exists ai_os_txn_ledger_read on public.ai_os_txn_ledger;
create policy ai_os_txn_ledger_read on public.ai_os_txn_ledger for select to authenticated using ((select public.ai_os_allowed('view')));
-- Staff read through RLS only: no writes, truncate or triggers from clients.
revoke all on public.ai_os_txn_ledger from anon, authenticated;
grant select on public.ai_os_txn_ledger to authenticated;

-- A person confirms what happened to an interrupted ('unknown') step, or
-- releases a finished one (e.g. a cancelled order that must be raised again).
create or replace function public.ai_os_txn_clear(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can clear ledger entries'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why this entry is cleared'; end if;
  update public.ai_os_txn_ledger set status = 'cleared', cleared_by = auth.uid(), cleared_reason = left(p_reason, 500), updated_at = now()
   where id = p_id and status <> 'cleared';
  insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary)
  values ('user', auth.uid(), 'txn.cleared', 'txn', p_id::text, left(p_reason, 300));
end $$;
revoke all on function public.ai_os_txn_clear(uuid, text) from public, anon;
grant execute on function public.ai_os_txn_clear(uuid, text) to authenticated;

-- ── 3. Credential leases ──
create table if not exists public.ai_os_credential_leases (
  name text primary key,
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  task_id uuid,
  acquired_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table public.ai_os_credential_leases enable row level security;
drop policy if exists ai_os_credential_leases_read on public.ai_os_credential_leases;
create policy ai_os_credential_leases_read on public.ai_os_credential_leases for select to authenticated using ((select public.ai_os_allowed('view')));
-- Staff read through RLS only: no writes, truncate or triggers from clients.
revoke all on public.ai_os_credential_leases from anon, authenticated;
grant select on public.ai_os_credential_leases to authenticated;

-- Take or renew the lease. Returns the holder: the caller when granted, else
-- the agent that holds it (the caller must not sign in).
create or replace function public.ai_os_credential_lease(p_name text, p_agent_id uuid, p_task_id uuid, p_seconds integer default 900)
returns table(lease_granted boolean, lease_holder uuid, lease_expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare v_exp timestamptz := now() + make_interval(secs => greatest(60, least(coalesce(p_seconds, 900), 3600)));
begin
  insert into public.ai_os_credential_leases as l(name, agent_id, task_id, expires_at)
  values (p_name, p_agent_id, p_task_id, v_exp)
  on conflict (name) do update set agent_id = excluded.agent_id, task_id = excluded.task_id, expires_at = excluded.expires_at,
    acquired_at = case when l.agent_id = excluded.agent_id then l.acquired_at else now() end
   where l.agent_id = excluded.agent_id or l.expires_at < now();
  return query select l.agent_id = p_agent_id, l.agent_id, l.expires_at from public.ai_os_credential_leases l where l.name = p_name;
end $$;
revoke all on function public.ai_os_credential_lease(text, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.ai_os_credential_lease(text, uuid, uuid, integer) to service_role;
