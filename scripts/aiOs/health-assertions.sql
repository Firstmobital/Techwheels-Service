-- System Health snapshot: shape, RBAC, and recent runner call outcomes from pg_net.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', label; end if; end $$;

-- Simulate pg_net responses for the last two runner calls (one failed).
insert into net._http_response(id, status_code, timed_out, created)
select x.id, case when x.n = 1 then 202 else 403 end, false, now() - (x.n || ' seconds')::interval
  from (select unnest(recent_requests) id, generate_subscripts(recent_requests, 1) n from public.ai_os_dispatch where id = 1) x
on conflict (id) do nothing;
insert into public.ai_os_tasks(title, instruction, agent_id, status, error, finished_at)
select 'Broken task', 'x', id, 'failed', 'Gemini error 401: bad key', now() from public.ai_control_agent_registry limit 1;

select secret as runner_secret from vault.secrets where name = 'ai_os_runner_key' \gset
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);  -- viewer
select public.ai_os_system_health() as h \gset
select pg_temp.check((:'h'::jsonb -> 'dispatch' ->> 'runner_key')::boolean, 'health reports the runner key');
select pg_temp.check(jsonb_array_length(:'h'::jsonb -> 'dispatch' -> 'recent_calls') >= 1, 'health reports recent runner calls');
select pg_temp.check((:'h'::jsonb -> 'dispatch' -> 'recent_calls' -> 0 ->> 'status_code')::int = 202, 'newest runner call first');
select pg_temp.check(exists (select 1 from jsonb_array_elements(:'h'::jsonb -> 'failures') f where f ->> 'title' = 'Broken task'), 'health lists failures');
select pg_temp.check((:'h'::jsonb -> 'last_24h' ->> 'failed')::int >= 1, 'health counts failures');
select pg_temp.check(jsonb_typeof(:'h'::jsonb -> 'workers') = 'array' and jsonb_typeof(:'h'::jsonb -> 'connectors') = 'array', 'health lists workers and connectors');
select pg_temp.check(position('ai_os_runner_key' in :'h') = 0 and position(:'runner_secret' in :'h') = 0, 'no secret in snapshot');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000ff',false);  -- no rights
do $$ begin perform public.ai_os_system_health(); raise exception 'FAILED: outsider read health'; exception when insufficient_privilege then null; end $$;
reset role;
