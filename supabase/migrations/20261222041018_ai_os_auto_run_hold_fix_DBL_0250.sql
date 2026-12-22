-- Automatic booking stalled: two stale READY pre-checks for the same row (an
-- already-booked row) both failed to start, and the second "could not start"
-- hold hit ai_os_queue_holds_active_uq. The duplicate-key error aborted the
-- whole call every minute, so later READY rows never started. A hold that is
-- already active is now kept as it is (ON CONFLICT DO NOTHING). Nothing else
-- changes.
create or replace function public.ai_os_auto_live_run(p_agent uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  a public.ai_control_agent_registry;
  v_auto jsonb;
  pc public.ai_os_tasks;
begin
  select * into a from public.ai_control_agent_registry where id = p_agent;
  if a.id is null or a.archived then return null; end if;
  v_auto := a.access->'workflow_authorization'->'automation';
  if not coalesce((a.access->'workflow_authorization'->>'enabled')::boolean, false) or not coalesce((v_auto->>'enabled')::boolean, false) then return null; end if;
  if not public.ai_os_within_hours(v_auto->'hours') then return null; end if;
  if exists (select 1 from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
              where la.agent_id = p_agent and t.status not in ('completed','failed','cancelled')) then return null; end if;

  for pc in
    select t.* from public.ai_os_tasks t
     where t.agent_id = p_agent and t.status = 'completed'
       and coalesce(t.input->>'read_only','') = 'true' and t.input ? 'watch'
       and t.created_at > now() - interval '3 days'
       and coalesce(t.output,'') ~* 'VERDICT:\s*READY' and coalesce(t.output,'') !~* 'VERDICT:\s*HOLD'
       and not exists (select 1 from public.ai_os_live_approvals la where la.precheck_id = t.id)
       and not exists (select 1 from public.ai_os_txn_ledger l where lower(l.subject) = lower(t.input->>'subject') and l.status in ('started','unknown'))
       and not exists (select 1 from public.ai_os_queue_holds h where h.agent_id = p_agent and h.scope = t.input->'watch'->>'scope'
                         and h.row_key = t.input->'watch'->>'row_key' and h.active)
     order by nullif(regexp_replace(coalesce(t.input->'watch'->>'row_key',''), '\D', '', 'g'), '')::numeric nulls last, t.created_at
  loop
    begin
      return public.ai_os_start_live_run(pc.id, v_auto->'payment', '', 'auto', null);
    exception when others then
      insert into public.ai_os_activity(actor_type, actor_agent, action, entity_type, entity_id, summary)
      values ('system', p_agent, 'task.auto_live_skipped', 'task', pc.id::text, left(a.name || ': not started automatically: ' || sqlerrm, 480));
      -- Mark the pre-check's row as held so it is not tried again every minute.
      insert into public.ai_os_queue_holds(agent_id, scope, row_key, kind, reason, snapshot)
      values (p_agent, pc.input->'watch'->>'scope', pc.input->'watch'->>'row_key', 'hold', left('Automatic booking could not start: ' || sqlerrm, 500), public.ai_os_precheck_snapshot(pc.id))
      on conflict (agent_id, scope, row_key) where active do nothing;
    end;
  end loop;
  return null;
end $$;
