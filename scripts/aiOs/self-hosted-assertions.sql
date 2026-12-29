-- Assertions for the self-hosted inference migration (run by testMigration.sh, after provider-accounts-assertions.sql).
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
create or replace function pg_temp.env(p_key text) returns jsonb language sql as $$
  select jsonb_build_object('v',1,'alg','ECDH-P256-HKDF-SHA256-A256GCM','key_id',p_key,
    'ephemeral_key', repeat('A',87) || '=', 'nonce', repeat('B',16), 'ciphertext', repeat('C',64)) $$;
grant execute on all functions in schema pg_temp to public;
reset role;

-- Endpoints: private address and port only.
select pg_temp.check(public.ai_os_inference_endpoint_ok(u), 'accepts ' || u) from unnest(array['http://10.77.0.2:11434','http://192.168.1.20:8000','http://172.16.0.9:8000']) u;
select pg_temp.check(not public.ai_os_inference_endpoint_ok(u), 'refuses ' || coalesce(u,'null')) from unnest(array[null,'','http://8.8.8.8:11434','http://127.0.0.1:11434','http://169.254.169.254:8080',
  'http://100.64.0.2:11434','http://10.77.0.2','http://10.77.0.2:80','http://10.77.0.2:99999','http://10.77.0.300:11434','https://10.77.0.2:11434','http://pc.local:11434','http://u:p@10.77.0.2:11434','http://10.77.0.2:11434/api']) u;

-- Nothing can be added before the gateway has reported in.
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000001','{"label":"x","endpoint_url":"http://10.77.0.2:11434"}')$q$, '55000', 'no gateway yet');
reset role;
insert into public.ai_os_agent_hosts(id, name, kind, public_key, key_id) values
 ('oracle-inference','Oracle inference gateway','inference','{"kty":"EC","crv":"P-256","x":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","y":"yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"}','00000000000000c1');

-- Viewer: sees servers, cannot add one, never sees a key.
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a2',false);
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000001','{"label":"x","endpoint_url":"http://10.77.0.2:11434"}')$q$, '42501', 'viewer cannot add a server');
select pg_temp.expect_error_like($q$update public.ai_os_provider_accounts set endpoint_url = 'http://10.77.0.9:11434'$q$, '42501', 'no direct writes');

-- Approver.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000001','{"label":"Techwheels Local AI Server 01","endpoint_url":"http://10.77.0.2:11434/"}');
select pg_temp.check((select (endpoint_url, server_kind, max_concurrency, max_retries, context_tokens, request_timeout_seconds, auth_method, status, is_default)
   = ('http://10.77.0.2:11434','ollama',1,1,8192,300,'none','pending',true) from public.ai_os_provider_accounts where id='22222222-2222-4222-8222-000000000001'), 'safe defaults');
select pg_temp.check((select count(*) from public.ai_os_provider_ops where account_id='22222222-2222-4222-8222-000000000001' and kind='check' and host_id='oracle-inference') = 1, 'a check is queued');
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"label":"dup","endpoint_url":"http://10.77.0.2:11434"}')$q$, '23505', 'one record per address');
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"label":"pub","endpoint_url":"http://1.1.1.1:11434"}')$q$, '%private address%', 'public address');
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"label":"x","endpoint_url":"http://10.77.0.3:8000","max_concurrency":0}')$q$, '23514', 'limit of at least 1');
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"label":"x","endpoint_url":"http://10.77.0.3:8000","status":"signed_in"}')$q$, '%Unknown server setting%', 'unknown setting');
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"label":"x","endpoint_url":"http://10.77.0.3:8000"}','{"plaintext":"k"}')$q$, '%must be sealed%', 'plaintext key');
select public.ai_os_provider_account_create('22222222-2222-4222-8222-000000000009','codex','Cloud account','vm-1','browser',null);
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000009','{"label":"x","endpoint_url":"http://10.77.0.3:8000"}')$q$, '%not a self-hosted server%', 'cannot turn an account into a server');
-- A second server of another kind, with a key: no code change needed.
select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"label":"GPU server 02","endpoint_url":"http://10.77.0.3:8000","server_kind":"vllm","max_concurrency":8,"context_tokens":32768}', pg_temp.env('00000000000000c1'));
select pg_temp.check((select auth_method='api_key' and credential_revision=1 and not is_default from public.ai_os_provider_accounts where id='22222222-2222-4222-8222-000000000002'), 'second server with a key');
select pg_temp.expect_error_like($q$select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"endpoint_url":"http://10.77.0.66:8000"}')$q$, '%Enter the key again%', 'a saved key cannot be sent to a new address');
select public.ai_os_inference_server_save('22222222-2222-4222-8222-000000000002','{"endpoint_url":"http://10.77.0.4:8000","clear_key":true}');
select pg_temp.check((select auth_method='none' and endpoint_url='http://10.77.0.4:8000' and max_concurrency=8 from public.ai_os_provider_accounts where id='22222222-2222-4222-8222-000000000002'), 'key removed, other settings kept');
-- The general "add account" path cannot create a server, and servers take no other kind of account.
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('22222222-2222-4222-8222-000000000003','self_hosted','x','oracle-inference','api_key', pg_temp.env('00000000000000c1'))$q$, '22023', 'servers use their own form');
select pg_temp.expect_error_like($q$select public.ai_os_provider_account_create('22222222-2222-4222-8222-000000000003','openai_api','x','oracle-inference','api_key', pg_temp.env('00000000000000c1'))$q$, '22023', 'no cloud keys on the inference host');

