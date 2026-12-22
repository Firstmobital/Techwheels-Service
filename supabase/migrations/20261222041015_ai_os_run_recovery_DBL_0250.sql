-- AI OS: stuck-run detection and booking recovery (additive).
--
-- 1. Per-task heartbeat: the execution server stamps heartbeat_at on every task
--    it is running (every ~15 s) and progress_at whenever the task does
--    something (a tool call). A live booking run whose heartbeat or progress
--    stops is marked "Stalled": never re-queued, any step in progress becomes
--    "unknown" in the transaction ledger, and the owner is notified.
-- 2. Persistent progress per booking (ai_os_booking_progress), recorded by the
--    agent as it verifies each step on screen. A quote / Sales Order / payment
--    recorded there is also locked in the transaction ledger, so it can never
--    be created a second time.
-- 3. Every live run on a booking that was worked on before carries a RESUME
--    brief: inspect the DMS and CRM first, record what is done, continue from
--    the first unfinished step.
-- 4. Automatic recovery (opt-in per agent, access.workflow_authorization.recovery):
--    a failed live run is resumed once the system is back, at most max_resumes
--    times; then the owner decides.

alter table public.ai_os_tasks
  add column if not exists heartbeat_at timestamptz,
  add column if not exists progress_at timestamptz;

alter table public.ai_os_live_approvals drop constraint if exists ai_os_live_approvals_source_check;
alter table public.ai_os_live_approvals add constraint ai_os_live_approvals_source_check
  check (source = any (array['owner'::text, 'auto'::text, 'recovery'::text]));

