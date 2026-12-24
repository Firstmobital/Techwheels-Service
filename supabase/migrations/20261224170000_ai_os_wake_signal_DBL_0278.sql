-- DBL-0278 — AI OS wake signal: the execution servers sleep until there is work.
--
-- Until now each long-running runner polled for tasks, events, workflow runs,
-- provider operations and browser commands every 1.5-6 seconds, day and night
-- (about 16,000 requests an hour with nothing to do). These triggers send a
-- small message on the private Realtime channel `ai-os:wake` instead; the
-- runner (agent-server/src/wake.js) polls only while it is awake.
--
-- * The message carries only a reason, never data. The channel is private and no
--   policy opens it, so only the service role can listen or send.
-- * Statement-level and filtered: ordinary task and agent updates send nothing.
-- * Never raises: a failed signal cannot fail the change that caused it (the
--   runner also sweeps every 5 minutes, and every 15 seconds without signals).
-- * Without Realtime (plain Postgres) it does nothing.
-- New functions and triggers only; no table, data or existing function changes.
-- Safe in either order with the runner's deploy: an old runner ignores it.
-- Rollback: supabase/sql_checks/rollback/20261224170000_ai_os_wake_signal_rollback_DBL_0278.sql

begin;
set local lock_timeout = '5s';

create or replace function public.ai_os_wake_signal(p_reason text, p_extra jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then return; end if;
  execute 'select realtime.send($1, $2, $3, true)'
    using coalesce(p_extra, '{}'::jsonb) || jsonb_build_object('reason', left(p_reason, 60)), 'wake', 'ai-os:wake';
exception when others then
  raise warning 'ai_os_wake_signal: %', sqlerrm;
end; $$;

-- The runner sends itself a ping through the whole path to know signals arrive.
create or replace function public.ai_os_wake_ping(p_nonce text)
returns void language sql security definer set search_path = '' as $$
  select public.ai_os_wake_signal('ping', jsonb_build_object('nonce', left(p_nonce, 200)));
$$;

create or replace function public.ai_os_wake_on_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_wake boolean := false;
begin
  if tg_table_name = 'ai_os_tasks' then
    if tg_op = 'INSERT' then
      v_wake := exists (select 1 from new_rows n where n.status = 'queued');
    else
      -- Queued again (approval, resume, retry), or a workflow step that ended.
      v_wake := exists (select 1 from new_rows n join old_rows o on o.id = n.id
                         where n.status is distinct from o.status
                           and (n.status = 'queued'
                                or (n.workflow_run_id is not null and n.status in ('completed', 'failed', 'cancelled'))));
    end if;
  elsif tg_table_name = 'ai_os_schedules' then
    -- Not planned yet: new, edited or switched on.
    if tg_op = 'INSERT' then
      v_wake := exists (select 1 from new_rows n where n.enabled);
    else
      v_wake := exists (select 1 from new_rows n join old_rows o on o.id = n.id
                         where n.enabled and (not o.enabled or (n.next_run_at is null and o.next_run_at is not null)));
    end if;
  elsif tg_table_name = 'ai_os_browser_sessions' then
    -- Someone is watching the live view (extended every few seconds by the page).
    if tg_op = 'INSERT' then
      v_wake := exists (select 1 from new_rows n where n.watch_until > now());
    else
      v_wake := exists (select 1 from new_rows n join old_rows o on o.agent_id = n.agent_id
                         where n.watch_until > now() and n.watch_until is distinct from o.watch_until);
    end if;
  elsif tg_table_name = 'ai_control_agent_registry' then
    -- Work that was waiting may be allowed now. The runner's own status
    -- updates (idle, working) send nothing.
    v_wake := exists (select 1 from new_rows n join old_rows o on o.id = n.id
                       where not n.archived
                         and (o.archived
                              or (o.status = 'paused' and n.status <> 'paused')
                              or n.execution_environment is distinct from o.execution_environment
                              or n.execution_mode is distinct from o.execution_mode
                              or n.provider_account_id is distinct from o.provider_account_id));
  elsif tg_table_name = 'ai_os_settings' then
    v_wake := exists (select 1 from new_rows n join old_rows o on o.id = n.id
                       where n.execution_enabled is distinct from o.execution_enabled);
    if v_wake then perform public.ai_os_wake_signal('settings'); end if;
    return null;
  else -- events, workflow runs, provider operations, browser commands: any insert
    v_wake := exists (select 1 from new_rows);
  end if;
  if v_wake then perform public.ai_os_wake_signal(tg_table_name::text); end if;
  return null;
exception when others then
  raise warning 'ai_os_wake_on_change (%): %', tg_table_name, sqlerrm;
  return null;
end; $$;

revoke all on function public.ai_os_wake_signal(text, jsonb) from public, anon, authenticated;
revoke all on function public.ai_os_wake_ping(text) from public, anon, authenticated;
revoke all on function public.ai_os_wake_on_change() from public, anon, authenticated;
grant execute on function public.ai_os_wake_ping(text) to service_role;

do $$
declare t text;
begin
  foreach t in array array['ai_os_tasks', 'ai_os_events', 'ai_os_workflow_runs', 'ai_os_provider_ops',
                           'ai_os_browser_commands', 'ai_os_browser_sessions', 'ai_os_schedules'] loop
    execute format('drop trigger if exists ai_os_wake_insert on public.%I', t);
    execute format('create trigger ai_os_wake_insert after insert on public.%I referencing new table as new_rows
                    for each statement execute function public.ai_os_wake_on_change()', t);
  end loop;
  foreach t in array array['ai_os_tasks', 'ai_os_browser_sessions', 'ai_os_schedules', 'ai_os_settings',
                           'ai_control_agent_registry'] loop
    execute format('drop trigger if exists ai_os_wake_update on public.%I', t);
    execute format('create trigger ai_os_wake_update after update on public.%I referencing old table as old_rows new table as new_rows
                    for each statement execute function public.ai_os_wake_on_change()', t);
  end loop;
end $$;

commit;
