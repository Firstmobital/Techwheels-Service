-- AI OS: import agents from other platforms (first: GrokBot) as native AI employees.
--
--   ai_os_agent_migrations   one row per imported agent: source, mapping report,
--                            pilot checklist, backup location, final status.
--   storage ai-os-agent-files  private files: <agent id>/<file> (the agent's files)
--                            and migrations/<id>/... (backups of the original export).
--   ai_os_import_agent       creates the agent (paused, agent host), its knowledge,
--                            schedules (off) and read-only history in one transaction.
--   ai_os_migration_*        record backups, pilot checks and the original's deletion.
--
-- "Safe to delete original" is computed here, never set by a client: every pilot
-- check passed and a backup is stored. Deleting the original is a human act the
-- CRM only records.

create table if not exists public.ai_os_agent_migrations (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.ai_control_agent_registry(id) on delete set null,
  agent_name text not null check (char_length(trim(agent_name)) between 1 and 100),
  source_system text not null default 'grokbot' check (source_system ~ '^[a-z0-9_-]{1,40}$'),
  source_bot_id text check (char_length(source_bot_id) <= 200),
  source_bot_name text check (char_length(source_bot_name) <= 200),
  status text not null default 'imported' check (status in ('imported','testing','ready','safe_to_delete','failed')),
  report jsonb not null default '{}'::jsonb check (jsonb_typeof(report) = 'object'),
  checks jsonb not null default '{}'::jsonb check (jsonb_typeof(checks) = 'object'),
  backup_path text check (backup_path ~ '^migrations/[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  backup_sha256 text check (backup_sha256 ~ '^[0-9a-f]{64}$'),
  backup_bytes bigint,
  conversation_ids uuid[] not null default '{}'::uuid[],
  original_deleted_at timestamptz,
  original_deleted_by uuid,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_os_agent_migrations_agent_idx on public.ai_os_agent_migrations(agent_id);

drop trigger if exists ai_os_agent_migrations_touch on public.ai_os_agent_migrations;
create trigger ai_os_agent_migrations_touch before update on public.ai_os_agent_migrations
  for each row execute function public.ai_os_touch();

alter table public.ai_os_agent_migrations enable row level security;
revoke all on public.ai_os_agent_migrations from public, anon, authenticated;
grant select on public.ai_os_agent_migrations to authenticated;
drop policy if exists ai_os_agent_migrations_read on public.ai_os_agent_migrations;
create policy ai_os_agent_migrations_read on public.ai_os_agent_migrations for select to authenticated
  using ((select public.ai_os_allowed('view')));

-- ─────────────────────────────────────────────────────────────────────────────
-- Private file store. Agent files: view to read, create to upload, approve to
-- delete. Migration backups (conversation history): approve only.
-- ─────────────────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit)
values ('ai-os-agent-files', 'ai-os-agent-files', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists ai_os_agent_files_read on storage.objects;
create policy ai_os_agent_files_read on storage.objects for select to authenticated
  using (bucket_id = 'ai-os-agent-files'
         and (select public.ai_os_allowed(case when name like 'migrations/%' then 'approve' else 'view' end)));
drop policy if exists ai_os_agent_files_insert on storage.objects;
create policy ai_os_agent_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'ai-os-agent-files'
              and (select public.ai_os_allowed(case when name like 'migrations/%' then 'approve' else 'create' end)) and name not like 'browser/%');
drop policy if exists ai_os_agent_files_delete on storage.objects;
create policy ai_os_agent_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'ai-os-agent-files' and (select public.ai_os_allowed('approve')));

-- ─────────────────────────────────────────────────────────────────────────────
-- Status from checks. Keep MIGRATION_CHECKS in src/lib/aiOs/agentImport.js in step.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_migration_check_ids()
returns text[] language sql immutable set search_path = '' as $$
  select array['backup','instructions','conversation','tools','browser','memory','schedule','approvals','restart','independent'];
$$;

create or replace function public.ai_os_migration_status(p_checks jsonb, p_has_backup boolean)
returns text language sql immutable set search_path = '' as $$
  select case
    when exists (select 1 from unnest(public.ai_os_migration_check_ids()) c where p_checks->c->>'status' = 'failed') then 'failed'
    when p_has_backup and not exists (select 1 from unnest(public.ai_os_migration_check_ids()) c
                                      where coalesce(p_checks->c->>'status', '') <> 'passed') then 'safe_to_delete'
    when exists (select 1 from unnest(public.ai_os_migration_check_ids()) c where p_checks ? c) then 'testing'
    else 'imported' end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Import. p_payload is planImport(...).payload from the wizard:
--   { source:{system,bot_id,bot_name,exported_at,via}, agent:{...}, knowledge:[{kind,title,content,tags}],
--     schedules:[{name,cron,timezone,instruction}], conversations:[{title,messages:[{role,text,at}]}],
--     files:[...], report:{...} }
-- The agent starts paused on the AI OS agent host with the mandatory approvals.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ai_os_import_agent(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_a jsonb := p_payload->'agent';
  v_src jsonb := coalesce(p_payload->'source', '{}'::jsonb);
  v_agent uuid;
  v_mig uuid;
  v_acct public.ai_os_provider_accounts;
  v_ops text[];
  v_mods text[];
  v_item jsonb;
  v_msg jsonb;
  v_conv uuid;
  v_convs uuid[] := '{}';
  v_n int := 0;
  v_k int := 0;
  v_s int := 0;
  v_m int := 0;
  v_at timestamptz;
  v_base timestamptz := now() - interval '1 day';
  v_source text := lower(coalesce(nullif(btrim(v_src->>'system'), ''), 'grokbot'));
  v_label text;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if jsonb_typeof(v_a) is distinct from 'object' then raise exception 'payload.agent must be an object' using errcode = '22023'; end if;
  if v_source !~ '^[a-z0-9_-]{1,40}$' then raise exception 'Bad source system' using errcode = '22023'; end if;
  if jsonb_array_length(coalesce(p_payload->'knowledge', '[]')) > 2000
     or jsonb_array_length(coalesce(p_payload->'schedules', '[]')) > 100
     or jsonb_array_length(coalesce(p_payload->'conversations', '[]')) > 200 then
    raise exception 'Export too large: split it into several imports' using errcode = '22023';
  end if;
  if (v_a->>'provider') not in ('Claude Code','Codex','Gemini','Cursor','GitHub Copilot','OpenCode') then
    raise exception 'Imported agents run on the AI OS agent host: choose Claude Code, Codex, Gemini, Cursor, GitHub Copilot or OpenCode' using errcode = '22023';
  end if;
  if nullif(v_a->>'provider_account_id', '') is not null then
    select * into v_acct from public.ai_os_provider_accounts where id = (v_a->>'provider_account_id')::uuid;
    if v_acct.id is null then raise exception 'Provider account not found' using errcode = 'P0002'; end if;
    if public.ai_os_runtime_provider(v_acct.runtime) is distinct from v_a->>'provider' then
      raise exception 'The chosen account is for %, not %', public.ai_os_runtime_provider(v_acct.runtime), v_a->>'provider' using errcode = '22023';
    end if;
  end if;

  v_ops := public.ai_os_text_array(coalesce(v_a->'access'->'operations', '["read"]'), 'access.operations');
  if exists (select 1 from unnest(v_ops) o where o not in ('read','delegate','message','memory_write','external_send','crm_write','github_write','browse')) then
    raise exception 'Unknown operation in access.operations' using errcode = '22023';
  end if;
  v_mods := public.ai_os_text_array(coalesce(v_a->'access'->'modules', '[]'), 'access.modules');

  insert into public.ai_control_agent_registry(
    name, department, provider, instructions, role, model, execution_environment, provider_account_id,
    engine_config, tools, access, execution_mode, trigger_config, can_message, can_delegate_to,
    monthly_budget_usd, timeout_seconds, max_turns, status, status_detail)
  values (
    btrim(v_a->>'name'), v_a->>'department', v_a->>'provider', v_a->>'instructions', coalesce(v_a->>'role', ''),
    coalesce(v_a->>'model', ''), 'agent_host', v_acct.id,
    jsonb_build_object('imported_from', v_source),
    public.ai_os_text_array(coalesce(v_a->'tools', '[]'), 'tools'),
    jsonb_build_object('branches', coalesce(v_a->'access'->'branches', '[]'), 'modules', to_jsonb(v_mods),
                       'operations', to_jsonb(v_ops), 'include_contact_details', false),
    'manual', '{}'::jsonb, '{}'::uuid[],
    coalesce(array(select x::uuid from jsonb_array_elements_text(coalesce(v_a->'can_delegate_to', '[]')) x
                   where exists (select 1 from public.ai_control_agent_registry r where r.id = x::uuid and not r.archived)), '{}'),
    least(greatest(coalesce((v_a->>'monthly_budget_usd')::numeric, 25), 0), 100000),
    least(greatest(coalesce((v_a->>'timeout_seconds')::int, 600), 10), 3600),
    least(greatest(coalesce((v_a->>'max_turns')::int, 20), 1), 50),
    'paused', format('Imported from %s: paused until its pilot checks pass', v_source))
  returning id into v_agent;

  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'knowledge', '[]')) loop
    insert into public.ai_os_knowledge(scope, agent_id, kind, title, content, tags, pinned, source)
    values ('agent', v_agent, coalesce(nullif(v_item->>'kind', ''), 'knowledge'), left(btrim(v_item->>'title'), 200), v_item->>'content',
            coalesce(array(select left(t, 60) from jsonb_array_elements_text(coalesce(v_item->'tags', '[]')) t limit 10), '{}'),
            (v_item->>'kind') = 'sop' and (v_item->>'title') in ('Business rules', 'Original instructions'), 'human');
    v_k := v_k + 1;
  end loop;

  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'schedules', '[]')) loop
    insert into public.ai_os_schedules(name, cron, timezone, target_type, agent_id, instruction, enabled)
    values (left(btrim(v_item->>'name'), 120), v_item->>'cron', coalesce(nullif(v_item->>'timezone', ''), 'Asia/Kolkata'),
            'agent', v_agent, left(v_item->>'instruction', 8000), false);
    v_s := v_s + 1;
  end loop;

  v_label := initcap(v_source);
  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'conversations', '[]')) loop
    insert into public.ai_os_conversations(kind, title, external_ref)
    values ('direct', left(format('[%s] %s', v_label, btrim(v_item->>'title')), 200), format('import:%s:%s', v_source, coalesce(v_src->>'bot_id', '')))
    returning id into v_conv;
    insert into public.ai_os_conversation_agents(conversation_id, agent_id) values (v_conv, v_agent);
    v_n := 0;
    for v_msg in select * from jsonb_array_elements(coalesce(v_item->'messages', '[]')) loop
      v_n := v_n + 1;
      v_m := v_m + 1;
      if v_m > 20000 then raise exception 'Too many messages: split the export' using errcode = '22023'; end if;
      begin v_at := (v_msg->>'at')::timestamptz; exception when others then v_at := null; end;
      insert into public.ai_os_messages(conversation_id, sender_type, sender_agent_id, sender_label, body, metadata, created_at)
      values (v_conv,
              case v_msg->>'role' when 'assistant' then 'agent' when 'user' then 'external' else 'system' end,
              case when v_msg->>'role' = 'assistant' then v_agent end,
              case v_msg->>'role' when 'assistant' then null when 'user' then format('%s user (imported)', v_label) else format('%s (imported)', v_label) end,
              left(v_msg->>'text', 20000),
              jsonb_build_object('imported', true, 'source', v_source, 'original_at', v_msg->>'at'),
              coalesce(v_at, v_base + make_interval(secs => v_n)));
    end loop;
    -- Read-only archive: no new messages and no runs from this history.
    update public.ai_os_conversations
       set frozen_at = now(), last_message_at = (select max(created_at) from public.ai_os_messages where conversation_id = v_conv)
     where id = v_conv;
    v_convs := v_convs || v_conv;
  end loop;

  insert into public.ai_os_agent_migrations(agent_id, agent_name, source_system, source_bot_id, source_bot_name, report, conversation_ids)
  values (v_agent, btrim(v_a->>'name'), v_source, nullif(v_src->>'bot_id', ''), nullif(v_src->>'bot_name', ''),
          coalesce(p_payload->'report', '{}'::jsonb) || jsonb_build_object(
            'source', v_src, 'files', coalesce(p_payload->'files', '[]'::jsonb),
            'imported', jsonb_build_object('knowledge', v_k, 'schedules', v_s, 'conversations', coalesce(array_length(v_convs, 1), 0), 'messages', v_m)),
          v_convs)
  returning id into v_mig;

  perform public.ai_os_log('human', 'agent.imported', 'agent', v_agent::text,
    format('Imported "%s" from %s', btrim(v_a->>'name'), v_label),
    jsonb_build_object('migration_id', v_mig, 'knowledge', v_k, 'schedules', v_s, 'messages', v_m));
  return jsonb_build_object('agent_id', v_agent, 'migration_id', v_mig, 'knowledge', v_k, 'schedules', v_s,
                            'conversations', coalesce(array_length(v_convs, 1), 0), 'messages', v_m);
