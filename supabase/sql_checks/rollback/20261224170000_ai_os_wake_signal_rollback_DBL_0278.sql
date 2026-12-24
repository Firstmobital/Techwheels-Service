-- Rollback of DBL-0278 (AI OS wake signal). Restores the database as it was.
-- The runner needs no change: without signals it checks for work every 15 seconds
-- while idle (AI_OS_WAKE=0 brings back the old constant polling).
begin;
set local lock_timeout = '5s';
do $$
declare t text;
begin
  foreach t in array array['ai_os_tasks', 'ai_os_events', 'ai_os_workflow_runs', 'ai_os_provider_ops', 'ai_os_browser_commands',
                           'ai_os_browser_sessions', 'ai_os_schedules', 'ai_os_settings', 'ai_control_agent_registry'] loop
    execute format('drop trigger if exists ai_os_wake_insert on public.%I', t);
    execute format('drop trigger if exists ai_os_wake_update on public.%I', t);
  end loop;
end $$;
drop function if exists public.ai_os_wake_on_change();
drop function if exists public.ai_os_wake_ping(text);
drop function if exists public.ai_os_wake_signal(text, jsonb);
commit;
