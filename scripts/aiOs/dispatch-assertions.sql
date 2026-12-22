-- Dispatch: Vault-held runner key, debounced kicks, pinned URL, edge stale recovery.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', label; end if; end $$;
create or replace function pg_temp.expect_error(q text, label text) returns void language plpgsql as $$
begin begin execute q; exception when others then return; end; raise exception 'FAILED (no error): %', label; end $$;

select pg_temp.check((select count(*) = 1 from vault.secrets where name = 'ai_os_runner_key' and length(secret) = 64), 'runner key generated in vault');
select pg_temp.check(public.ai_os_runner_key_matches((select secret from vault.secrets where name = 'ai_os_runner_key')), 'correct key matches');
select pg_temp.check(not public.ai_os_runner_key_matches(repeat('a', 64)), 'wrong key rejected');
select pg_temp.check(not public.ai_os_runner_key_matches(null), 'null key rejected');
select pg_temp.expect_error($q$update public.ai_os_dispatch set runner_url = 'https://evil.example.com/functions/v1/ai-os-runner'$q$, 'foreign runner url rejected');
update public.ai_os_dispatch set runner_url = 'https://abcdefghijklmnopqrst.supabase.co/functions/v1/ai-os-runner', last_kick_at = null;

-- Disabled: no calls.
update public.ai_os_settings set execution_enabled = false;
select pg_temp.check(not public.ai_os_kick_runner('test'), 'no kick while execution disabled');
-- Enabled: one call per debounce window, carrying the key header.
update public.ai_os_settings set execution_enabled = true;
delete from net.calls;
insert into public.ai_os_tasks(title, instruction, agent_id) select 'kick 1', 'x', id from public.ai_control_agent_registry limit 1;
insert into public.ai_os_tasks(title, instruction, agent_id) select 'kick 2', 'x', id from public.ai_control_agent_registry limit 1;
select pg_temp.check((select count(*) = 1 from net.calls), 'queued tasks kick once (debounced)');
select pg_temp.check((select headers->>'x-ai-os-runner-key' = (select secret from vault.secrets where name='ai_os_runner_key') from net.calls limit 1), 'kick sends runner key');
select pg_temp.check((select url like 'https://abcdefghijklmnopqrst.supabase.co/%' from net.calls limit 1), 'kick goes to pinned url');
select pg_temp.check(public.ai_os_kick_runner('cron', true), 'forced kick bypasses debounce');
select pg_temp.check((select count(*) = 2 from net.calls), 'forced kick recorded');

-- Humans: no access to the dispatch row or the kick/key functions.
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
select pg_temp.expect_error('select * from public.ai_os_dispatch', 'dispatch table hidden from users');
select pg_temp.expect_error($q$select public.ai_os_kick_runner('x', true)$q$, 'users cannot kick directly');
select pg_temp.expect_error($q$select public.ai_os_runner_key_matches('x')$q$, 'users cannot test keys');
select pg_temp.check((public.ai_os_dispatch_status()->>'configured')::boolean, 'admin sees dispatch configured');
select pg_temp.check(public.ai_os_run_now(), 'admin can run now');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);
select pg_temp.expect_error('select public.ai_os_run_now()', 'viewer cannot run now');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000ff',false);
select pg_temp.expect_error('select public.ai_os_dispatch_status()', 'outsider cannot read dispatch status');
reset role;

-- Serverless runner: its heartbeat is always fresh, but a task held longer than
-- max_task_seconds belongs to a terminated invocation and is recovered.
insert into public.ai_os_runners(id, kind, environments, capabilities, last_heartbeat_at)
values ('supabase-edge', 'techwheels_runner', '{techwheels_runner}', '{"max_task_seconds":140}', now())
on conflict (id) do update set capabilities = excluded.capabilities, last_heartbeat_at = now();
update public.ai_os_tasks set status = 'running', runner_id = 'supabase-edge', claimed_at = now() - interval '3 minutes', attempts = 1
 where title = 'kick 1';
update public.ai_os_tasks set status = 'running', runner_id = 'supabase-edge', claimed_at = now() - interval '100 seconds', attempts = 1
 where title = 'kick 2';
select public.ai_os_runner_recover_stale(60);
select pg_temp.check((select status = 'queued' from public.ai_os_tasks where title = 'kick 1'), 'dead edge invocation recovered');
select pg_temp.check((select status = 'running' from public.ai_os_tasks where title = 'kick 2'), 'live edge invocation untouched');