end; $$;
revoke all on function public.ai_os_import_agent(jsonb) from public, anon;
grant execute on function public.ai_os_import_agent(jsonb) to authenticated;

-- Records where the original export's backup is stored (uploaded by the wizard).
create or replace function public.ai_os_migration_set_backup(p_migration uuid, p_path text, p_sha256 text, p_bytes bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_agent_migrations;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v from public.ai_os_agent_migrations where id = p_migration for update;
  if v.id is null then raise exception 'Migration not found' using errcode = 'P0002'; end if;
  if p_path is null or p_path not like format('migrations/%s/%%', p_migration) then raise exception 'Backup path must be under migrations/%/', p_migration using errcode = '22023'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'ai-os-agent-files' and o.name = p_path) then
    raise exception 'Backup file not found in storage' using errcode = 'P0002';
  end if;
  v.checks := v.checks || jsonb_build_object('backup', jsonb_build_object('status', 'passed', 'detail', format('Stored %s (%s bytes)', p_path, p_bytes), 'at', now(), 'by', auth.uid()));
  update public.ai_os_agent_migrations
     set backup_path = p_path, backup_sha256 = lower(p_sha256), backup_bytes = p_bytes, checks = v.checks,
         status = public.ai_os_migration_status(v.checks, true)
   where id = p_migration;
  perform public.ai_os_log('human', 'migration.backup_stored', 'agent_migration', p_migration::text, format('Backup stored for "%s"', v.agent_name));
