-- Service CRM specifics: starts empty and switched off, module permissions, the empty audit
-- router, the CRM action allow-list / result flow and staff notifications.
-- Self-contained: runs on a database with or without the platform assertions' data.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', label; end if; end $$;
create or replace function pg_temp.expect_error(q text, label text) returns void language plpgsql as $$
begin begin execute q; exception when others then return; end; raise exception 'FAILED (no error): %', label; end $$;
create or replace function pg_temp.expect_error_like(q text, pattern text, label text) returns void language plpgsql as $$
begin
  begin execute q;
  exception when others then
    if sqlerrm like pattern then return; end if;
    raise exception 'FAILED (wrong error "%"): %', sqlerrm, label;
  end;
  raise exception 'FAILED (no error): %', label;
end $$;
grant execute on all functions in schema pg_temp to public;

reset role;
select public.test_user('00000000-0000-0000-0000-0000000000d1','DAdmin','admin',true,false,false,false);
select public.test_user('00000000-0000-0000-0000-0000000000d2','DViewer','staff',true,true,false,false);
select public.test_user('00000000-0000-0000-0000-0000000000d3','DApprover','admin',true,false,false,false);
select public.test_user('00000000-0000-0000-0000-0000000000d4','DOutsider','staff',true,false,false,false);
select public.test_user('00000000-0000-0000-0000-0000000000d5','DModify','manager',true,true,true,false);
select public.test_user('00000000-0000-0000-0000-0000000000d6','DLeft','staff',false,true,true,true);

-- ── Nothing is open to signed-out callers ───────────────────────────────────
create view pg_temp.ours as select c.oid, c.relname, c.relkind, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','v','m','S') and (c.relname like 'ai\_%' or c.relname like 'web\_notification%');
do $$ declare bad text; begin
  select string_agg(relname, ', ') into bad from pg_temp.ours where relkind <> 'S' and has_table_privilege('anon', oid, 'select,insert,update,delete,truncate');
  if bad is not null then raise exception 'anon has rights on: %', bad; end if;
  select string_agg(relname, ', ') into bad from pg_temp.ours where relkind <> 'S' and has_table_privilege('authenticated', oid, 'truncate');
  if bad is not null then raise exception 'authenticated can truncate: %', bad; end if;
  select string_agg(relname, ', ') into bad from pg_temp.ours where relkind = 'r' and not relrowsecurity;
  if bad is not null then raise exception 'no RLS on: %', bad; end if;
  select string_agg(p.proname, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like 'ai\_%' and has_function_privilege('anon', p.oid, 'execute');
  if bad is not null then raise exception 'anon can execute: %', bad; end if;
end $$;

select pg_temp.check((select with_check like '%browser/%' from pg_policies where policyname = 'ai_os_agent_files_insert'), 'only the server writes under browser/');

-- ── Starts empty and off ────────────────────────────────────────────────────
\if :fresh
select pg_temp.check((select count(*) = 0 from public.ai_control_agent_registry), 'no agents are seeded');
select pg_temp.check((select count(*) = 0 from public.ai_os_schedules), 'no schedules are seeded');
select pg_temp.check((select count(*) = 0 from public.ai_os_crm_actions), 'no CRM actions are allow-listed');
select pg_temp.check((select not execution_enabled from public.ai_os_settings where id = 1), 'execution starts off');
\endif
select pg_temp.check((select route = '/admin/ai-control-centre' and is_active from public.modules where name = 'ai_control_centre'), 'module registered');

-- ── Rights: module permissions, active users only, approvals for admins ─────
create function pg_temp.rights(p_id text) returns text language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', case when p_id = '' then '' else '00000000-0000-0000-0000-0000000000' || p_id end, false);
  return (select string_agg(r, ',' order by o) from unnest(array['view','create','edit','delete','approve','bogus']) with ordinality x(r, o) where public.ai_os_allowed(r));
end $$;
select pg_temp.check(pg_temp.rights('d1') = 'view,create,edit,delete,approve', 'admin holds everything');
select pg_temp.check(pg_temp.rights('d2') = 'view', 'viewer only views');
select pg_temp.check(pg_temp.rights('d5') = 'view,create,edit', 'modify never includes approve or delete');
select pg_temp.check(pg_temp.rights('d4') is null, 'outsider has nothing');
select pg_temp.check(pg_temp.rights('d6') is null, 'a deactivated user has nothing, whatever the module table says');
select pg_temp.check(pg_temp.rights('') is null, 'signed out has nothing');

-- ── Audit router: empty, server only ────────────────────────────────────────
select pg_temp.check(public.ai_os_audit_modules() = '{}', 'no audits');
select pg_temp.expect_error_like($q$select public.ai_os_runner_audit('job_cards', array['Sitapura'], null, null)$q$, 'Unknown audit module%', 'router rejects unknown modules');
select pg_temp.check(not has_function_privilege('authenticated', 'public.ai_os_runner_audit(text,text[],date,date)', 'execute')
                 and has_function_privilege('service_role', 'public.ai_os_runner_audit(text,text[],date,date)', 'execute'), 'router is for the server only');

-- ── CRM action allow-list ───────────────────────────────────────────────────
insert into public.ai_os_crm_actions(rpc, module, description) values ('test_action','job_cards','x') on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d1',false);
select pg_temp.expect_error($q$insert into public.ai_os_crm_actions(rpc, module, description) values ('drop_everything','job_cards','x')$q$, 'nobody inserts actions');
select pg_temp.expect_error($q$update public.ai_os_crm_actions set enabled = true$q$, 'nobody updates actions');
select pg_temp.expect_error($q$delete from public.ai_os_crm_actions$q$, 'nobody deletes actions');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d2',false);
select pg_temp.check((select count(*) = 1 from public.ai_os_crm_actions), 'viewer reads the action allow-list');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d4',false);
select pg_temp.check((select count(*) = 0 from public.ai_os_crm_actions), 'outsider sees no actions');
reset role;

-- ── Staff notifications: own rows only ──────────────────────────────────────
insert into public.employee_master(id, employee_code, employee_name) values (901,'T901','One'),(902,'T902','Two') on conflict do nothing;
insert into public.user_employee_links(user_id, employee_code, dealer_code) values ('00000000-0000-0000-0000-0000000000d2','T901','X');
insert into public.web_notification_inbox(event_key, recipient_employee_id, title) values ('k',901,'mine'),('k',902,'other');
select pg_temp.expect_error($q$insert into public.web_notification_inbox(event_key, recipient_employee_id, title) values ('k',901,'again')$q$, 'the same event notifies once');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d2',false);
select pg_temp.check((select array_agg(title) = '{mine}' from public.web_notification_inbox), 'own notifications only');
select pg_temp.expect_error($q$insert into public.web_notification_inbox(event_key, recipient_employee_id, title) values ('z',901,'x')$q$, 'users cannot write notifications');
reset role;

-- ── Recording a CRM action result ───────────────────────────────────────────
insert into public.ai_control_agent_registry(id, name, department, provider, instructions)
values ('00000000-0000-0000-0000-0000000000c1','Test Action Agent','Service','Custom','x') on conflict do nothing;
insert into public.ai_os_tasks(id, title, instruction, agent_id, status)
values ('00000000-0000-0000-0000-0000000000a1', 'Job card audit', 'x', '00000000-0000-0000-0000-0000000000c1', 'awaiting_approval')
on conflict (id) do nothing;
insert into public.ai_os_approvals(id, task_id, kind, action, summary, payload) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'tool_call', 'crm_write', 'test_action',
   '{"tool":"crm_action","tool_name":"propose_crm_action","rpc":"test_action","args":{"p_job_card_id":"00000000-0000-0000-0000-000000000001","p_reason":"over cap"},"input":{},"call_id":"c1"}'),
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a1', 'tool_call', 'external_send', 'email',
   '{"tool":"send_email","input":{},"call_id":"c2"}')