-- Employees: provider and environment stay together.
reset role;
insert into public.ai_control_agent_registry(id, name, department, provider, instructions, model) values
 ('33333333-3333-4333-8333-000000000001','Local test','IT','Self-Hosted AI / Ollama','Test','qwen3:8b'),
 ('33333333-3333-4333-8333-000000000002','Cloud','IT','Claude Code','Test','');
select pg_temp.check((select execution_environment from public.ai_control_agent_registry where id='33333333-3333-4333-8333-000000000001')='self_hosted', 'insert sets the environment');
select pg_temp.check((select execution_environment from public.ai_control_agent_registry where id='33333333-3333-4333-8333-000000000002')<>'self_hosted', 'other employees are untouched');
set role authenticated;
select public.ai_os_bind_agent_account('33333333-3333-4333-8333-000000000001','22222222-2222-4222-8222-000000000001');
select pg_temp.check((select (execution_environment, provider_account_id) = ('self_hosted','22222222-2222-4222-8222-000000000001'::uuid) from public.ai_control_agent_registry where id='33333333-3333-4333-8333-000000000001'), 'binding a server keeps the environment');
reset role;

-- Work: only a runner that serves self_hosted claims it.
update public.ai_os_settings set execution_enabled = true where id = 1;
insert into public.ai_os_tasks(id, title, instruction, agent_id) values ('44444444-4444-4444-8444-000000000001','t','t','33333333-3333-4333-8333-000000000001');
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('edge','{techwheels_runner,crm_native}',5,null) where id='44444444-4444-4444-8444-000000000001')=0, 'the serverless runner never takes it');
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('vm','{agent_host}',5,'vm-1') where id='44444444-4444-4444-8444-000000000001')=0, 'nor an agent host');
select pg_temp.check((select count(*) from public.ai_os_runner_claim_tasks('oracle','{switch,self_hosted}',5,null) where id='44444444-4444-4444-8444-000000000001')=1, 'the Oracle server does');
delete from public.ai_os_tasks where id='44444444-4444-4444-8444-000000000001';

update public.ai_control_agent_registry set provider='Claude Code' where id='33333333-3333-4333-8333-000000000001';
select pg_temp.check((select execution_environment from public.ai_control_agent_registry where id='33333333-3333-4333-8333-000000000001')<>'self_hosted', 'leaving the provider leaves the environment');
update public.ai_control_agent_registry set provider='Self-Hosted AI / Ollama' where id='33333333-3333-4333-8333-000000000001';

-- Performance view.
insert into public.ai_os_usage(agent_id, provider, model, input_tokens, output_tokens, cost_usd, provider_account_id, queue_ms, duration_ms, tokens_per_second)
 values ('33333333-3333-4333-8333-000000000001','x','qwen3:8b',100,50,0,'22222222-2222-4222-8222-000000000001',10,2000,25.0), ('33333333-3333-4333-8333-000000000001','x','qwen3:8b',100,50,0,'22222222-2222-4222-8222-000000000001',30,4000,35.0);
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a2',false);
select pg_temp.check((select (calls, avg_ms, avg_queue_ms, max_queue_ms, avg_tokens_per_second) = (2, 3000, 20, 30, 30.0) from public.ai_os_inference_performance where model='qwen3:8b'), 'performance view');
reset role;
