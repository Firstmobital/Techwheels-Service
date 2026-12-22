-- AI OS: a person turns a finished read-only pre-check into ONE supervised live run.
--
-- A paused agent normally claims only read-only watch pre-checks. This adds the
-- one other thing it may claim: a supervised task that an approver started from
-- a completed pre-check with ai_os_approve_live_run. Only that function writes
-- ai_os_live_approvals, so a task cannot make itself "approved" through its input.
-- Every saving/transactional step inside the run still needs its own approval,
-- the transaction ledger still blocks repeats, and the task is never retried
-- automatically (max_attempts = 1).

create table if not exists public.ai_os_live_approvals (
  task_id      uuid primary key references public.ai_os_tasks(id) on delete cascade,
  precheck_id  uuid not null references public.ai_os_tasks(id) on delete cascade,
  agent_id     uuid not null,
  subject      text not null,
  approved_by  uuid,
  note         text,
  created_at   timestamptz not null default now()
);
alter table public.ai_os_live_approvals enable row level security;
drop policy if exists ai_os_live_approvals_read on public.ai_os_live_approvals;
create policy ai_os_live_approvals_read on public.ai_os_live_approvals for select to authenticated using (public.ai_os_allowed('view'));
revoke all on public.ai_os_live_approvals from anon, authenticated;
grant select on public.ai_os_live_approvals to authenticated;

create or replace function public.ai_os_approve_live_run(p_precheck uuid, p_note text default '')
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  pc public.ai_os_tasks;
  v_subject text;
  v_watch jsonb;
  v_cfg jsonb;
  v_instr text;
  v_done text;
  v_pending boolean;
  v_id uuid;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can approve a live run' using errcode = '42501'; end if;
  select * into pc from public.ai_os_tasks where id = p_precheck;
  if not found then raise exception 'Pre-check task not found'; end if;
  if pc.status <> 'completed' then raise exception 'The pre-check has not completed (status %)', pc.status; end if;
  if coalesce(pc.input->>'read_only','') <> 'true' or not (pc.input ? 'watch') then raise exception 'Only a completed read-only watch pre-check can be approved for a live run'; end if;
  v_subject := nullif(btrim(pc.input->>'subject'), '');
  if v_subject is null then raise exception 'The pre-check names no subject'; end if;
  v_watch := pc.input->'watch';

  -- The agent's watch config for this scope (live instruction, "done" column).
  select w into v_cfg
    from public.ai_control_agent_registry a, jsonb_array_elements(coalesce(a.access->'watch','[]'::jsonb)) w
   where a.id = pc.agent_id and w->>'scope' = v_watch->>'scope'
   limit 1;
  v_instr := coalesce(nullif(v_cfg->>'live_instruction',''),
    'A person APPROVED a LIVE run for {subject}. Follow your procedures and business rules end to end for this one item only. Re-verify it is still eligible before changing anything; stop and report, changing nothing, if it is not.');
  v_done := nullif(v_cfg->>'done_column','');

  -- Still pending in the source table?
  if v_done is not null and v_watch->>'table' is not null and v_watch->>'row_key' is not null then
    execute format('select nullif(btrim(%I::text), '''') is null from public.%I where id::text = $1', v_done, v_watch->>'table')
       into v_pending using v_watch->>'row_key';
    if v_pending is null then raise exception 'Row % is no longer in %', v_watch->>'row_key', v_watch->>'table'; end if;
    if not v_pending then raise exception '% is already filled for row % (someone completed it), so no live run was started', v_done, v_watch->>'row_key'; end if;
  end if;

  if exists (select 1 from public.ai_os_txn_ledger l where lower(l.subject) = lower(v_subject) and l.status = 'unknown') then
    raise exception 'A step for % is marked "unknown" in the transaction ledger. Check it in the application and clear it first.', v_subject;
  end if;
  if exists (select 1 from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
              where lower(la.subject) = lower(v_subject) and t.status not in ('completed','failed','cancelled')) then
    raise exception 'A live run for % is already open', v_subject;
  end if;

  insert into public.ai_os_tasks(title, instruction, kind, agent_id, priority, max_attempts, input, created_by)
  values (left('LIVE: ' || regexp_replace(pc.title, '^(Pre-check|Check)[^:]*:[ ]*', '', 'i'), 200),
          replace(replace(v_instr, '{subject}', v_subject), '{row_key}', coalesce(v_watch->>'row_key',''))
            || E'\n\nYour read-only pre-check reported:\n' || left(coalesce(pc.output,''), 6000)
            || case when nullif(btrim(p_note),'') is not null then E'\n\nNote from the approver: ' || left(p_note, 1000) else '' end,
          'task', pc.agent_id, 8, 1,
          jsonb_build_object('supervised', true, 'live', true, 'subject', v_subject, 'watch', v_watch, 'precheck_id', pc.id),
          auth.uid())
  returning id into v_id;
  insert into public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, approved_by, note)
  values (v_id, pc.id, pc.agent_id, v_subject, auth.uid(), nullif(left(btrim(p_note), 1000), ''));
  perform public.ai_os_log('human','task.live_approved','task',v_id::text, left('Live run approved for ' || v_subject, 480));
  return v_id;
end $$;
revoke all on function public.ai_os_approve_live_run(uuid, text) from public, anon;
grant execute on function public.ai_os_approve_live_run(uuid, text) to authenticated;

-- Paused agents: read-only watch pre-checks, plus live runs a person approved.
create or replace function public.ai_os_runner_claim_tasks(p_runner text, p_environments text[], p_limit integer, p_host text)
 returns setof public.ai_os_tasks
 language plpgsql
 security definer
 set search_path to ''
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
     limit greatest(1, least(coalesce(p_limit,1), 20)))
  returning t.*;
end; $function$;
