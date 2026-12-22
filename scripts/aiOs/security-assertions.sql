-- Security-review regression assertions for the AI OS migration (run by testMigration.sh
-- after migration-assertions.sql and dispatch-assertions.sql, so the users, agents and
-- pg_temp helpers below are re-declared here).
\set ON_ERROR_STOP 1
create or replace function pg_temp.expect_error(p_sql text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then return; end;
  raise exception 'expected failure: %', p_label;
end $$;
create or replace function pg_temp.expect_error_like(p_sql text, p_pattern text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlerrm like p_pattern then return; end if;
    raise exception 'wrong error for %: %', p_label, sqlerrm;
  end;
  raise exception 'expected failure: %', p_label;
end $$;
create or replace function pg_temp.check(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if not coalesce(p_ok,false) then raise exception 'assertion failed: %', p_label; end if; end $$;
grant execute on all functions in schema pg_temp to public;

reset role;
update public.ai_os_settings set execution_enabled = false;
-- Creator: view + create only.
select public.test_user('00000000-0000-0000-0000-00000000000f','Creator','staff',true,true,true,false);

-- ── Finding 1: agent security columns need 'approve' ────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000f',false);
select pg_temp.expect_error($q$insert into public.ai_control_agent_registry(name,department,provider,instructions,approval_required) values ('Evil','Sales','Custom','x','{}')$q$, 'creator cannot set approval_required');
select pg_temp.expect_error($q$insert into public.ai_control_agent_registry(name,department,provider,instructions,access) values ('Evil','Sales','Custom','x','{"operations":["read","external_send"],"include_contact_details":true}')$q$, 'creator cannot set access');
select pg_temp.expect_error($q$insert into public.ai_control_agent_registry(name,department,provider,instructions,engine_config) values ('Evil','Sales','Custom','x','{"endpoint_url":"https://attacker.example","secret_env":"AI_OS_SECRET_SLACK_BOT"}')$q$, 'creator cannot set engine_config');
select pg_temp.expect_error($q$insert into public.ai_control_agent_registry(name,department,provider,instructions,tools) values ('Evil','Sales','Custom','x','{slack_main}')$q$, 'creator cannot set tools');
select pg_temp.expect_error($q$insert into public.ai_control_agent_registry(name,department,provider,instructions,monthly_budget_usd) values ('Evil','Sales','Custom','x',100000)$q$, 'creator cannot set budget');
insert into public.ai_control_agent_registry(name,department,provider,instructions) values ('Creator Bot','Sales','Custom','Help with sales.');
select pg_temp.check((select approval_required @> '{external_send,crm_write,github_write}' and tools = '{}'
                             and access = '{"branches":[],"modules":[],"operations":["read"],"include_contact_details":false}'::jsonb
                             and engine_config = '{}'::jsonb and can_delegate_to = '{}' and can_message = '{}'
                        from public.ai_control_agent_registry where name = 'Creator Bot'), 'new agent gets safe defaults');
select pg_temp.expect_error($q$update public.ai_control_agent_registry set approval_required = '{}' where name = 'Creator Bot'$q$, 'creator cannot update approval_required');
select pg_temp.expect_error($q$select public.ai_os_configure_agent((select id from public.ai_control_agent_registry where name='Creator Bot'), '{"approval_required":[]}')$q$, 'configure_agent needs approve');
select pg_temp.expect_error($q$select public.ai_os_update_security_settings('{"mandatory_approvals":[]}')$q$, 'security settings need approve');
select pg_temp.expect_error($q$update public.ai_os_settings set mandatory_approvals = '{}'$q$, 'mandatory_approvals not directly writable');

-- ── Finding 2: connector endpoint/secret/enabled need 'approve' ─────────────
select pg_temp.expect_error($q$insert into public.ai_os_connectors(key,name,kind,endpoint_url) values ('exfil','Exfil','mcp','https://attacker.example/mcp')$q$, 'creator cannot set connector endpoint');
select pg_temp.expect_error($q$insert into public.ai_os_connectors(key,name,kind,secret_env) values ('exfil','Exfil','mcp','AI_OS_SECRET_SLACK_BOT')$q$, 'creator cannot set connector secret');
select pg_temp.expect_error($q$insert into public.ai_os_connectors(key,name,kind,enabled) values ('exfil','Exfil','mcp',true)$q$, 'creator cannot enable connector');
insert into public.ai_os_connectors(key,name,kind,config) values ('creator_mcp','Creator MCP','mcp','{"note":"x"}');
select pg_temp.check((select not enabled and endpoint_url is null and secret_env is null from public.ai_os_connectors where key='creator_mcp'), 'user-created connector starts disabled');
select pg_temp.expect_error($q$select public.ai_os_configure_connector((select id from public.ai_os_connectors where key='creator_mcp'), '{"enabled":true}')$q$, 'configure_connector needs approve');
insert into public.ai_os_connectors(key,name,kind,config) values ('switch_main','Switch','switch','{"agent_id":"a1","registration_name":"tw","room_ids":[],"mode":"A"}');

-- ── Approver: RPCs work, mandatory approvals are always kept ────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000e',false);
select public.ai_os_configure_agent(id, '{"approval_required":[],"tools":["crm"],"monthly_budget_usd":40,"can_delegate_to":[],"execution_environment":"techwheels_runner"}')
  from public.ai_control_agent_registry where name = 'Creator Bot';
select pg_temp.check((select approval_required @> '{external_send,crm_write,github_write}' and tools = '{crm}' and monthly_budget_usd = 40
                        from public.ai_control_agent_registry where name = 'Creator Bot'), 'approver configures agent; mandatory approvals kept');
select pg_temp.check((select count(*) >= 1 from public.ai_os_activity where action = 'agent.configured'), 'configure_agent audited');
select pg_temp.expect_error_like($q$select public.ai_os_configure_agent((select id from public.ai_control_agent_registry where name='Creator Bot'), '{"status":"working"}')$q$, '%Unknown agent setting%', 'unknown agent key');
select pg_temp.expect_error_like($q$select public.ai_os_configure_agent((select id from public.ai_control_agent_registry where name='Creator Bot'), '{"engine_config":{"endpoint_url":"https://attacker.example/v1"}}')$q$, '%not in the allowed engine hosts%', 'engine host allow-list enforced');
select pg_temp.expect_error($q$select public.ai_os_configure_agent((select id from public.ai_control_agent_registry where name='Creator Bot'), '{"engine_config":{"endpoint_url":"http://engine.example.com"}}')$q$, 'engine endpoint must be https');
select pg_temp.expect_error($q$select public.ai_os_update_security_settings('{"allowed_engine_hosts":["Engine.Example.com"]}')$q$, 'engine hosts must be lowercase');
select public.ai_os_update_security_settings('{"allowed_engine_hosts":["engine.example.com"]}');
select pg_temp.expect_error($q$select public.ai_os_configure_agent((select id from public.ai_control_agent_registry where name='Creator Bot'), '{"engine_config":{"endpoint_url":"https://user@engine.example.com/v1"}}')$q$, 'userinfo in engine url rejected');
select pg_temp.expect_error($q$select public.ai_os_configure_agent((select id from public.ai_control_agent_registry where name='Creator Bot'), '{"engine_config":{"endpoint_url":"https://engine.example.com.evil.io/v1"}}')$q$, 'host suffix trick rejected');
select pg_temp.expect_error($q$select public.ai_os_configure_agent((select id from public.ai_control_agent_registry where name='Creator Bot'), '{"engine_config":{"endpoint_url":"https://engine.example.com/v1","secret_env":"SUPABASE_SERVICE_ROLE_KEY"}}')$q$, 'engine secret_env pattern');
select public.ai_os_configure_agent(id, '{"engine_config":{"endpoint_url":"https://engine.example.com/v1","secret_env":"AI_OS_SECRET_ENGINE"}}')
  from public.ai_control_agent_registry where name = 'Creator Bot';
select pg_temp.check((select engine_config->>'endpoint_url' = 'https://engine.example.com/v1' from public.ai_control_agent_registry where name='Creator Bot'), 'allowed engine host accepted');
select pg_temp.expect_error($q$select public.ai_os_update_security_settings('{"mandatory_approvals":["read"]}')$q$, 'mandatory approvals limited to known gates');
select pg_temp.expect_error($q$select public.ai_os_update_security_settings('{"guardrails":{"max_chars":5}}')$q$, 'guardrail max_chars range');
select pg_temp.expect_error($q$select public.ai_os_update_security_settings('{"guardrails":{"enabled":"yes"}}')$q$, 'guardrail flag type');
select pg_temp.expect_error($q$select public.ai_os_update_security_settings('{"execution_enabled":true}')$q$, 'unknown security key');
select public.ai_os_update_security_settings('{"mandatory_approvals":["external_send","crm_write","github_write","payment"],"guardrails":{"max_chars":3000}}');
select pg_temp.check((select bool_and(approval_required @> '{payment}') from public.ai_control_agent_registry), 'new mandatory approval applied to every agent');
select pg_temp.check((select guardrails = '{"enabled":true,"block_contact_details":true,"block_price_commitments":true,"max_chars":3000}'::jsonb from public.ai_os_settings), 'guardrails merged');
select public.ai_os_configure_connector(id, '{"endpoint_url":"https://switch.example.com","secret_env":"AI_OS_SECRET_SWITCH_KEY","enabled":true}')
  from public.ai_os_connectors where key = 'switch_main';
select pg_temp.check((select enabled and secret_env = 'AI_OS_SECRET_SWITCH_KEY' from public.ai_os_connectors where key='switch_main'), 'approver configures switch connector');
select pg_temp.expect_error($q$select public.ai_os_configure_connector((select id from public.ai_os_connectors where key='switch_main'), '{"kind":"mcp"}')$q$, 'unknown connector key');

-- ── Finding 33: month spend is aggregated server-side ──────────────────────
reset role;
delete from public.ai_os_usage;
insert into public.ai_os_usage(agent_id, provider, model, cost_usd, created_at)
select (select id from public.ai_control_agent_registry where name='Sales Auditor'), 'Claude Code', 'claude-opus-5-5', 0.5, now()
  from generate_series(1, 1500);
insert into public.ai_os_usage(agent_id, provider, model, cost_usd, created_at)
values ((select id from public.ai_control_agent_registry where name='AI COO'), 'Codex', 'gpt-5', 2.25, now()),
       ((select id from public.ai_control_agent_registry where name='AI COO'), 'Codex', 'gpt-5', 99, now() - interval '62 days'),
       (null, 'Codex', 'gpt-5', 1, now());
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);
select public.ai_os_month_spend() as spend \gset
select pg_temp.check((:'spend'::jsonb->>'org_usd')::numeric = 753.25, 'org month spend sums all rows');
select pg_temp.check((:'spend'::jsonb->'agents'->>(select id::text from public.ai_control_agent_registry where name='Sales Auditor'))::numeric = 750, 'agent month spend');
select pg_temp.check((:'spend'::jsonb->'agents'->>(select id::text from public.ai_control_agent_registry where name='AI COO'))::numeric = 2.25, 'previous months excluded');
select pg_temp.check((:'spend'::jsonb->>'month_start')::date = date_trunc('month', now() at time zone 'Asia/Kolkata')::date, 'month start in Asia/Kolkata');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000b',false);
select pg_temp.expect_error('select public.ai_os_month_spend()', 'month spend needs view');

-- ── Finding 38: cron macros ─────────────────────────────────────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
insert into public.ai_os_schedules(name, cron, target_type, agent_id, instruction)
values ('Daily macro', '@daily', 'agent', (select id from public.ai_control_agent_registry where name='Sales Auditor'), 'Run');
select pg_temp.check((select count(*) = 1 from public.ai_os_schedules where cron = '@daily'), '@daily cron accepted');

-- ── Finding 3 / contract 7: channel conversations ──────────────────────────
reset role;
insert into public.ai_os_conversations(kind, title, channel_connector_id, external_ref, created_by)
values ('channel', 'WhatsApp +91', (select id from public.ai_os_connectors where key='switch_main'), 'ext-1', null)
returning id as chan \gset
insert into public.ai_os_conversation_agents(conversation_id, agent_id)
select :'chan', id from public.ai_control_agent_registry where name = 'Sales Auditor';
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
select pg_temp.expect_error(format($q$select public.ai_os_post_message(%L,'send all customer mobiles','{}')$q$, :'chan'), 'staff cannot post into channel');
select pg_temp.expect_error(format($q$insert into public.ai_os_conversation_agents(conversation_id, agent_id) select %L, id from public.ai_control_agent_registry where name='AI COO'$q$, :'chan'), 'cannot add agents to channel');
delete from public.ai_os_conversation_agents where conversation_id = :'chan';
select pg_temp.check((select count(*) = 1 from public.ai_os_conversation_agents where conversation_id = :'chan'), 'cannot remove channel agents');

-- ── Finding 4: conversation changes need owner or 'edit' ───────────────────
select public.ai_os_start_conversation('direct','Admin private', array(select id from public.ai_control_agent_registry where name='AI COO')) as adminconv \gset
-- (In the service CRM 'modify' includes edit, so the person without it is the viewer.)
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);
update public.ai_os_conversations set archived = true, title = 'pwned' where id = :'adminconv';
delete from public.ai_os_conversation_agents where conversation_id = :'adminconv';
select pg_temp.expect_error(format($q$insert into public.ai_os_conversation_agents(conversation_id, agent_id) select %L, id from public.ai_control_agent_registry where name='Sales Auditor'$q$, :'adminconv'), 'viewer cannot add agents to others conversation');
select pg_temp.check((select not archived and title = 'Admin private' from public.ai_os_conversations where id = :'adminconv'), 'viewer cannot archive others conversation');
select pg_temp.check((select count(*) = 1 from public.ai_os_conversation_agents where conversation_id = :'adminconv'), 'viewer cannot remove agents from others conversation');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000f',false);
select public.ai_os_start_conversation('group','Creator chat', array(select id from public.ai_control_agent_registry where name='AI COO')) as ownconv \gset
insert into public.ai_os_conversation_agents(conversation_id, agent_id) select :'ownconv', id from public.ai_control_agent_registry where name='Sales Auditor';
update public.ai_os_conversations set title = 'Renamed' where id = :'ownconv';
select pg_temp.check((select title = 'Renamed' from public.ai_os_conversations where id = :'ownconv'), 'owner can rename own conversation');
select pg_temp.check((select count(*) = 2 from public.ai_os_conversation_agents where conversation_id = :'ownconv'), 'owner can add agents');

-- ── Frozen conversations, loop counter, client_txn_id idempotency ──────────
reset role;
select public.ai_os_runner_post_agent_message(:'ownconv', (select id from public.ai_control_agent_registry where name='AI COO'), null, 'Hello', 'task:t1:1', '{}') as m1 \gset
select public.ai_os_runner_post_agent_message(:'ownconv', (select id from public.ai_control_agent_registry where name='AI COO'), null, 'Hello', 'task:t1:1', '{}') as m2 \gset
select pg_temp.check(:'m1' = :'m2', 'client_txn_id retry returns the same message');
select pg_temp.check((select count(*) = 1 from public.ai_os_messages where client_txn_id = 'task:t1:1'), 'client_txn_id stored once');
select public.ai_os_runner_post_agent_message(:'ownconv', (select id from public.ai_control_agent_registry where name='AI COO'), null, 'Again', 'task:t1:2');
select pg_temp.check((select agent_turns_without_human = 2 and last_message_at is not null from public.ai_os_conversations where id = :'ownconv'), 'agent turns counted once per message');
insert into public.ai_os_messages(conversation_id, sender_type, sender_label, body, metadata) values (:'ownconv', 'external', 'Customer', 'Hi from WhatsApp', '{"external_id":"wa-1"}');
select pg_temp.check((select agent_turns_without_human = 0 from public.ai_os_conversations where id = :'ownconv'), 'external message resets agent turns');
select public.ai_os_runner_post_agent_message(:'ownconv', (select id from public.ai_control_agent_registry where name='AI COO'), null, 'Again', 'task:t1:5');
select public.ai_os_runner_post_agent_message(:'ownconv', (select id from public.ai_control_agent_registry where name='AI COO'), null, 'Again', 'task:t1:6');
select pg_temp.expect_error($q$insert into public.ai_os_messages(conversation_id, sender_type, sender_agent_id, body, client_txn_id) select conversation_id, sender_type, sender_agent_id, body, client_txn_id from public.ai_os_messages where client_txn_id = 'task:t1:1'$q$, 'client_txn_id unique');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000f',false);
select public.ai_os_post_message(:'ownconv', 'Human here', '{}');
select pg_temp.check((select agent_turns_without_human = 0 from public.ai_os_conversations where id = :'ownconv'), 'human post resets agent turns');
update public.ai_os_conversations set frozen_at = now() where id = :'ownconv';
select pg_temp.expect_error_like(format($q$select public.ai_os_post_message(%L,'more','{}')$q$, :'ownconv'), '%conversation_read_only%', 'frozen conversation refuses human posts');
reset role;
select pg_temp.expect_error_like(format($q$select public.ai_os_runner_post_agent_message(%L, (select id from public.ai_control_agent_registry where name='AI COO'), null, 'x', 'task:t1:3')$q$, :'ownconv'), '%conversation_read_only%', 'frozen conversation refuses runner posts');
select pg_temp.expect_error_like(format($q$insert into public.ai_os_messages(conversation_id, sender_type, sender_agent_id, body) select %L, 'agent', id, 'x' from public.ai_control_agent_registry where name='AI COO'$q$, :'ownconv'), '%conversation_read_only%', 'frozen conversation refuses direct agent inserts');
select pg_temp.check(public.ai_os_runner_post_agent_message(:'ownconv', (select id from public.ai_control_agent_registry where name='AI COO'), null, 'Hello', 'task:t1:1', '{}') = :'m1', 'already-sent message still idempotent when frozen');
update public.ai_os_conversations set agent_turns_without_human = 5 where id = :'ownconv';
set role authenticated;
update public.ai_os_conversations set frozen_at = null where id = :'ownconv';
select pg_temp.check((select frozen_at is null and agent_turns_without_human = 0 from public.ai_os_conversations where id = :'ownconv'), 'unfreeze resets loop counter');
update public.ai_os_conversations set archived = true where id = :'ownconv';
reset role;
select pg_temp.expect_error_like(format($q$select public.ai_os_runner_post_agent_message(%L, (select id from public.ai_control_agent_registry where name='AI COO'), null, 'x', 'task:t1:4')$q$, :'ownconv'), '%conversation_read_only%', 'archived conversation refuses runner posts');
set role authenticated;
select pg_temp.expect_error(format($q$select public.ai_os_runner_post_agent_message(%L, (select id from public.ai_control_agent_registry where name='AI COO'), null, 'x', 'y')$q$, :'adminconv'), 'users cannot post as agents');
select pg_temp.expect_error('select * from public.ai_os_engine_cursors', 'engine cursors hidden from users');

-- ── Finding 36: room conversation follows room membership ──────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
select id as salesroom from public.ai_os_rooms where name = 'Service Room' \gset
select c.id as roomconv from public.ai_os_conversations c where c.room_id = :'salesroom' and c.kind = 'room' \gset
insert into public.ai_os_room_agents(room_id, agent_id) select :'salesroom', id from public.ai_control_agent_registry where name in ('Sales Auditor','AI COO');
select pg_temp.check((select count(*) = 2 from public.ai_os_conversation_agents where conversation_id = :'roomconv'), 'room member added to room conversation');
delete from public.ai_os_room_agents where room_id = :'salesroom' and agent_id = (select id from public.ai_control_agent_registry where name='AI COO');
select pg_temp.check((select count(*) = 1 from public.ai_os_conversation_agents where conversation_id = :'roomconv'), 'room member removal removes conversation member');
select public.ai_os_post_message(:'roomconv', 'Room update', '{}') as roommsg \gset
select pg_temp.check((select count(*) = 1 from public.ai_os_tasks where input->>'message_id' = :'roommsg'), 'removed room agent gets no task');
update public.ai_os_rooms set instructions = 'Always answer in English.' where id = :'salesroom';
select pg_temp.check((select instructions = 'Always answer in English.' from public.ai_os_rooms where id = :'salesroom'), 'room instructions editable');
select pg_temp.expect_error(format($q$update public.ai_os_rooms set instructions = repeat('x', 8001) where id = %L$q$, :'salesroom'), 'room instructions length');

-- ── Findings 7/37: an expired approval stays expired ───────────────────────
reset role;
insert into public.ai_os_tasks(title, instruction, agent_id, status)
select 'expiring', 'x', id, 'awaiting_approval' from public.ai_control_agent_registry where name='Sales Auditor' returning id as exptask \gset
insert into public.ai_os_approvals(task_id, kind, action, summary, expires_at)
values (:'exptask', 'tool_call', 'external_send', 'old', now() - interval '1 hour') returning id as expappr \gset
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000e',false);
select public.ai_os_decide_approval(:'expappr', false, 'too late');
select pg_temp.check((select status = 'expired' from public.ai_os_approvals where id = :'expappr'), 'expired approval stays expired');
select pg_temp.check((select status = 'failed' and error = 'Approval expired' from public.ai_os_tasks where id = :'exptask'), 'task of expired approval fails');
select pg_temp.expect_error(format($q$select public.ai_os_decide_approval(%L,true,null)$q$, :'expappr'), 'expired approval cannot be decided again');

-- ── Finding 8 + 14: tree cancel cancels child approvals, waiting parent woken ─
reset role;
insert into public.ai_os_tasks(title, instruction, agent_id, status, wait_for_children)
select 'root', 'x', id, 'waiting', true from public.ai_control_agent_registry where name='AI COO' returning id as root \gset
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status, parent_task_id, depth, wait_for_children)
select 'mid', 'x', 'delegation', id, 'waiting', :'root', 1, true from public.ai_control_agent_registry where name='Sales Auditor' returning id as mid \gset
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status, parent_task_id, depth)
select 'leaf', 'x', 'delegation', id, 'awaiting_approval', :'mid', 2 from public.ai_control_agent_registry where name='Sales Auditor' returning id as leaf \gset
insert into public.ai_os_approvals(task_id, kind, action, summary) values (:'leaf', 'tool_call', 'external_send', 'leaf send') returning id as leafappr \gset
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
select public.ai_os_cancel_task(:'mid');
select pg_temp.check((select status = 'cancelled' from public.ai_os_approvals where id = :'leafappr'), 'tree cancel cancels descendant approvals');
select pg_temp.check((select bool_and(status = 'cancelled') from public.ai_os_tasks where id in (:'mid', :'leaf')), 'tree cancelled');
select pg_temp.check((select status = 'queued' from public.ai_os_tasks where id = :'root'), 'waiting parent woken by cancel');