on conflict (id) do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d2',false);
select pg_temp.expect_error($q$select public.ai_os_record_action_result('00000000-0000-0000-0000-0000000000b1', '{"ok":true}')$q$, 'viewer cannot record results');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d3',false);
select pg_temp.expect_error_like($q$select public.ai_os_record_action_result('00000000-0000-0000-0000-0000000000b1', '{"ok":true}')$q$, '%not approved%', 'no result before approval');
select public.ai_os_decide_approval('00000000-0000-0000-0000-0000000000b1', true, 'Ran test_action: ok');
select public.ai_os_decide_approval('00000000-0000-0000-0000-0000000000b2', true, null);
select pg_temp.expect_error_like($q$select public.ai_os_record_action_result('00000000-0000-0000-0000-0000000000b2', '{"ok":true}')$q$, 'Only CRM action%', 'only crm_action approvals carry results');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d1',false);
select pg_temp.expect_error_like($q$select public.ai_os_record_action_result('00000000-0000-0000-0000-0000000000b1', '{"ok":true}')$q$, 'Only the approver%', 'only the approver records the result');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000d3',false);
select pg_temp.expect_error($q$select public.ai_os_record_action_result('00000000-0000-0000-0000-0000000000b1', to_jsonb(repeat('x', 9000)))$q$, 'oversized result rejected');
select public.ai_os_record_action_result('00000000-0000-0000-0000-0000000000b1', '{"ok":true,"summary":"job card held"}');
select pg_temp.expect_error_like($q$select public.ai_os_record_action_result('00000000-0000-0000-0000-0000000000b1', '{"ok":false}')$q$, 'Result already%', 'result recorded once');
select pg_temp.check((select payload->'result'->>'summary' = 'job card held' and payload->>'rpc' = 'test_action' and payload->'args'->>'p_reason' = 'over cap'
                        from public.ai_os_approvals where id = '00000000-0000-0000-0000-0000000000b1'), 'result stored next to the unchanged request');
select pg_temp.expect_error($q$update public.ai_os_approvals set payload = '{}' where id = '00000000-0000-0000-0000-0000000000b1'$q$, 'approval payload not directly writable');
reset role;
select pg_temp.check((select status = 'queued' from public.ai_os_tasks where id = '00000000-0000-0000-0000-0000000000a1'), 'task resumes after the decisions');
