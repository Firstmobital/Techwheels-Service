-- AI OS (copied from the sales CRM, TECHWHEELS-WEB): AI Control Centre module and agent registry.
-- Read policies come with the platform migration; until then RLS denies everyone.
insert into public.modules (name, label, description, icon, route, sort_order, is_active)
select 'ai_control_centre', 'AI Control Centre',
       'AI employees, rooms, tasks, workflows, schedules, connectors and approvals. View: see everything. Modify: create and configure agents. Approvals and security settings: admins only.',
       'sparkles', '/admin/ai-control-centre', 37, true
where not exists (select 1 from public.modules where name = 'ai_control_centre');

create table public.ai_control_agent_registry (
 id uuid primary key default gen_random_uuid(),
 name text not null check (char_length(trim(name)) between 1 and 100),
 department text not null check (department in ('Management','Sales','Accounts','Stock','Service','HR','IT','CRM')),
 provider text not null check (provider in ('Codex','Claude Code','Gemini','CRM Native','Custom')),
 instructions text not null check (char_length(trim(instructions)) between 1 and 8000),
 created_by uuid not null default auth.uid(),
 created_at timestamptz not null default now(),
 archived boolean not null default false
);
alter table public.ai_control_agent_registry enable row level security;
revoke all on public.ai_control_agent_registry from public, anon, authenticated;
grant select on public.ai_control_agent_registry to authenticated;
grant insert(name,department,provider,instructions) on public.ai_control_agent_registry to authenticated;
grant update(name,department,provider,instructions,archived) on public.ai_control_agent_registry to authenticated;

