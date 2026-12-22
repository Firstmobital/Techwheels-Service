-- AI OS: CRM action allow-list and the (still empty) audit procedure router.
-- No audits, agents, rooms, schedules or CRM actions are seeded: the service CRM adds its own.
create or replace function public.ai_os_audit_modules()
returns text[] language sql immutable set search_path = '' as $$ select array[]::text[]; $$;
revoke all on function public.ai_os_audit_modules() from public, anon;
grant execute on function public.ai_os_audit_modules() to authenticated, service_role;

-- p_branches holds branch NAMES here (the service CRM has no numeric location ids).
create or replace function public.ai_os_runner_audit(p_module text, p_branches text[] default null,
                                                     p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  raise exception 'Unknown audit module: %', left(coalesce(p_module, '(null)'), 60) using errcode = '22023';
end; $$;
revoke all on function public.ai_os_runner_audit(text, text[], date, date) from public, anon, authenticated;
grant execute on function public.ai_os_runner_audit(text, text[], date, date) to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- CRM action allow-list (readable with 'view'; written only by migrations)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.ai_os_crm_actions (
  rpc text primary key check (rpc ~ '^[a-z_][a-z0-9_]{1,62}$'),
  module text not null check (module ~ '^[a-z][a-z0-9_]{1,39}$'),
  description text not null check (char_length(description) between 1 and 1000),
  args_schema jsonb not null default '{"type":"object","properties":{},"additionalProperties":false}'::jsonb
    check (jsonb_typeof(args_schema) = 'object' and args_schema->>'type' = 'object'),
  enabled boolean not null default true
);
alter table public.ai_os_crm_actions enable row level security;
revoke all on public.ai_os_crm_actions from public, anon, authenticated;
grant select on public.ai_os_crm_actions to authenticated;
drop policy if exists ai_os_crm_actions_read on public.ai_os_crm_actions;
create policy ai_os_crm_actions_read on public.ai_os_crm_actions for select to authenticated
  using ((select public.ai_os_allowed('view')));

-- Stores the outcome of a crm_action the approver ran (payload.result), so the
-- agent resumes with it. Only the person who approved it, once, with 'approve'.
create or replace function public.ai_os_record_action_result(p_approval uuid, p_result jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_approvals;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_result is null or length(p_result::text) > 8000 then raise exception 'Result must be at most 8000 characters of JSON' using errcode = '22023'; end if;
  select * into v from public.ai_os_approvals where id = p_approval for update;
  if v.id is null then raise exception 'Approval not found' using errcode = 'P0002'; end if;
  if v.kind <> 'tool_call' or coalesce(v.payload->>'tool', '') <> 'crm_action' then
    raise exception 'Only CRM action approvals carry a result' using errcode = '22023';
  end if;
  if v.status <> 'approved' then raise exception 'Approval is %, not approved', v.status using errcode = '22023'; end if;
  if v.decided_by is distinct from auth.uid() then raise exception 'Only the approver can record the result' using errcode = '42501'; end if;
  if v.payload ? 'result' then raise exception 'Result already recorded' using errcode = '22023'; end if;
  update public.ai_os_approvals
     set payload = payload || jsonb_build_object('result', p_result, 'result_recorded_at', now())
   where id = v.id;
  perform public.ai_os_log('human', 'approval.crm_action_result', 'approval', v.id::text, v.summary,
                           jsonb_build_object('rpc', v.payload->>'rpc', 'ok', coalesce((p_result->>'ok')::boolean, true)));
end; $$;
revoke all on function public.ai_os_record_action_result(uuid, jsonb) from public, anon;
grant execute on function public.ai_os_record_action_result(uuid, jsonb) to authenticated;