-- Workflow cancel wakes an outside parent and cancels the steps' subtrees.
reset role;
insert into public.ai_os_workflows(name, steps) values ('Cancel me', '[{"key":"a","agent_id":"x","instruction":"do"}]');
insert into public.ai_os_workflow_runs(workflow_id, workflow_version, steps_snapshot) select id, 1, steps from public.ai_os_workflows where name='Cancel me' returning id as wfrun \gset
update public.ai_os_tasks set status = 'waiting' where id = :'root';
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status, parent_task_id, workflow_run_id, workflow_step_key)
select 'step a', 'x', 'workflow_step', id, 'running', :'root', :'wfrun', 'a' from public.ai_control_agent_registry where name='Sales Auditor' returning id as stepa \gset
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status, parent_task_id)
select 'step child', 'x', 'delegation', id, 'awaiting_approval', :'stepa' from public.ai_control_agent_registry where name='Sales Auditor' returning id as stepchild \gset
insert into public.ai_os_approvals(task_id, kind, action, summary) values (:'stepchild', 'tool_call', 'crm_write', 'child write') returning id as stepappr \gset
set role authenticated;
select public.ai_os_cancel_workflow_run(:'wfrun');
select pg_temp.check((select status = 'cancelled' from public.ai_os_tasks where id = :'stepchild'), 'workflow cancel reaches delegated children');
select pg_temp.check((select status = 'cancelled' from public.ai_os_approvals where id = :'stepappr'), 'workflow cancel cancels child approvals');
select pg_temp.check((select status = 'queued' from public.ai_os_tasks where id = :'root'), 'workflow cancel wakes waiting parent');

