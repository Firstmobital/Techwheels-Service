-- Staff notifications written by the AI OS execution server. Same shape as the sales CRM's
-- table, so the server code is identical. recipient_employee_id is employee_master.id.
-- No bell screen reads it yet.
create table if not exists public.web_notification_inbox (
  id bigint generated always as identity primary key,
  event_key text not null,
  recipient_employee_id bigint not null references public.employee_master(id) on delete cascade,
  booking_id bigint,
  title text not null,
  body text,
  action_url text,
  payload jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  constraint web_notification_inbox_event_uq unique nulls not distinct (event_key, recipient_employee_id, booking_id)
);
alter table public.web_notification_inbox enable row level security;
revoke all on public.web_notification_inbox from public, anon, authenticated;
grant select on public.web_notification_inbox to authenticated;
grant all on public.web_notification_inbox to service_role;
-- The signed-in user's own employee ids (reads the link tables with definer rights, so the
-- policy does not depend on who may select from them).
create or replace function public.ai_os_my_employee_ids()
returns setof bigint language sql stable security definer set search_path = '' as $$
  select e.id from public.user_employee_links l join public.employee_master e on e.employee_code = l.employee_code
   where l.user_id = auth.uid() and l.is_active;
$$;
revoke all on function public.ai_os_my_employee_ids() from public, anon;
grant execute on function public.ai_os_my_employee_ids() to authenticated, service_role;
drop policy if exists web_notification_inbox_read_own on public.web_notification_inbox;
create policy web_notification_inbox_read_own on public.web_notification_inbox for select to authenticated
  using (recipient_employee_id in (select public.ai_os_my_employee_ids()));