create table if not exists public.ai_os_booking_progress (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.ai_control_agent_registry(id) on delete cascade,
  subject text not null,
  scope text,
  row_table text,
  row_key text,
  steps jsonb not null default '{}'::jsonb,
  status text not null default 'in_progress' check (status in ('in_progress', 'interrupted', 'completed')),
  resumes integer not null default 0,
  last_task_id uuid,
  last_event text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists ai_os_booking_progress_subject_uq on public.ai_os_booking_progress (agent_id, lower(subject));
alter table public.ai_os_booking_progress enable row level security;
drop policy if exists ai_os_booking_progress_read on public.ai_os_booking_progress;
create policy ai_os_booking_progress_read on public.ai_os_booking_progress for select using ((select public.ai_os_allowed('view'::text)));

-- ── Heartbeat ──
create or replace function public.ai_os_task_heartbeat(p_runner text, p_beats jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.ai_os_tasks t
     set heartbeat_at = now(),
         progress_at = greatest(t.progress_at, (b->>'progress_at')::timestamptz)
    from jsonb_array_elements(coalesce(p_beats, '[]'::jsonb)) b
   where t.id = (b->>'id')::uuid and t.status = 'running' and t.runner_id = p_runner;
  get diagnostics n = row_count;
  return n;
end $$;

-- ── Notifications to the people an agent's queue notifies ──
create or replace function public.ai_os_notify_agent(p_agent uuid, p_event_key text, p_title text, p_body text, p_payload jsonb default '{}'::jsonb, p_task uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.web_notification_inbox(event_key, recipient_employee_id, booking_id, title, body, action_url, payload)
  select p_event_key, x.e::bigint, null, left(p_title, 200), left(p_body, 1800),
         '/admin/ai-control-centre' || case when p_task is not null then '?tab=tasks&task=' || p_task::text else '' end,
         coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('agent_id', p_agent, 'task_id', p_task)
    from (select distinct e
            from public.ai_control_agent_registry a,
                 jsonb_array_elements(coalesce(a.access->'watch', '[]'::jsonb)) w,
                 jsonb_array_elements_text(coalesce(w->'notify_employee_ids', '[]'::jsonb)) e
           where a.id = p_agent) x
   where x.e ~ '^\d+$'
     and not exists (select 1 from public.web_notification_inbox i where i.event_key = p_event_key and i.recipient_employee_id = x.e::bigint);
  get diagnostics n = row_count;
  return n;
end $$;

-- ── Progress: one step recorded (and quote / SO / payment locked in the ledger) ──
create or replace function public.ai_os_booking_step(p_agent uuid, p_subject text, p_task uuid, p_step text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_entry jsonb;
  v_val text := nullif(btrim(coalesce(p_data->>'value', '')), '');
  v_ledger text := 'none';
  v_id uuid;
begin
  if p_step !~ '^[a-z_]{2,40}$' then raise exception 'Bad step name'; end if;
  if nullif(btrim(coalesce(p_subject, '')), '') is null then raise exception 'No subject'; end if;
  v_entry := coalesce(p_data, '{}'::jsonb) || jsonb_build_object('at', now(), 'task_id', p_task);
  insert into public.ai_os_booking_progress as p (agent_id, subject, steps, last_task_id, status, updated_at)
  values (p_agent, p_subject, jsonb_build_object(p_step, v_entry), p_task, case when p_step = 'crm_writeback' then 'completed' else 'in_progress' end, now())
  on conflict (agent_id, lower(subject)) do update
     set steps = p.steps || jsonb_build_object(p_step, coalesce(p.steps->p_step, '{}'::jsonb) || v_entry),
         last_task_id = p_task,
         status = case when p_step = 'crm_writeback' or p.status = 'completed' then 'completed' else 'in_progress' end,
         updated_at = now();
  if p_step in ('quote', 'sales_order', 'payment') and v_val is not null then
    update public.ai_os_txn_ledger l
       set status = 'done', updated_at = now(),
           detail = coalesce(l.detail, '{}'::jsonb) || jsonb_build_object('value', v_val, 'evidence', left(coalesce(p_data->>'evidence', ''), 500), 'confirmed_by_task', p_task)
     where lower(l.subject) = lower(p_subject) and l.kind = p_step and l.status in ('started', 'unknown', 'done')
    returning l.id into v_id;
    if v_id is not null then
      v_ledger := 'confirmed';
    else
      insert into public.ai_os_txn_ledger(agent_id, task_id, subject, kind, status, detail)
      values (p_agent, p_task, p_subject, p_step, 'done',
              jsonb_build_object('value', v_val, 'evidence', left(coalesce(p_data->>'evidence', ''), 500), 'source', 'found in the application by the agent'));
      v_ledger := 'locked';
    end if;
  end if;
  return jsonb_build_object('ledger', v_ledger);
end $$;

-- ── The RESUME brief added to a live run on a booking that was worked on before ──
create or replace function public.ai_os_booking_resume_brief(p_agent uuid, p_subject text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_pr public.ai_os_booking_progress;
  v_led text;
  v_steps text;
  v_runs integer;
begin
  select * into v_pr from public.ai_os_booking_progress where agent_id = p_agent and lower(subject) = lower(p_subject);
  select string_agg(format('%s: %s%s', l.kind, l.status, coalesce(' (' || nullif(l.detail->>'value', '') || ')', '')), '; ' order by l.created_at)
    into v_led from public.ai_os_txn_ledger l where lower(l.subject) = lower(p_subject) and l.status <> 'cleared';
  select count(*) into v_runs from public.ai_os_live_approvals la where la.agent_id = p_agent and lower(la.subject) = lower(p_subject);
  if v_pr.id is null and v_led is null and v_runs = 0 then return ''; end if;
  select string_agg(format('%s: %s%s%s', e.k, coalesce(e.v->>'status', 'done'),
                           coalesce(' = ' || nullif(e.v->>'value', ''), ''),
                           case when coalesce((e.v->>'clicked')::boolean, false) and nullif(e.v->>'value', '') is null then ' (button clicked; result not yet seen on screen)' else '' end), '; ')
    into v_steps from jsonb_each(coalesce(v_pr.steps, '{}'::jsonb)) e(k, v);
  return 'RESUME: this booking was worked on before (' || v_runs || ' earlier live run(s)'
    || coalesce('; last event: ' || v_pr.last_event, '') || E').\n'
    || '- Transaction ledger (quote / sales_order / payment): ' || coalesce(v_led, 'nothing recorded') || E'\n'
    || '- Recorded progress: ' || coalesce(v_steps, 'nothing recorded') || E'\n'
    || E'HOW TO RESUME (this replaces "start from step 1"):\n'
    || E'1. Change nothing until you have checked the real state. Call booking_progress {"action":"get"}, then open this opportunity in the DMS and check every one of your BOOKING STEPS on screen (opportunity fields, follow-up, stage, model/variant and VC, the Quotes list, the Orders list, the Sales Order''s Booking Details and Payment Details), and the CRM row.\n'
    || E'2. Record each step you see done with booking_progress {"action":"record"}; for a quote, Sales Order or payment give the number shown on screen. Whatever you find in the DMS is then locked: the system refuses to create it again.\n'
    || E'3. Continue from the first step that is not done, with the same rules as a fresh run.\n'
    || E'4. A quote / Sales Order / payment that is "unknown" or "started" in the ledger and that you cannot find in the DMS: stop and report. A person decides; it is never redone blindly.\n'
    || E'5. If the Sales Order and the payment already exist and only the CRM write-back is missing: run booking_progress {"action":"verify_final"} with what the Sales Order shows, then write crm_so_no.';
end $$;

-- ── A live run stopped responding: fail it (never re-queue), mark uncertain steps, notify ──
create or replace function public.ai_os_mark_live_stalled(p_task uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  t public.ai_os_tasks;
  v_subject text;
  v_unknown text;
  v_auto boolean;
  v_name text;
begin
  update public.ai_os_tasks
     set status = 'failed', finished_at = now(), runner_id = null,
         error = left('Stalled: ' || p_reason || '. A step that was in progress is treated as uncertain and is never repeated blindly; the next run first checks the DMS and the CRM.', 1000)
   where id = p_task and status = 'running'
  returning * into t;
  if t.id is null then return false; end if;
  v_subject := t.input->>'subject';
  with u as (
    update public.ai_os_txn_ledger
       set status = 'unknown', updated_at = now(), detail = coalesce(detail, '{}'::jsonb) || jsonb_build_object('note', left('run stalled: ' || p_reason, 300))
     where task_id = p_task and status = 'started'
    returning kind)
  select string_agg(kind, ', ') into v_unknown from u;
  update public.ai_os_booking_progress
     set status = 'interrupted', last_task_id = p_task, last_event = left('stalled: ' || p_reason, 300), updated_at = now()
   where agent_id = t.agent_id and lower(subject) = lower(v_subject) and status <> 'completed';
  select a.name, coalesce((a.access->'workflow_authorization'->'recovery'->>'enabled')::boolean, false)
                 and coalesce((a.access->'workflow_authorization'->'recovery'->>'auto_resume')::boolean, false)
    into v_name, v_auto from public.ai_control_agent_registry a where a.id = t.agent_id;
  insert into public.ai_os_activity(actor_type, actor_agent, action, entity_type, entity_id, summary)
  values ('system', t.agent_id, 'task.stalled', 'task', t.id::text,
          left(format('%s: live run for %s stalled: %s%s', v_name, v_subject, p_reason, coalesce('; uncertain: ' || v_unknown, '')), 480));
  perform public.ai_os_notify_agent(t.agent_id, 'ai_os.live.stalled:' || t.id::text,
    format('%s: booking run stuck — %s', v_name, v_subject),
    format('The live run stopped: %s.%s %s', p_reason,
           coalesce(' A step was in progress (' || v_unknown || '); its outcome is uncertain, so it will not be repeated.', ''),
           case when v_auto then 'It resumes by itself in about 2 minutes: the new run first checks the DMS and the CRM, then continues from the first unfinished step. You will be told how it ends.'
                else 'Nothing is retried automatically. To resume, re-approve the pre-check: the new run first checks the DMS and the CRM, then continues from the first unfinished step.' end),
    jsonb_build_object('kind', 'ai_os_live_stalled', 'subject', v_subject), t.id);
  -- This notice replaces the generic end-of-run message.
  update public.ai_os_live_approvals set notified_at = now() where task_id = t.id and notified_at is null;
  return true;
end $$;

create or replace function public.ai_os_sweep_stalled_live_runs(p_stale_seconds integer default 120)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r record;
  n integer := 0;
  v_reason text;
  v_hb integer;
  v_prog integer;
begin
  for r in
    select t.id, t.claimed_at, t.heartbeat_at, t.progress_at,
           coalesce(a.access->'workflow_authorization'->'recovery', '{}'::jsonb) as rec,
           rn.last_heartbeat_at as runner_hb, rn.capabilities as caps
      from public.ai_os_tasks t
      join public.ai_control_agent_registry a on a.id = t.agent_id
      left join public.ai_os_runners rn on rn.id = t.runner_id
     where t.status = 'running' and coalesce(t.input->>'live', '') = 'true'
       and t.claimed_at < now() - make_interval(secs => p_stale_seconds)
  loop
    v_hb := greatest(p_stale_seconds, coalesce(case when r.rec->>'heartbeat_stall_seconds' ~ '^\d{1,5}$' then (r.rec->>'heartbeat_stall_seconds')::integer end, 180));
    v_prog := coalesce(case when r.rec->>'progress_stall_minutes' ~ '^\d{1,4}$' then (r.rec->>'progress_stall_minutes')::integer end, 20);
    v_reason := case
      when r.runner_hb is null or r.runner_hb < now() - make_interval(secs => p_stale_seconds)
        then 'the execution server stopped responding'
      when (r.caps->>'max_task_seconds') ~ '^[0-9]{1,5}$' and r.claimed_at < now() - make_interval(secs => (r.caps->>'max_task_seconds')::integer + 30)
        then 'the execution server''s time limit ended the run'
      when r.heartbeat_at is not null and r.heartbeat_at < now() - make_interval(secs => v_hb)
        then 'the run stopped reporting (it lost contact with the database, or its process stopped)'
      when r.progress_at is not null and r.progress_at < now() - make_interval(mins => v_prog)
        then format('no step made progress for %s minutes (the browser or the agent hung)', v_prog)
    end;
    if v_reason is not null and public.ai_os_mark_live_stalled(r.id, v_reason) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- ── Live runs: RESUME brief, progress row, owner/automatic/recovery sources ──
create or replace function public.ai_os_start_live_run(p_precheck uuid, p_payment jsonb, p_note text, p_source text, p_approver uuid)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  pc public.ai_os_tasks;
  v_subject text;
  v_watch jsonb;
  v_cfg jsonb;
  v_wa jsonb;
  v_instr text;
  v_done text;
  v_pending boolean;
  v_pay jsonb;
  v_amount numeric;
  v_auth jsonb;
  v_auth_text text := '';
  v_brief text;
  v_id uuid;
begin
  if p_source not in ('owner','auto','recovery') then raise exception 'Bad source'; end if;
  select * into pc from public.ai_os_tasks where id = p_precheck;
  if not found then raise exception 'Pre-check task not found'; end if;
  -- Serialise live-run starts per agent (several agent servers, owner + automatic).
  perform pg_advisory_xact_lock(hashtext('ai_os_live_run:' || pc.agent_id::text));
  if pc.status <> 'completed' then raise exception 'The pre-check has not completed (status %)', pc.status; end if;
  if coalesce(pc.input->>'read_only','') <> 'true' or not (pc.input ? 'watch') then raise exception 'Only a completed read-only watch pre-check can be approved for a live run'; end if;
  v_subject := nullif(btrim(pc.input->>'subject'), '');
  if v_subject is null then raise exception 'The pre-check names no subject'; end if;
  v_watch := pc.input->'watch';

  select w, a.access->'workflow_authorization' into v_cfg, v_wa
    from public.ai_control_agent_registry a, jsonb_array_elements(coalesce(a.access->'watch','[]'::jsonb)) w
   where a.id = pc.agent_id and w->>'scope' = v_watch->>'scope'
   limit 1;
  v_instr := coalesce(nullif(v_cfg->>'live_instruction',''),
    'A person APPROVED a LIVE run for {subject}. Follow your procedures and business rules end to end for this one item only. Re-verify it is still eligible before changing anything; stop and report, changing nothing, if it is not.');
  v_done := nullif(v_cfg->>'done_column','');

  if v_done is not null and v_watch->>'table' is not null and v_watch->>'row_key' is not null then
    execute format('select nullif(btrim(%I::text), '''') is null from public.%I where id::text = $1', v_done, v_watch->>'table')
       into v_pending using v_watch->>'row_key';
    if v_pending is null then raise exception 'Row % is no longer in %', v_watch->>'row_key', v_watch->>'table'; end if;
    if not v_pending then raise exception '% is already filled for row % (someone completed it), so no live run was started', v_done, v_watch->>'row_key'; end if;
  end if;
  if exists (select 1 from public.ai_os_queue_holds h where h.agent_id = pc.agent_id and h.scope = v_watch->>'scope' and h.row_key = v_watch->>'row_key' and h.active) then
    raise exception 'Row % is on hold in %. Lift the hold first.', v_watch->>'row_key', v_watch->>'scope';
  end if;
  -- An uncertain step blocks a fresh automatic booking. An owner-approved or
  -- recovery run may start: it checks the DMS first (RESUME brief) and the
  -- ledger still refuses to repeat the uncertain step.
  if p_source = 'auto' and exists (select 1 from public.ai_os_txn_ledger l where lower(l.subject) = lower(v_subject) and l.status = 'unknown') then
    raise exception 'A step for % is marked "unknown" in the transaction ledger. Check it in the application and clear it first.', v_subject;
  end if;
  if exists (select 1 from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
              where lower(la.subject) = lower(v_subject) and t.status not in ('completed','failed','cancelled')) then
    raise exception 'A live run for % is already open', v_subject;
  end if;
  -- One live booking at a time per agent (one browser, one DMS session).
  if exists (select 1 from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
              where la.agent_id = pc.agent_id and t.status not in ('completed','failed','cancelled')) then
    raise exception 'This agent is already running another live booking. Wait for it to finish.';
  end if;

  -- The booking authorisation: required when the agent has a workflow authorisation.
  if coalesce((v_wa->>'enabled')::boolean, false) then
    v_pay := coalesce(p_payment, '{}'::jsonb);
    begin v_amount := (v_pay->>'amount')::numeric; exception when others then v_amount := null; end;
    if v_amount is null or v_amount <= 0 or v_amount > 10000000 then raise exception 'Give the verified payment amount for this booking'; end if;
    if nullif(btrim(v_pay->>'mode'),'') is null or nullif(btrim(v_pay->>'type'),'') is null then raise exception 'Give the verified payment mode and type for this booking'; end if;
    if jsonb_array_length(coalesce(v_wa->'payment_modes','[]')) > 0
       and not exists (select 1 from jsonb_array_elements_text(v_wa->'payment_modes') m where lower(m) = lower(btrim(v_pay->>'mode'))) then
      raise exception 'Payment mode % is not one this workflow records (%)', v_pay->>'mode', v_wa->'payment_modes';
    end if;
    if jsonb_array_length(coalesce(v_wa->'payment_types','[]')) > 0
       and not exists (select 1 from jsonb_array_elements_text(v_wa->'payment_types') m where lower(m) = lower(btrim(v_pay->>'type'))) then
      raise exception 'Payment type % is not one this workflow records (%)', v_pay->>'type', v_wa->'payment_types';
    end if;
    v_pay := jsonb_build_object('mode', btrim(v_pay->>'mode'), 'type', btrim(v_pay->>'type'), 'amount', v_amount,
                                'form60', coalesce((v_pay->>'form60')::boolean, false));
    v_auth := jsonb_build_object('scope', v_watch->>'scope', 'table', v_watch->>'table', 'row_key', v_watch->>'row_key', 'subject', v_subject,
                                 'workflow', v_wa->>'workflow', 'dealer_account', v_wa->>'dealer_account', 'payment', v_pay,
                                 'crm_payment', public.ai_os_crm_payment(pc.agent_id, v_watch->>'table', v_watch->>'row_key'),
                                 'source', p_source, 'precheck_id', pc.id, 'authorised_at', now());
    v_auth_text := E'\n\nAUTHORISATION (' || case when p_source = 'auto' then 'Automatic booking, turned ON by the owner'
                                                   when p_source = 'recovery' then 'automatic recovery of the booking the owner approved earlier'
                                                   else 'approved by the owner for this booking only' end || E'):\n'
      || '- Booking: ' || v_subject || ', ' || coalesce(v_watch->>'table','') || ' row ' || coalesce(v_watch->>'row_key','') || E'\n'
      || '- Dealer account: ' || coalesce(v_wa->>'dealer_account','(as configured)') || E'\n'
      || '- Workflow: ' || coalesce(v_wa->>'workflow','your BOOKING STEPS') || E'\n'
      || '- Payment to record: ' || (v_pay->>'mode') || ' / ' || (v_pay->>'type') || ' / ' || to_char(v_amount, 'FM999999990.##') || E' (exactly this, exactly one payment row)\n'
      || '- No PAN / Form 60 declared by the customer: ' || case when (v_pay->>'form60')::boolean then 'yes (Form 60 Collected)' else 'NOT confirmed: if the Sales Order needs it, stop and report' end || E'\n'
      || 'Steps of this workflow for this booking run without asking again. Anything else asks, and the system refuses protected fields and any other amount.';
  else
    v_auth := jsonb_build_object('scope', v_watch->>'scope', 'table', v_watch->>'table', 'row_key', v_watch->>'row_key', 'subject', v_subject, 'source', p_source);
  end if;
  v_brief := public.ai_os_booking_resume_brief(pc.agent_id, v_subject);

  insert into public.ai_os_tasks(title, instruction, kind, agent_id, priority, max_attempts, input, created_by)
  values (left(case when p_source = 'auto' then 'AUTO: ' when p_source = 'recovery' then 'RESUME: ' else 'LIVE: ' end || regexp_replace(pc.title, '^(Pre-check|Check)[^:]*:[ ]*', '', 'i'), 200),
          left(replace(replace(v_instr, '{subject}', v_subject), '{row_key}', coalesce(v_watch->>'row_key',''))
            || v_auth_text
            || case when v_brief <> '' then E'\n\n' || v_brief else '' end
            || case when nullif(btrim(p_note),'') is not null then E'\n\nNote from the approver: ' || left(p_note, 1000) else '' end
            || E'\n\nYour read-only pre-check reported:\n' || left(coalesce(pc.output,''), 6000), 20000),
          'task', pc.agent_id, 8, 1,
          jsonb_build_object('supervised', true, 'live', true, 'subject', v_subject, 'watch', v_watch, 'precheck_id', pc.id, 'source', p_source),
          p_approver)
  returning id into v_id;
  insert into public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, approved_by, note, row_key, "authorization", source)
  values (v_id, pc.id, pc.agent_id, v_subject, p_approver, nullif(left(btrim(coalesce(p_note,'')), 1000), ''), v_watch->>'row_key', v_auth, p_source);
  insert into public.ai_os_booking_progress as p (agent_id, subject, scope, row_table, row_key, last_task_id, status, resumes, last_event)
  values (pc.agent_id, v_subject, v_watch->>'scope', v_watch->>'table', v_watch->>'row_key', v_id, 'in_progress',
          case when p_source = 'recovery' then 1 else 0 end, left(p_source || ' run started', 300))
  on conflict (agent_id, lower(subject)) do update
     set scope = excluded.scope, row_table = excluded.row_table, row_key = excluded.row_key, last_task_id = v_id,
         status = case when p.status = 'completed' then 'completed' else 'in_progress' end,
         resumes = p.resumes + case when p_source = 'recovery' then 1 else 0 end,
         last_event = excluded.last_event, updated_at = now();
  insert into public.ai_os_activity(actor_type, actor_user, actor_agent, action, entity_type, entity_id, summary, detail)
  values (case when p_source = 'owner' then 'human' else 'system' end, p_approver, case when p_source <> 'owner' then pc.agent_id end,
          case when p_source = 'auto' then 'task.auto_live_started' when p_source = 'recovery' then 'task.live_resumed' else 'task.live_approved' end, 'task', v_id::text,
          left(case when p_source = 'auto' then 'Automatic booking started for ' when p_source = 'recovery' then 'Booking resumed automatically for ' else 'Live run approved for ' end || v_subject
               || coalesce(' (payment ' || (v_pay->>'mode') || ' / ' || (v_pay->>'type') || ' / ' || (v_pay->>'amount') || ')', ''), 480),
          jsonb_build_object('precheck_id', pc.id, 'authorization', v_auth, 'resume', v_brief <> ''));
  return v_id;
end $function$;

-- ── Resume one interrupted live run (same booking, same authorisation) ──
create or replace function public.ai_os_resume_live_run(p_task uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  t public.ai_os_tasks;
  la public.ai_os_live_approvals;
begin
  select * into t from public.ai_os_tasks where id = p_task;
  if t.id is null then raise exception 'Task not found'; end if;
  if t.status not in ('failed', 'cancelled', 'completed') then raise exception 'The run is still open'; end if;
  select * into la from public.ai_os_live_approvals where task_id = p_task;
  if la.task_id is null then raise exception 'Not a live run'; end if;
  if exists (select 1 from public.ai_os_live_approvals l2 join public.ai_os_tasks t2 on t2.id = l2.task_id
              where lower(l2.subject) = lower(la.subject) and t2.created_at > t.created_at) then
    raise exception 'A newer run exists for this booking';
  end if;
  return public.ai_os_start_live_run(la.precheck_id, la."authorization"->'payment',
    left('Automatic recovery after an interruption (' || coalesce(nullif(btrim(p_reason), ''), 'the run failed') || '). Follow the RESUME steps above.', 1000),
    'recovery', null);
end $$;

-- ── Watcher: resume failed live runs (opt-in), at most max_resumes per booking ──
create or replace function public.ai_os_auto_resume_live_runs(p_agent uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  a public.ai_control_agent_registry;
  v_rec jsonb;
  v_max integer;
  r record;
  v_pr public.ai_os_booking_progress;
  v_id uuid;
  v_why text;
begin
  select * into a from public.ai_control_agent_registry where id = p_agent;
  if a.id is null or a.archived then return null; end if;
  v_rec := coalesce(a.access->'workflow_authorization'->'recovery', '{}'::jsonb);
  if not coalesce((v_rec->>'enabled')::boolean, false) or not coalesce((v_rec->>'auto_resume')::boolean, false) then return null; end if;
  v_max := coalesce(case when v_rec->>'max_resumes' ~ '^\d{1,2}$' then (v_rec->>'max_resumes')::integer end, 2);
  if exists (select 1 from public.ai_os_live_approvals l join public.ai_os_tasks t on t.id = l.task_id
              where l.agent_id = p_agent and t.status not in ('completed', 'failed', 'cancelled')) then return null; end if;
  for r in
    select la.task_id, la.subject, t.error
      from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
     where la.agent_id = p_agent and t.status = 'failed'
       and t.finished_at > greatest(now() - interval '2 days',
                                    coalesce(case when v_rec->>'since' ~ '^\d{4}-\d{2}-\d{2}' then (v_rec->>'since')::timestamptz end, '-infinity'::timestamptz))
       and t.finished_at < now() - interval '2 minutes'
       -- never on budget limits, or on sign-in problems (a wrong password retried can lock the dealer account)
       and coalesce(t.error, '') !~* '(budget|archived or missing|password|credential|sign.?in|log.?in|otp|SBL-UIF-00272)'
       and not exists (select 1 from public.ai_os_live_approvals l2 join public.ai_os_tasks t2 on t2.id = l2.task_id
                        where lower(l2.subject) = lower(la.subject) and t2.created_at > t.created_at)
     order by t.finished_at
  loop
    v_id := null;
    select * into v_pr from public.ai_os_booking_progress where agent_id = p_agent and lower(subject) = lower(r.subject);
    if v_pr.id is not null and (v_pr.status = 'completed' or v_pr.last_event = 'recovery stopped: ' || r.task_id::text) then continue; end if;
    v_why := null;
    if coalesce(v_pr.resumes, 0) >= v_max then
      v_why := format('it was already resumed %s time(s), the limit', coalesce(v_pr.resumes, 0));
    else
      begin
        v_id := public.ai_os_resume_live_run(r.task_id, r.error);
      exception when others then
        v_why := sqlerrm;
      end;
    end if;
    if v_id is not null then
      perform public.ai_os_notify_agent(p_agent, 'ai_os.live.resumed:' || v_id::text,
        format('%s: booking resumed — %s', a.name, r.subject),
        'The interrupted run is being resumed. It first checks the DMS and the CRM, records what is already done, and continues from the first unfinished step. No quote, Sales Order or payment is created twice.',
        jsonb_build_object('kind', 'ai_os_live_resumed', 'subject', r.subject, 'previous_task', r.task_id), v_id);
      return v_id;
    end if;
    insert into public.ai_os_booking_progress as p (agent_id, subject, last_task_id, status, last_event)
    values (p_agent, r.subject, r.task_id, 'interrupted', 'recovery stopped: ' || r.task_id::text)
    on conflict (agent_id, lower(subject)) do update set last_event = excluded.last_event, updated_at = now();
    insert into public.ai_os_activity(actor_type, actor_agent, action, entity_type, entity_id, summary)
    values ('system', p_agent, 'task.resume_stopped', 'task', r.task_id::text, left(format('%s: %s not resumed automatically: %s', a.name, r.subject, v_why), 480));
    perform public.ai_os_notify_agent(p_agent, 'ai_os.live.resume_stopped:' || r.task_id::text,
      format('%s: booking needs you — %s', a.name, r.subject),
      left(format('The booking was not resumed automatically: %s. Check it in the DMS, then re-approve the pre-check to continue (the new run checks what is already done first).', v_why), 1800),
      jsonb_build_object('kind', 'ai_os_resume_stopped', 'subject', r.subject), r.task_id);
  end loop;
  return null;
end $$;

-- ── Stale recovery: live runs first (never re-queued), then a lost heartbeat
--    also recovers ordinary tasks whose runner is still online. ──
create or replace function public.ai_os_runner_recover_stale(p_stale_seconds integer default 120)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare n integer; m integer;
begin
  m := public.ai_os_sweep_stalled_live_runs(p_stale_seconds);
  update public.ai_os_tasks t
     set status = case when t.attempts >= t.max_attempts then 'failed' else 'queued' end,
         error = case when t.attempts >= t.max_attempts then 'Execution server stopped responding' else t.error end,
         finished_at = case when t.attempts >= t.max_attempts then now() else null end,
         runner_id = null
   where t.status = 'running'
     and t.claimed_at < now() - make_interval(secs => p_stale_seconds)
     and coalesce(t.input->>'live', '') <> 'true'
     and (
       -- The runner that claimed it stopped sending heartbeats ...
       not exists (select 1 from public.ai_os_runners r where r.id = t.runner_id
                   and r.last_heartbeat_at > now() - make_interval(secs => p_stale_seconds))
       -- ... or it is a serverless runner (one id, many short invocations) and the
       -- invocation that claimed it has certainly been terminated by its host ...
       or exists (select 1 from public.ai_os_runners r where r.id = t.runner_id
                  and (r.capabilities->>'max_task_seconds') ~ '^[0-9]{1,5}$'
                  and t.claimed_at < now() - make_interval(secs => (r.capabilities->>'max_task_seconds')::integer + 30))
       -- ... or the runner is online but no longer reports this task (it lost it).
       or (t.heartbeat_at is not null and t.heartbeat_at < now() - make_interval(secs => greatest(p_stale_seconds * 2, 180)))
     );
  get diagnostics n = row_count;
  update public.ai_os_approvals set status = 'expired' where status = 'pending' and expires_at < now();
  update public.ai_os_tasks t set status = 'failed', error = 'Approval expired', finished_at = now()
   where t.status = 'awaiting_approval'
     and exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status = 'expired')
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status = 'pending');
  -- A rejected workflow-step gate fails the step.
  update public.ai_os_tasks t set status = 'failed', error = 'Rejected by approver', finished_at = now()
   where t.status = 'awaiting_approval'
     and exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.kind = 'workflow_step' and a.status = 'rejected')
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status = 'pending');
  -- Every approval decided but the task never resumed (e.g. concurrent decisions):
  -- re-queue it. A workflow step needs an approved gate; tool-call tasks resume
  -- with the decisions handed back to the agent.
  update public.ai_os_tasks t set status = 'queued'
   where t.status = 'awaiting_approval'
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status in ('pending','expired'))
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.kind = 'workflow_step' and a.status = 'rejected')
     and case when t.kind = 'workflow_step'
              then exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.kind = 'workflow_step' and a.status = 'approved')
              else exists (select 1 from public.ai_os_approvals a where a.task_id = t.id and a.status in ('approved','rejected')) end;
  -- A gated workflow step whose approval request was never written (the runner
  -- stopped between the two inserts) gets its approval now.
  insert into public.ai_os_approvals(task_id, agent_id, kind, action, summary, payload)
  select t.id, t.agent_id, 'workflow_step', 'workflow_step',
         left(format('Start workflow step "%s": %s', t.title, left(t.instruction, 500)), 4000),
         jsonb_build_object('run_id', t.workflow_run_id, 'step', t.workflow_step_key)
    from public.ai_os_tasks t
   where t.status = 'awaiting_approval' and t.kind = 'workflow_step'
     and t.created_at < now() - make_interval(secs => greatest(p_stale_seconds, 60))
     and not exists (select 1 from public.ai_os_approvals a where a.task_id = t.id);
  -- Parents waiting on children that have all finished (whatever ended them).
  perform public.ai_os_wake_waiting_parents(array(select p.id from public.ai_os_tasks p where p.status = 'waiting'));
  update public.ai_os_runners set status = 'offline'
   where status <> 'offline' and last_heartbeat_at < now() - make_interval(secs => p_stale_seconds);
  delete from public.ai_os_runners where status = 'offline' and last_heartbeat_at < now() - interval '7 days';
  return n + m;
end; $function$;

-- Server-side only (the execution server and the database itself).
revoke all on function public.ai_os_task_heartbeat(text, jsonb) from public, anon, authenticated;
revoke all on function public.ai_os_notify_agent(uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.ai_os_booking_step(uuid, text, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.ai_os_booking_resume_brief(uuid, text) from public, anon, authenticated;
revoke all on function public.ai_os_mark_live_stalled(uuid, text) from public, anon, authenticated;
revoke all on function public.ai_os_sweep_stalled_live_runs(integer) from public, anon, authenticated;
revoke all on function public.ai_os_resume_live_run(uuid, text) from public, anon, authenticated;
revoke all on function public.ai_os_auto_resume_live_runs(uuid) from public, anon, authenticated;
grant execute on function public.ai_os_task_heartbeat(text, jsonb) to service_role;
grant execute on function public.ai_os_notify_agent(uuid, text, text, text, jsonb, uuid) to service_role;
grant execute on function public.ai_os_booking_step(uuid, text, uuid, text, jsonb) to service_role;
grant execute on function public.ai_os_booking_resume_brief(uuid, text) to service_role;
grant execute on function public.ai_os_mark_live_stalled(uuid, text) to service_role;
grant execute on function public.ai_os_sweep_stalled_live_runs(integer) to service_role;
grant execute on function public.ai_os_resume_live_run(uuid, text) to service_role;
grant execute on function public.ai_os_auto_resume_live_runs(uuid) to service_role;
grant select on public.ai_os_booking_progress to authenticated;
