-- Wake signal (DBL-0278): signals only when there is work, never breaks a write.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', label; end if; end $$;

-- No Realtime in plain Postgres: writes still work.
insert into public.ai_control_agent_registry(name, department, provider, instructions, created_by, execution_environment)
  values ('Wake test', 'IT', 'Custom', 'x', '00000000-0000-0000-0000-00000000000a', 'techwheels_runner');
insert into public.ai_os_tasks(title, instruction, agent_id) select 'before realtime', 'x', id from public.ai_control_agent_registry where name = 'Wake test';

create schema if not exists realtime;
create table realtime.sent (id bigserial primary key, payload jsonb, event text, topic text, private boolean);
create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language sql as $$
  insert into realtime.sent(payload, event, topic, private) values (payload, event, topic, private) $$;
-- How many signals the statement sent; checks the reason of the first.
create function pg_temp.sent(q text) returns text language plpgsql as $$
declare v text; begin
  delete from realtime.sent; execute q;
  select string_agg(s.payload->>'reason', ',' order by s.id) into v from realtime.sent s
   where s.event = 'wake' and s.topic = 'ai-os:wake' and s.private;
  return coalesce(v, '-');
end $$;
create function pg_temp.expect(q text, want text) returns void language plpgsql as $$
declare got text := pg_temp.sent(q); begin
  if got <> want then raise exception 'FAILED: expected % got % for: %', want, got, q; end if; end $$;

select pg_temp.expect($q$insert into public.ai_os_tasks(title, instruction, agent_id) select 'w' || g, 'x', a.id from public.ai_control_agent_registry a, generate_series(1,3) g where a.name = 'Wake test'$q$, 'ai_os_tasks');
select pg_temp.expect($q$update public.ai_os_tasks set status = 'running' where title = 'w1'$q$, '-');
select pg_temp.expect($q$update public.ai_os_tasks set progress_at = now() where title = 'w2'$q$, '-');
select pg_temp.expect($q$update public.ai_os_tasks set status = 'queued' where title = 'w1'$q$, 'ai_os_tasks');
select pg_temp.expect($q$update public.ai_os_tasks set status = 'completed' where title = 'w1'$q$, '-');
select pg_temp.expect($q$insert into public.ai_os_events(event_type, payload) values ('wake.test', '{}')$q$, 'ai_os_events');
select pg_temp.expect($q$update public.ai_os_events set processed_at = now()$q$, '-');

select pg_temp.expect($q$insert into public.ai_os_schedules(name, cron, target_type, agent_id, instruction) select 'Wake sched', '0 9 * * *', 'agent', id, 'x' from public.ai_control_agent_registry where name = 'Wake test'$q$, 'ai_os_schedules');
select pg_temp.expect($q$update public.ai_os_schedules set next_run_at = now() + interval '1 day' where name = 'Wake sched'$q$, '-');
select pg_temp.expect($q$update public.ai_os_schedules set next_run_at = null where name = 'Wake sched'$q$, 'ai_os_schedules');
select pg_temp.expect($q$update public.ai_os_schedules set next_run_at = null where name = 'Wake sched'$q$, '-');

select pg_temp.expect($q$insert into public.ai_os_browser_commands(agent_id, kind) select id, 'open' from public.ai_control_agent_registry where name = 'Wake test'$q$, 'ai_os_browser_commands');
select pg_temp.expect($q$insert into public.ai_os_browser_sessions(agent_id, watch_until) select id, now() + interval '45 seconds' from public.ai_control_agent_registry where name = 'Wake test'$q$, 'ai_os_browser_sessions');
select pg_temp.expect($q$update public.ai_os_browser_sessions set status = 'open'$q$, '-');
select pg_temp.expect($q$update public.ai_os_browser_sessions set watch_until = now() + interval '60 seconds'$q$, 'ai_os_browser_sessions');

select pg_temp.expect($q$update public.ai_control_agent_registry set status = 'working' where name = 'Wake test'$q$, '-');
select pg_temp.expect($q$update public.ai_control_agent_registry set status = 'paused' where name = 'Wake test'$q$, '-');
select pg_temp.expect($q$update public.ai_control_agent_registry set status = 'idle' where name = 'Wake test'$q$, 'ai_control_agent_registry');
select pg_temp.expect($q$update public.ai_os_settings set execution_enabled = not execution_enabled$q$, 'settings');
select pg_temp.expect($q$update public.ai_os_settings set approval_expiry_hours = approval_expiry_hours$q$, '-');

set role service_role;
select public.ai_os_wake_ping('n-1');
reset role;
select pg_temp.check(exists (select 1 from realtime.sent where payload = '{"reason":"ping","nonce":"n-1"}'), 'runner ping goes through');
select pg_temp.check(not has_function_privilege('authenticated', 'public.ai_os_wake_ping(text)', 'execute'), 'users cannot ping');
select pg_temp.check(not has_function_privilege('authenticated', 'public.ai_os_wake_signal(text,jsonb)', 'execute'), 'users cannot signal');

-- A broken Realtime never fails the write that caused the signal.
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language plpgsql as $$
begin raise exception 'realtime is down'; end $$;
insert into public.ai_os_events(event_type, payload) values ('wake.broken', '{}');
select pg_temp.check(exists (select 1 from public.ai_os_events where event_type = 'wake.broken'), 'write survives a broken signal');