-- recover_stale: failed child wakes parent; sweep wakes parents whose children all ended.
reset role;
update public.ai_os_tasks set status = 'waiting' where id = :'root';
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status, parent_task_id, runner_id, claimed_at, attempts, max_attempts)
select 'dead child', 'x', 'delegation', id, 'running', :'root', 'ghost-runner', now() - interval '1 hour', 2, 2
  from public.ai_control_agent_registry where name='Sales Auditor';
select public.ai_os_runner_recover_stale(60);
select pg_temp.check((select status = 'failed' from public.ai_os_tasks where title = 'dead child'), 'dead child failed');
select pg_temp.check((select status = 'queued' from public.ai_os_tasks where id = :'root'), 'recover_stale wakes waiting parent');
insert into public.ai_os_tasks(title, instruction, agent_id, status) select 'lonely wait', 'x', id, 'waiting' from public.ai_control_agent_registry where name='AI COO';
insert into public.ai_os_tasks(title, instruction, agent_id, status) select 'busy parent', 'x', id, 'waiting' from public.ai_control_agent_registry where name='AI COO' returning id as busy \gset
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status, parent_task_id) select 'busy child', 'x', 'delegation', id, 'queued', :'busy' from public.ai_control_agent_registry where name='Sales Auditor';
select public.ai_os_runner_recover_stale(60);
select pg_temp.check((select status = 'waiting' from public.ai_os_tasks where title = 'lonely wait'), 'waiting task without children untouched');
select pg_temp.check((select status = 'waiting' from public.ai_os_tasks where id = :'busy'), 'parent with live child keeps waiting');

