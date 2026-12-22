-- Assertions for 20261220090000_ai_os_provider_accounts.sql (run by testMigration.sh).
\set ON_ERROR_STOP 1
create or replace function pg_temp.expect_error_like(p_sql text, p_pattern text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlerrm like p_pattern or sqlstate = p_pattern then return; end if;
    raise exception 'wrong error for %: % (%)', p_label, sqlerrm, sqlstate;
  end;
  raise exception 'expected failure: %', p_label;
end $$;
create or replace function pg_temp.check(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if not coalesce(p_ok,false) then raise exception 'assertion failed: %', p_label; end if; end $$;
-- A sealed-looking envelope for a host key id.
create or replace function pg_temp.env(p_key text) returns jsonb language sql as $$
  select jsonb_build_object('v',1,'alg','ECDH-P256-HKDF-SHA256-A256GCM','key_id',p_key,
    'ephemeral_key', repeat('A',87) || '=', 'nonce', repeat('B',16), 'ciphertext', repeat('C',64)) $$;
grant execute on all functions in schema pg_temp to public;

reset role;
select public.test_user('00000000-0000-0000-0000-0000000000a1','Approver','admin',true,false,false,false);
select public.test_user('00000000-0000-0000-0000-0000000000a2','Viewer','staff',true,true,false,false);
insert into public.ai_os_agent_hosts(id, name, kind, public_key, key_id) values
 ('supabase-edge','Serverless','edge','{"kty":"EC","crv":"P-256","x":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","y":"yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"}','00000000000000e1'),
 ('vm-1','Agent VM','agent_host','{"kty":"EC","crv":"P-256","x":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","y":"yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"}','00000000000000a1'),
 ('vm-2','Other VM','agent_host','{"kty":"EC","crv":"P-256","x":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","y":"yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"}','00000000000000a2');
-- A private key is never accepted as a host's public key.
select pg_temp.expect_error_like($q$insert into public.ai_os_agent_hosts(id,kind,public_key) values ('bad','agent_host','{"kty":"EC","crv":"P-256","x":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","y":"yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy","d":"secret"}')$q$, '23514', 'host public key without d');

-- ── Viewer: reads accounts (never the sealed column), changes nothing ───────
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a2',false);
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000001','claude_code','x','vm-1','browser',null)$q$, '42501', 'viewer cannot add accounts');
select pg_temp.expect_error_like($q$select sealed_credential from public.ai_os_provider_accounts$q$, '42501', 'nobody reads sealed credentials');
select pg_temp.expect_error_like($q$select code_sealed from public.ai_os_provider_ops$q$, '42501', 'nobody reads sealed codes');
select pg_temp.expect_error_like($q$insert into public.ai_os_provider_accounts(id,runtime,label,host_id,auth_method) values (gen_random_uuid(),'codex','x','vm-1','browser')$q$, '42501', 'no direct inserts');
select pg_temp.check((select count(*) from public.ai_os_agent_hosts) = 3, 'viewer sees hosts');

-- ── Approver ────────────────────────────────────────────────────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000001','claude_code','Owner Claude Max','vm-1','browser',null);
select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000002','claude_code','Team Claude','vm-1','browser',null);
select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000003','codex','Codex key','vm-1','api_key', pg_temp.env('00000000000000a1'));
select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000004','gemini','Gemini API','supabase-edge','api_key', pg_temp.env('00000000000000e1'));
select pg_temp.check((select status from public.ai_os_provider_accounts where id='11111111-1111-4111-8111-000000000001') = 'signing_in', 'browser account starts signing in');
select pg_temp.check((select count(*) from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000001' and kind='sign_in' and status='pending') = 1, 'sign-in queued');
select pg_temp.check((select count(*) from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000003' and kind='apply') = 1, 'apply queued');
select pg_temp.check((select is_default from public.ai_os_provider_accounts where id='11111111-1111-4111-8111-000000000001'), 'first account is the default');
select pg_temp.check(not (select is_default from public.ai_os_provider_accounts where id='11111111-1111-4111-8111-000000000002'), 'second is not');
select pg_temp.check((select count(*) from public.ai_os_provider_accounts where runtime='claude_code') = 2, 'several accounts per provider');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000009','codex','x','vm-1','api_key', pg_temp.env('00000000000000a2'))$q$, '%sealed for a different host key%', 'sealed for another host');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000009','codex','x','vm-1','api_key', '{"plaintext":"sk-123"}')$q$, '%must be sealed%', 'plaintext refused');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000009','claude_code','x','supabase-edge','browser', null)$q$, '22023', 'no account sign-in on the serverless runner');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000009','copilot','x','supabase-edge','github_token', pg_temp.env('00000000000000e1'))$q$, '22023', 'copilot needs an agent host');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('11111111-1111-4111-8111-000000000009','claude_code','x','vm-1','browser', pg_temp.env('00000000000000a1'))$q$, '22023', 'browser sign-in takes no credential');

-- Default moves; labels change.
select public.ai_os_provider_account_update('11111111-1111-4111-8111-000000000002','Team Claude (Max)', true);
select pg_temp.check((select count(*) from public.ai_os_provider_accounts where runtime='claude_code' and host_id='vm-1' and is_default) = 1, 'one default');
select pg_temp.check((select is_default from public.ai_os_provider_accounts where id='11111111-1111-4111-8111-000000000002'), 'default moved');

-- Wrong action for the method.
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_op('11111111-1111-4111-8111-000000000003','sign_in')$q$, '%replace it instead%', 'pasted accounts are replaced, not signed in');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_set_credential('11111111-1111-4111-8111-000000000001', pg_temp.env('00000000000000a1'))$q$, '%Sign in again%', 'browser accounts sign in again');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_op('11111111-1111-4111-8111-000000000003','delete_everything')$q$, '22023', 'unknown action');