end; $$;
revoke all on function public.ai_os_migration_set_backup(uuid, text, text, bigint) from public, anon;
grant execute on function public.ai_os_migration_set_backup(uuid, text, text, bigint) to authenticated;

-- Records one pilot check. p_evidence: e.g. {task_id, note}. 'backup' is set only by ai_os_migration_set_backup.
create or replace function public.ai_os_migration_record_check(p_migration uuid, p_check text, p_status text, p_detail text default null, p_evidence jsonb default '{}'::jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_agent_migrations; v_status text;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if not (p_check = any(public.ai_os_migration_check_ids())) or p_check = 'backup' then raise exception 'Unknown check %', p_check using errcode = '22023'; end if;
  if p_status not in ('passed','failed','pending') then raise exception 'Status must be passed, failed or pending' using errcode = '22023'; end if;
  select * into v from public.ai_os_agent_migrations where id = p_migration for update;
  if v.id is null then raise exception 'Migration not found' using errcode = 'P0002'; end if;
  if v.original_deleted_at is not null then raise exception 'The original was already deleted; checks are closed' using errcode = '55000'; end if;
  v.checks := case when p_status = 'pending' then v.checks - p_check
                   else v.checks || jsonb_build_object(p_check, jsonb_build_object('status', p_status, 'detail', left(coalesce(p_detail, ''), 2000),
                        'evidence', coalesce(p_evidence, '{}'::jsonb), 'at', now(), 'by', auth.uid())) end;
  v_status := public.ai_os_migration_status(v.checks, v.backup_path is not null);
  update public.ai_os_agent_migrations set checks = v.checks, status = v_status where id = p_migration;
  perform public.ai_os_log('human', 'migration.check', 'agent_migration', p_migration::text,
    format('"%s": %s %s', v.agent_name, p_check, p_status), jsonb_build_object('status', v_status));
  return v_status;
end; $$;
revoke all on function public.ai_os_migration_record_check(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.ai_os_migration_record_check(uuid, text, text, text, jsonb) to authenticated;

-- A human confirms they deleted the original. Refused until the migration is safe_to_delete.
create or replace function public.ai_os_migration_mark_original_deleted(p_migration uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_agent_migrations;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into v from public.ai_os_agent_migrations where id = p_migration for update;
  if v.id is null then raise exception 'Migration not found' using errcode = 'P0002'; end if;
  if public.ai_os_migration_status(v.checks, v.backup_path is not null) <> 'safe_to_delete' then
    raise exception 'Not safe to delete the original yet: every pilot check must pass and a backup must be stored' using errcode = '55000';
  end if;
  update public.ai_os_agent_migrations set original_deleted_at = now(), original_deleted_by = auth.uid() where id = p_migration;
  perform public.ai_os_log('human', 'migration.original_deleted', 'agent_migration', p_migration::text, format('Original of "%s" recorded as deleted', v.agent_name));
end; $$;
revoke all on function public.ai_os_migration_mark_original_deleted(uuid) from public, anon;
grant execute on function public.ai_os_migration_mark_original_deleted(uuid) to authenticated;

revoke all on function public.ai_os_migration_status(jsonb, boolean) from public, anon;
revoke all on function public.ai_os_migration_check_ids() from public, anon;
