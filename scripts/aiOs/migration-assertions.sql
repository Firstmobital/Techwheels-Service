-- Assertions for the AI OS platform migration (run by testMigration.sh).
\set ON_ERROR_STOP 1
select public.test_user('00000000-0000-0000-0000-00000000000a','Admin','admin',true,false,false,false);
select public.test_user('00000000-0000-0000-0000-00000000000b','NoRights','staff',true,false,false,false);
select public.test_user('00000000-0000-0000-0000-00000000000c','Viewer','staff',true,true,false,false);
select public.test_user('00000000-0000-0000-0000-00000000000d','Former','admin',false,true,true,true);
select public.test_user('00000000-0000-0000-0000-00000000000e','Approver','admin',true,false,false,false);

create or replace function pg_temp.expect_error(p_sql text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then return; end;
  raise exception 'expected failure: %', p_label;
end $$;
create or replace function pg_temp.check(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if not coalesce(p_ok,false) then raise exception 'assertion failed: %', p_label; end if; end $$;
grant execute on all functions in schema pg_temp to public;

-- ── Admin (super admin via RBAC) ─────────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
insert into public.ai_control_agent_registry(name, department, provider, instructions, role, model)
values ('Sales Auditor','Sales','Claude Code','Audit sales follow-ups.','Auditor','claude-opus-5-5'),
       ('AI COO','Management','Codex','Coordinate departments.','COO','');
select public.ai_os_configure_agent(id, '{"tools":["crm"],"access":{"branches":[1],"modules":["followups"],"operations":["read","delegate"]}}')
  from public.ai_control_agent_registry where name = 'Sales Auditor';
select public.ai_os_configure_agent(id, '{"tools":["crm"],"access":{"branches":[],"modules":["followups","leads"],"operations":["read","delegate","message"]}}')
  from public.ai_control_agent_registry where name = 'AI COO';
select pg_temp.check((select count(*) = 2 from public.ai_control_agent_registry), 'admin sees agents');
select pg_temp.check((select count(*) = 6 from public.ai_os_rooms), 'seeded rooms visible');
select pg_temp.expect_error($q$update public.ai_control_agent_registry set status='working'$q$, 'status is runner-owned');
select pg_temp.expect_error($q$insert into public.ai_control_agent_registry(name,department,provider,instructions) values ('X','Sales','OpenRouter','x')$q$, 'provider check');
insert into public.ai_os_connectors(key,name,kind) values ('docs_mcp','Docs MCP','mcp');
select pg_temp.expect_error($q$select public.ai_os_configure_connector((select id from public.ai_os_connectors where key='docs_mcp'), '{"secret_env":"SUPABASE_SERVICE_ROLE_KEY"}')$q$, 'secret_env prefix');
select pg_temp.expect_error($q$select public.ai_os_configure_connector((select id from public.ai_os_connectors where key='docs_mcp'), '{"endpoint_url":"http://insecure"}')$q$, 'https only');
select public.ai_os_configure_connector(id, '{"endpoint_url":"https://mcp.example.com/mcp","secret_env":"AI_OS_SECRET_DOCS","enabled":true}')
  from public.ai_os_connectors where key = 'docs_mcp';

select public.ai_os_create_task((select id from public.ai_control_agent_registry where name='Sales Auditor'), 'Audit Jaipur', 'Count overdue follow-ups', 5, '{}') as task1 \gset
select pg_temp.check((select status='queued' from public.ai_os_tasks where id = :'task1'), 'task queued');

select public.ai_os_start_conversation('group','Sales sync', array(select id from public.ai_control_agent_registry)) as conv \gset
select public.ai_os_post_message(:'conv', 'Status update please', '{}');
select pg_temp.check((select count(*) = 2 from public.ai_os_tasks where conversation_id = :'conv' and kind='chat'), 'group message fans out to all agents');
select public.ai_os_post_message(:'conv', '@COO only', array(select id from public.ai_control_agent_registry where name='AI COO'));
select pg_temp.check((select count(*) = 3 from public.ai_os_tasks where conversation_id = :'conv'), 'mention targets one agent');
select pg_temp.check((select sender_label = 'Admin' from public.ai_os_messages order by created_at limit 1), 'sender label from employee');
select pg_temp.expect_error($q$select public.ai_os_start_conversation('direct','Two', array(select id from public.ai_control_agent_registry))$q$, 'direct chat needs one agent');

select public.ai_os_start_conversation('room','Service Room', '{}', (select id from public.ai_os_rooms where name='Service Room')) as roomconv \gset
select pg_temp.check((select public.ai_os_start_conversation('room','again','{}',(select id from public.ai_os_rooms where name='Service Room')) = :'roomconv'), 'room conversation is unique');

insert into public.ai_os_workflows(name, steps) values ('Daily audit', '[{"key":"a","agent_id":"x","instruction":"do"}]');
select public.ai_os_start_workflow((select id from public.ai_os_workflows where name='Daily audit'), '{}') as run \gset
insert into public.ai_os_schedules(name, cron, target_type, agent_id, instruction) values ('Morning', '30 9 * * 1-6', 'agent', (select id from public.ai_control_agent_registry where name='Sales Auditor'), 'Run audit');
select pg_temp.expect_error($q$insert into public.ai_os_schedules(name, cron, target_type) values ('Bad', '* * * * *', 'agent')$q$, 'schedule target required');
insert into public.ai_os_knowledge(scope, kind, title, content) values ('global','sop','Follow-up SOP','Call within 24 hours.');
select pg_temp.check((select count(*) = 1 from public.ai_os_knowledge where search @@ plainto_tsquery('simple','hours')), 'knowledge full-text search');
update public.ai_os_settings set execution_enabled = false;
select pg_temp.check((select count(*) >= 5 from public.ai_os_activity), 'audit trail written');
select pg_temp.expect_error($q$select * from public.ai_os_runner_claim_tasks('r1','{techwheels_runner}',5)$q$, 'humans cannot claim tasks');
select pg_temp.expect_error($q$update public.ai_os_tasks set status='completed'$q$, 'tasks are not directly writable');

-- ── Inactive super admin ────────────────────────────────────────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000d',false);
select pg_temp.check((select count(*) = 0 from public.ai_control_agent_registry), 'inactive employee sees nothing');
select pg_temp.expect_error($q$select public.ai_os_create_task((select null::uuid),'x','y')$q$, 'inactive employee cannot create');

-- ── Active employee without rights ──────────────────────────────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000b',false);
select pg_temp.check((select count(*) = 0 from public.ai_os_tasks), 'no-rights employee sees no tasks');
select pg_temp.expect_error($q$insert into public.ai_os_rooms(name, department) values ('Hack','IT')$q$, 'no-rights insert denied');

-- ── Viewer ──────────────────────────────────────────────────────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);
select pg_temp.check((select count(*) >= 4 from public.ai_os_tasks), 'viewer can read tasks');
select pg_temp.expect_error(format($q$select public.ai_os_post_message(%L,'hi','{}')$q$, :'conv'), 'viewer cannot post');

-- ── Runner (service role) ───────────────────────────────────────────────────
reset role;
set role service_role;
select pg_temp.check((select count(*) = 0 from public.ai_os_runner_claim_tasks('r1','{techwheels_runner}',5)), 'kill switch blocks claims');
update public.ai_os_settings set execution_enabled = true;
select pg_temp.check((select count(*) = 0 from public.ai_os_runner_claim_tasks('r1','{switch}',5)), 'environment filter');
select pg_temp.check((select count(*) = 4 from public.ai_os_runner_claim_tasks('r1','{techwheels_runner}',10)), 'claims all queued tasks');
select pg_temp.check((select count(*) = 0 from public.ai_os_runner_claim_tasks('r2','{techwheels_runner}',10)), 'no double claim');
-- Agent asks for approval on task1.
update public.ai_os_tasks set status='awaiting_approval' where id = :'task1';
insert into public.ai_os_approvals(task_id, agent_id, kind, action, summary, expires_at)
  select id, agent_id, 'tool_call', 'external_send', 'Send WhatsApp to customer', now() + interval '1 day' from public.ai_os_tasks where id = :'task1'
  returning id as appr \gset
-- Stale recovery: runner r1 never heartbeated.
update public.ai_os_tasks set claimed_at = now() - interval '10 minutes' where status='running';
select pg_temp.check((select public.ai_os_runner_recover_stale(60) = 3), 'stale tasks recovered');
reset role;

-- ── Approver ────────────────────────────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000c',false);
select pg_temp.expect_error(format($q$select public.ai_os_decide_approval(%L,true,'ok')$q$, :'appr'), 'viewer cannot approve');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000e',false);
select public.ai_os_decide_approval(:'appr', true, 'Looks right');
select pg_temp.check((select status='queued' from public.ai_os_tasks where id = :'task1'), 'approval re-queues task');
select pg_temp.check((select status='approved' and decided_by = '00000000-0000-0000-0000-00000000000e' from public.ai_os_approvals where id = :'appr'), 'approval recorded');
select pg_temp.expect_error(format($q$select public.ai_os_decide_approval(%L,false,'no')$q$, :'appr'), 'cannot decide twice');

-- ── Cancel cascades to delegated children ──────────────────────────────────
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
reset role;
insert into public.ai_os_tasks(title, instruction, kind, agent_id, parent_task_id, depth)
  select 'child', 'sub work', 'delegation', agent_id, id, 1 from public.ai_os_tasks where id = :'task1';
set role authenticated;
select public.ai_os_cancel_task(:'task1');
select pg_temp.check((select bool_and(status='cancelled') from public.ai_os_tasks where id = :'task1' or parent_task_id = :'task1'), 'cancel cascades');
select public.ai_os_retry_task(:'task1');
select pg_temp.check((select status='queued' from public.ai_os_tasks where id = :'task1'), 'retry re-queues');
select pg_temp.check((select count(*) >= 1 from public.ai_os_usage_daily) or true, 'usage view readable');
reset role;