-- A new sign-in replaces the open one.
select public.ai_os_provider_account_op('11111111-1111-4111-8111-000000000001','sign_in');
select pg_temp.check((select count(*) from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000001' and status in ('pending','running','awaiting_user')) = 1, 'only the newest sign-in stands');
-- Replacing a key bumps the revision and re-applies.
select public.ai_os_provider_account_set_credential('11111111-1111-4111-8111-000000000003', pg_temp.env('00000000000000a1'));
select pg_temp.check((select credential_revision from public.ai_os_provider_accounts where id='11111111-1111-4111-8111-000000000003') = 2, 'revision bumped');

-- The code goes only to a sign-in waiting for one, once, sealed for its host.
select pg_temp.expect_error_like($q$select public.ai_os_provider_op_send_code((select id from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000001' and status='pending'), pg_temp.env('00000000000000a1'))$q$, '%no longer waiting%', 'not waiting yet');
reset role;
update public.ai_os_provider_ops set status='awaiting_user', needs_code=true, url='https://claude.ai/oauth/authorize?x=1'
 where account_id='11111111-1111-4111-8111-000000000001' and status='pending';
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select pg_temp.expect_error_like($q$select public.ai_os_provider_op_send_code((select id from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000001' and status='awaiting_user'), pg_temp.env('00000000000000a2'))$q$, '%sealed for the host%', 'code sealed for another host');
select public.ai_os_provider_op_send_code((select id from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000001' and status='awaiting_user'), pg_temp.env('00000000000000a1'));
select pg_temp.expect_error_like($q$select public.ai_os_provider_op_send_code((select id from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000001' and status='awaiting_user'), pg_temp.env('00000000000000a1'))$q$, '%already sent%', 'one code per sign-in');
select pg_temp.check((select count(*) from public.ai_os_provider_ops where url is not null) = 1, 'approver sees the sign-in link');

-- Viewers do not see sign-in links or codes.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a2',false);
select pg_temp.check((select count(*) from public.ai_os_provider_ops) = 0, 'viewer sees no sign-in operations');
select pg_temp.check((select count(*) from public.ai_os_provider_accounts) = 4, 'viewer sees accounts');

-- ── Binding agents ──────────────────────────────────────────────────────────
reset role;
insert into public.ai_control_agent_registry(id, name, department, provider, instructions, created_by)
values ('22222222-2222-4222-8222-000000000001','Dev agent','IT','Custom','Code.', '00000000-0000-0000-0000-0000000000a1'),
       ('22222222-2222-4222-8222-000000000002','Native','Sales','CRM Native','x', '00000000-0000-0000-0000-0000000000a1');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a2',false);
select pg_temp.expect_error_like($q$select public.ai_os_bind_agent_account('22222222-2222-4222-8222-000000000001','11111111-1111-4111-8111-000000000001')$q$, '42501', 'viewer cannot bind');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select public.ai_os_bind_agent_account('22222222-2222-4222-8222-000000000001','11111111-1111-4111-8111-000000000001');
select pg_temp.check((select execution_environment = 'agent_host' and provider = 'Claude Code' and provider_account_id = '11111111-1111-4111-8111-000000000001'
                        from public.ai_control_agent_registry where id = '22222222-2222-4222-8222-000000000001'), 'bound to the agent host account');
select pg_temp.expect_error_like($q$select public.ai_os_bind_agent_account('22222222-2222-4222-8222-000000000002','11111111-1111-4111-8111-000000000001')$q$, '%CRM Native%', 'CRM Native agents take no provider');
-- Agents can be created with the new providers.
reset role;
insert into public.ai_control_agent_registry(name, department, provider, instructions) values ('Copilot agent','IT','GitHub Copilot','x'), ('OpenCode agent','IT','OpenCode','x');

-- ── Task claiming: only the host holding the account ────────────────────────
update public.ai_os_settings set execution_enabled = true;
update public.ai_control_agent_registry set status = 'idle' where id = '22222222-2222-4222-8222-000000000001';
insert into public.ai_os_tasks(id, agent_id, title, instruction) values ('33333333-3333-4333-8333-000000000001','22222222-2222-4222-8222-000000000001','Build','Build it.');
set role service_role;
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('r-old', array['agent_host'], 5)) = 0, 'old runners never claim agent-host work');
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('r2', array['agent_host'], 5, 'vm-2')) = 0, 'another host cannot claim it');
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('r1', array['agent_host'], 5, 'vm-1') t
                       where t.id = '33333333-3333-4333-8333-000000000001') = 1, 'the account''s host claims it');
-- An agent with no account chosen runs on a host holding a usable account of its provider.
reset role;
update public.ai_os_provider_accounts set status = 'signed_in' where id = '11111111-1111-4111-8111-000000000001';
insert into public.ai_control_agent_registry(id, name, department, provider, instructions, execution_environment, status)
values ('22222222-2222-4222-8222-000000000003','Unbound','IT','Claude Code','x','agent_host','idle');
insert into public.ai_os_tasks(id, agent_id, title, instruction) values ('33333333-3333-4333-8333-000000000002','22222222-2222-4222-8222-000000000003','Unbound','Do it.');
set role service_role;
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('r2', array['agent_host'], 5, 'vm-2') t
                       where t.id = '33333333-3333-4333-8333-000000000002') = 0, 'a host without a matching account leaves unbound work');
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('r1', array['agent_host'], 5, 'vm-1') t
                       where t.id = '33333333-3333-4333-8333-000000000002') = 1, 'a host with a usable account of the provider claims unbound work');

-- ── Host-side RPCs: service role only ───────────────────────────────────────
reset role;
insert into public.ai_os_provider_ops(account_id, host_id, kind, expires_at) values ('11111111-1111-4111-8111-000000000004','supabase-edge','test', now() - interval '1 minute');
set role service_role;
select pg_temp.check((select count(*) from public.ai_os_host_claim_ops('supabase-edge', 10)) = 1, 'edge claims its live op');
select pg_temp.check((select count(*) from public.ai_os_provider_ops where host_id='supabase-edge' and status='expired') = 1, 'stale op expired');
select pg_temp.check(public.ai_os_edge_host_key(null) is null, 'no edge key yet');
select pg_temp.check(public.ai_os_edge_host_key('{"first":1}') = '{"first":1}', 'edge key created');
select pg_temp.check(public.ai_os_edge_host_key('{"second":2}') = '{"first":1}', 'edge key never replaced');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select pg_temp.expect_error_like($q$select public.ai_os_edge_host_key(null)$q$, '42501', 'users cannot read the edge key');
select pg_temp.expect_error_like($q$select * from public.ai_os_host_claim_ops('vm-1', 1)$q$, '42501', 'users cannot claim host work');
select pg_temp.expect_error_like($q$select * from public.ai_os_runner_claim_tasks('x', array['agent_host'], 1, 'vm-1')$q$, '42501', 'users cannot claim tasks');
set role anon;
select pg_temp.expect_error_like($q$select * from public.ai_os_provider_accounts$q$, '42501', 'anon reads nothing');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_remove('11111111-1111-4111-8111-000000000001')$q$, '42501', 'anon removes nothing');

-- ── Removing an account unbinds and pauses its agents ───────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select public.ai_os_provider_account_remove('11111111-1111-4111-8111-000000000001');
reset role;
select pg_temp.check((select provider_account_id is null and execution_environment = 'techwheels_runner' and status = 'paused'
                        from public.ai_control_agent_registry where id = '22222222-2222-4222-8222-000000000001'), 'agent unbound and paused');
select pg_temp.check((select count(*) from public.ai_os_provider_ops where account_id='11111111-1111-4111-8111-000000000001') = 0, 'its operations went with it');
select pg_temp.check((select count(*) from public.ai_os_activity where action like 'provider_account.%') >= 5, 'changes are logged');
select pg_temp.check(not exists (select 1 from public.ai_os_activity where summary ~ 'sk-|AAAAAAAA'), 'no credential in the log');
