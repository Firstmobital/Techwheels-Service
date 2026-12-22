-- Techwheels AI OS — serverless execution dispatch.
--
-- The `ai-os-runner` Edge Function is the default execution server. It is
-- started by:
--   * a pg_cron tick every minute (schedules, continuous agents, recovery), and
--   * a debounced pg_net "kick" whenever work is queued (new task, a task
--     re-queued after an approval or a yield, a new event, a new workflow run).
--
-- Security
--   * The function is deployed without JWT verification and authenticates calls
--     with a random key held in Supabase Vault (`ai_os_runner_key`). Only the
--     database (pg_net) and the service role can read or check it.
--   * The URL the key is sent to is pinned by a CHECK constraint to this
--     project's own `ai-os-runner` function, and the table holding it has no
--     grants for anon/authenticated, so nobody can redirect the key elsewhere.
--   * Nothing is dispatched while ai_os_settings.execution_enabled is false.
--   * pg_cron, pg_net and Vault are optional: without them (local Postgres) the
--     functions become no-ops and a self-hosted agent-server polls instead.

create table if not exists public.ai_os_dispatch (
  id smallint primary key default 1 check (id = 1),
  runner_url text check (runner_url is null or runner_url ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/ai-os-runner$'),
  debounce_seconds integer not null default 10 check (debounce_seconds between 0 and 300),
  last_kick_at timestamptz,
  last_kick_reason text,
  kicks bigint not null default 0,
  recent_requests bigint[] not null default '{}'::bigint[],  -- pg_net request ids, newest first (System Health)
  updated_at timestamptz not null default now()
);
insert into public.ai_os_dispatch (id) values (1) on conflict (id) do nothing;
alter table public.ai_os_dispatch enable row level security;
revoke all on public.ai_os_dispatch from public, anon, authenticated;

-- Runner key in Vault (generated once, never leaves the database except in the
-- request header pg_net sends to the pinned runner URL).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'vault')
     and not exists (select 1 from vault.secrets where name = 'ai_os_runner_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'ai_os_runner_key',
                                'Authenticates pg_net calls to the ai-os-runner Edge Function');
  end if;
end $$;

create or replace function public.ai_os_runner_key_matches(p_key text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_secret text;
begin
  if p_key is null or length(p_key) < 32 or length(p_key) > 200 then return false; end if;
  if not exists (select 1 from pg_namespace where nspname = 'vault') then return false; end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1' into v_secret using 'ai_os_runner_key';
  if v_secret is null then return false; end if;
  -- Compare digests so the comparison time does not depend on a shared prefix.
  return extensions.digest(p_key, 'sha256') = extensions.digest(v_secret, 'sha256');
end; $$;
revoke all on function public.ai_os_runner_key_matches(text) from public, anon, authenticated;
grant execute on function public.ai_os_runner_key_matches(text) to service_role;

-- pg_net + Vault present? (Absent on plain Postgres, where a self-hosted runner polls.)
create or replace function public.ai_os_dispatch_available()
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'net' and p.proname = 'http_post')
     and exists (select 1 from pg_catalog.pg_namespace where nspname = 'vault');
$$;
revoke all on function public.ai_os_dispatch_available() from public, anon;

-- Starts the runner. Debounced: concurrent or rapid kicks collapse into one call.
-- Never raises, so it can run inside any business transaction.
create or replace function public.ai_os_kick_runner(p_reason text default 'manual', p_force boolean default false)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_dispatch; v_key text; v_req bigint;
begin
  if not coalesce((select s.execution_enabled from public.ai_os_settings s where s.id = 1), false) then return false; end if;
  if not public.ai_os_dispatch_available() then return false; end if;
  begin
    select * into v from public.ai_os_dispatch d where d.id = 1 for update skip locked;
    if not found or v.runner_url is null then return false; end if;  -- another transaction is kicking
    if not p_force and v.last_kick_at is not null
       and v.last_kick_at > now() - make_interval(secs => v.debounce_seconds) then return false; end if;
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1' into v_key using 'ai_os_runner_key';
    if v_key is null then return false; end if;
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 5000)'
      into v_req
      using v.runner_url,
            jsonb_build_object('reason', left(coalesce(p_reason, 'manual'), 60)),
            jsonb_build_object('Content-Type', 'application/json', 'x-ai-os-runner-key', v_key);
    update public.ai_os_dispatch
       set last_kick_at = now(), last_kick_reason = left(coalesce(p_reason, 'manual'), 60), kicks = kicks + 1, updated_at = now(),
           recent_requests = (array_prepend(v_req, recent_requests))[1:20]
     where id = 1;
    return true;
  exception when others then
    raise warning 'ai_os_kick_runner: %', sqlerrm;
    return false;
  end;
