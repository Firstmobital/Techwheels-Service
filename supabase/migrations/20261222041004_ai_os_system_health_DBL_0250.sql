-- Techwheels AI OS — System Health.
--
-- One read-only snapshot for the "System Health" page: dispatch and cron
-- connectivity (with the real HTTP outcome of recent runner calls), worker
-- heartbeats and provider checks, queue depth, execution failures, connector
-- and schedule health. Requires the AI Control Centre "view" right. Returns no
-- secrets and no customer data (task errors are already visible on the Tasks
-- page to the same users).

create or replace function public.ai_os_system_health()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_dispatch public.ai_os_dispatch;
  v_cron jsonb := '[]'::jsonb;
  v_cron_job boolean := false;
  v_calls jsonb := '[]'::jsonb;
  v_key boolean := false;
  v_net boolean := public.ai_os_dispatch_available();
begin
  if not public.ai_os_allowed('view') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v_dispatch from public.ai_os_dispatch where id = 1;

  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    execute $q$select exists (select 1 from cron.job where jobname = 'ai-os-runner-tick' and active)$q$ into v_cron_job;
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object('status', d.status, 'start', d.start_time, 'end', d.end_time,
                                                   'message', left(d.return_message, 200)) order by d.start_time desc), '[]'::jsonb)
        from (select r.* from cron.job_run_details r join cron.job j on j.jobid = r.jobid
               where j.jobname = 'ai-os-runner-tick' order by r.start_time desc limit 10) d$q$ into v_cron;
  end if;

  if v_net and to_regclass('net._http_response') is not null
     and coalesce(array_length(v_dispatch.recent_requests, 1), 0) > 0 then
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'status_code', r.status_code, 'timed_out', r.timed_out,
                                                   'error', left(r.error_msg, 200), 'at', r.created) order by r.created desc), '[]'::jsonb)
        from net._http_response r where r.id = any($1)$q$
      into v_calls using v_dispatch.recent_requests;
  end if;
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'vault') then
    execute $q$select exists (select 1 from vault.secrets where name = 'ai_os_runner_key')$q$ into v_key;
  end if;

  return jsonb_build_object(
    'generated_at', now(),
    'execution_enabled', coalesce((select s.execution_enabled from public.ai_os_settings s where s.id = 1), false),
    'dispatch', jsonb_build_object(
      'runner_url_set', v_dispatch.runner_url is not null,
      'runner_key', v_key,
      'pg_net', v_net,
      'cron_job', v_cron_job,
      'last_kick_at', v_dispatch.last_kick_at,
      'last_kick_reason', v_dispatch.last_kick_reason,
      'kicks', v_dispatch.kicks,
      'recent_calls', v_calls,
      'cron_runs', v_cron),
    'workers', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'status', r.status, 'version', r.version, 'environments', r.environments,
        'last_heartbeat_at', r.last_heartbeat_at, 'started_at', r.started_at, 'active_tasks', r.active_tasks,
        'capabilities', r.capabilities, 'stats', r.stats,
        'healthy', r.status = 'online' and r.last_heartbeat_at > now() - interval '3 minutes')
        order by r.last_heartbeat_at desc) from public.ai_os_runners r), '[]'::jsonb),
    'queue', jsonb_build_object(
      'by_status', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from public.ai_os_tasks
                              where status in ('queued','running','awaiting_approval','waiting') group by status) x), '{}'::jsonb),
      'oldest_queued_at', (select min(created_at) from public.ai_os_tasks where status = 'queued'),
      'events_backlog', (select count(*) from public.ai_os_events where processed_at is null),
      'oldest_event_at', (select min(created_at) from public.ai_os_events where processed_at is null),
      'pending_approvals', (select count(*) from public.ai_os_approvals where status = 'pending')),
    'last_24h', jsonb_build_object(
      'completed', (select count(*) from public.ai_os_tasks where status = 'completed' and finished_at > now() - interval '24 hours'),
      'failed', (select count(*) from public.ai_os_tasks where status = 'failed' and finished_at > now() - interval '24 hours'),
      'model_calls', (select count(*) from public.ai_os_usage where created_at > now() - interval '24 hours'),
      'cost_usd', (select coalesce(sum(cost_usd), 0) from public.ai_os_usage where created_at > now() - interval '24 hours')),
    'failures', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'agent', a.name, 'kind', t.kind,
                              'error', left(t.error, 300), 'finished_at', t.finished_at) order by t.finished_at desc)
        from (select * from public.ai_os_tasks where status = 'failed' order by finished_at desc nulls last limit 15) t
        left join public.ai_control_agent_registry a on a.id = t.agent_id), '[]'::jsonb),
    'connectors', coalesce((select jsonb_agg(jsonb_build_object('key', c.key, 'name', c.name, 'kind', c.kind, 'enabled', c.enabled,
                              'status', c.status, 'detail', left(c.status_detail, 200), 'checked_at', c.last_checked_at) order by c.kind, c.key)
        from public.ai_os_connectors c), '[]'::jsonb),
    'schedules', jsonb_build_object(
      'enabled', (select count(*) from public.ai_os_schedules where enabled),
      'overdue', (select count(*) from public.ai_os_schedules where enabled and next_run_at < now() - interval '5 minutes'),
      'last_errors', coalesce((select jsonb_agg(jsonb_build_object('name', s.name, 'status', s.last_status, 'last_run_at', s.last_run_at))
          from (select * from public.ai_os_schedules where enabled and last_status is not null and last_status <> 'ok'
                order by last_run_at desc nulls last limit 10) s), '[]'::jsonb)),
    'agents', jsonb_build_object(
      'total', (select count(*) from public.ai_control_agent_registry where not archived),
      'active', (select count(*) from public.ai_control_agent_registry where not archived and status <> 'paused'),
      'paused', (select count(*) from public.ai_control_agent_registry where not archived and status = 'paused'))
  );
end; $$;
revoke all on function public.ai_os_system_health() from public, anon;
grant execute on function public.ai_os_system_health() to authenticated;