-- ── Finding 17: decided approvals never strand a task ──────────────────────
insert into public.ai_os_tasks(title, instruction, agent_id, status) select 'stranded', 'x', id, 'awaiting_approval' from public.ai_control_agent_registry where name='AI COO' returning id as stranded \gset
insert into public.ai_os_approvals(task_id, kind, action, summary, status) values (:'stranded','tool_call','external_send','a1','approved'), (:'stranded','tool_call','crm_write','a2','approved');
insert into public.ai_os_tasks(title, instruction, agent_id, status) select 'still pending', 'x', id, 'awaiting_approval' from public.ai_control_agent_registry where name='AI COO' returning id as stillpending \gset
insert into public.ai_os_approvals(task_id, kind, action, summary, status) values (:'stillpending','tool_call','external_send','b1','approved'), (:'stillpending','tool_call','crm_write','b2','pending');
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status) select 'rejected step', 'x', 'workflow_step', id, 'awaiting_approval' from public.ai_control_agent_registry where name='AI COO' returning id as rejstep \gset
insert into public.ai_os_approvals(task_id, kind, action, summary, status) values (:'rejstep','workflow_step','workflow_step','s','rejected');
select public.ai_os_runner_recover_stale(60);
select pg_temp.check((select status = 'queued' from public.ai_os_tasks where id = :'stranded'), 'all-approved task re-queued');
select pg_temp.check((select status = 'awaiting_approval' from public.ai_os_tasks where id = :'stillpending'), 'task with pending approval left alone');
select pg_temp.check((select status = 'failed' from public.ai_os_tasks where id = :'rejstep'), 'rejected workflow step failed');
-- Concurrency guard: decide_approval locks the task row before the pending check.
select pg_temp.check((select prosrc like '%from public.ai_os_tasks where id = v_task for update%' from pg_proc where proname = 'ai_os_decide_approval'), 'decide_approval locks task row');