end; $$;
revoke all on function public.ai_os_kick_runner(text, boolean) from public, anon, authenticated;
grant execute on function public.ai_os_kick_runner(text, boolean) to service_role;

-- Statement-level triggers: one kick per statement, whatever the row count.
create or replace function public.ai_os_kick_on_queued_tasks()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from new_rows r where r.status = 'queued') then
    perform public.ai_os_kick_runner('task');
  end if;
  return null;
end; $$;

create or replace function public.ai_os_kick_on_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.ai_os_kick_runner(tg_table_name);
  return null;
end; $$;
revoke all on function public.ai_os_kick_on_queued_tasks() from public, anon, authenticated;
revoke all on function public.ai_os_kick_on_insert() from public, anon, authenticated;

drop trigger if exists ai_os_tasks_kick_insert on public.ai_os_tasks;
create trigger ai_os_tasks_kick_insert after insert on public.ai_os_tasks
  referencing new table as new_rows for each statement execute function public.ai_os_kick_on_queued_tasks();
drop trigger if exists ai_os_tasks_kick_update on public.ai_os_tasks;
create trigger ai_os_tasks_kick_update after update on public.ai_os_tasks
  referencing new table as new_rows for each statement execute function public.ai_os_kick_on_queued_tasks();
drop trigger if exists ai_os_events_kick on public.ai_os_events;
create trigger ai_os_events_kick after insert on public.ai_os_events
  for each statement execute function public.ai_os_kick_on_insert();
drop trigger if exists ai_os_workflow_runs_kick on public.ai_os_workflow_runs;
create trigger ai_os_workflow_runs_kick after insert on public.ai_os_workflow_runs
  for each statement execute function public.ai_os_kick_on_insert();

-- Every minute: schedules, continuous agents, stale-task recovery.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'ai-os-runner-tick';
    perform cron.schedule('ai-os-runner-tick', '* * * * *', $cron$select public.ai_os_kick_runner('cron', true)$cron$);
  end if;
end $$;

-- Settings page: dispatch health and a manual "run now".
create or replace function public.ai_os_dispatch_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v public.ai_os_dispatch; v_cron boolean := false; v_key boolean := false;
begin
  if not public.ai_os_allowed('view') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v from public.ai_os_dispatch where id = 1;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute 'select exists (select 1 from cron.job where jobname = $1 and active)' into v_cron using 'ai-os-runner-tick';
  end if;
  if exists (select 1 from pg_namespace where nspname = 'vault') then
    execute 'select exists (select 1 from vault.secrets where name = $1)' into v_key using 'ai_os_runner_key';
  end if;
  return jsonb_build_object(
    'configured', v.runner_url is not null and v_key and public.ai_os_dispatch_available(),
    'cron', v_cron,
    'last_kick_at', v.last_kick_at,
    'last_kick_reason', v.last_kick_reason,
    'kicks', v.kicks);
end; $$;
revoke all on function public.ai_os_dispatch_status() from public, anon;
grant execute on function public.ai_os_dispatch_status() to authenticated;

create or replace function public.ai_os_run_now()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_os_allowed('edit') then raise exception 'Access denied' using errcode = '42501'; end if;
  perform public.ai_os_log('human', 'runner.kicked', 'runner', 'supabase-edge', 'Execution server started manually');
  return public.ai_os_kick_runner('manual', true);
end; $$;
revoke all on function public.ai_os_run_now() from public, anon;
grant execute on function public.ai_os_run_now() to authenticated;
