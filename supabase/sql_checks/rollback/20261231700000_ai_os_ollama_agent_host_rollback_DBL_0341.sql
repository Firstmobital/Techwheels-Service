-- Rollback DBL-0341: restore pre-0341 claim and self-hosted trigger behaviour.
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

create or replace function public.ai_os_runner_claim_tasks(p_runner text, p_environments text[], p_limit integer, p_host text)
returns setof public.ai_os_tasks
language plpgsql security definer set search_path = '' as $$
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
        or (coalesce(q.input->>'read_only', '') = 'true' and q.input ? 'watch')
        or exists (select 1 from public.ai_os_live_approvals la where la.task_id = q.id))
      and a.execution_environment = any(p_environments)
      and (a.execution_environment <> 'agent_host'
        or exists (select 1 from public.ai_os_provider_accounts pa
              where pa.host_id = p_host
               and (pa.id = a.provider_account_id
                 or (a.provider_account_id is null and pa.status not in ('signed_out','pending')
                   and public.ai_os_runtime_provider(pa.runtime) = a.provider))))
    order by q.priority desc, q.created_at
    for update of q skip locked
    limit greatest(1, least(coalesce(p_limit, 1), 20)))
  returning t.*;
end; $$;