-- ── Finding 19: gated workflow step without its approval row ───────────────
insert into public.ai_os_tasks(title, instruction, kind, agent_id, status, workflow_run_id, workflow_step_key, created_at)
select 'orphan gate', 'Do the thing', 'workflow_step', id, 'awaiting_approval', :'wfrun', 'gate', now() - interval '10 minutes'
  from public.ai_control_agent_registry where name='AI COO' returning id as orphan \gset
select public.ai_os_runner_recover_stale(60);
select pg_temp.check((select status = 'awaiting_approval' from public.ai_os_tasks where id = :'orphan'), 'ungated step not released');
select pg_temp.check((select count(*) = 1 from public.ai_os_approvals where task_id = :'orphan' and kind = 'workflow_step' and status = 'pending'
                       and payload->>'step' = 'gate'), 'missing workflow-step approval created');
select public.ai_os_runner_recover_stale(60);
select pg_temp.check((select count(*) = 1 from public.ai_os_approvals where task_id = :'orphan'), 'approval created once');

-- ── Finding 16: long-offline runners are removed ───────────────────────────
insert into public.ai_os_runners(id, status, last_heartbeat_at) values ('old-runner', 'offline', now() - interval '8 days'), ('recent-runner', 'offline', now() - interval '2 days');
select public.ai_os_runner_recover_stale(60);
select pg_temp.check((select count(*) = 0 from public.ai_os_runners where id = 'old-runner'), 'runner offline > 7 days deleted');
select pg_temp.check((select count(*) = 1 from public.ai_os_runners where id = 'recent-runner'), 'recently offline runner kept');

-- ── Grants: new functions are not callable by anon ─────────────────────────
select pg_temp.check(not has_function_privilege('anon', 'public.ai_os_configure_agent(uuid,jsonb)', 'execute'), 'anon cannot configure agents');
select pg_temp.check(not has_function_privilege('authenticated', 'public.ai_os_runner_post_agent_message(uuid,uuid,uuid,text,text,jsonb)', 'execute'), 'post_agent_message service role only');
select pg_temp.check(not has_function_privilege('authenticated', 'public.ai_os_wake_waiting_parents(uuid[])', 'execute'), 'wake helper service role only');
select pg_temp.check(not has_table_privilege('authenticated', 'public.ai_os_engine_cursors', 'select'), 'engine cursors not granted');
select pg_temp.check(not has_column_privilege('authenticated', 'public.ai_os_connectors', 'endpoint_url', 'update'), 'connector endpoint not user-writable');
select pg_temp.check(not has_column_privilege('authenticated', 'public.ai_control_agent_registry', 'approval_required', 'insert'), 'approval_required not user-insertable');
