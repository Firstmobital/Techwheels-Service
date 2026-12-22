-- AI OS: one consolidated, booking-scoped authorisation per live run, and an
-- Automatic booking ON/OFF switch with operating hours.
--
-- 1. ai_os_approve_live_run(p_precheck, p_note, p_payment): an approver turns a
--    finished read-only pre-check into ONE live run for that booking, with the
--    payment they confirm. The authorisation (subject, row, dealer account,
--    payment, workflow) is stored in ai_os_live_approvals. Inside that run the
--    agent server lets the predefined workflow's steps through without asking
--    again; everything outside it still asks, and the transaction ledger still
--    allows each quote / SO / payment only once.
-- 2. ai_os_live_run_preview(p_precheck): what the approver sees first (masked
--    mobile, CRM payment, verdict, ledger state).
-- 3. ai_os_set_auto_booking(p_agent, p_on): the owner's ON/OFF switch.
-- 4. ai_os_auto_live_run(p_agent): service role only. While Automatic booking
--    is ON and inside the operating hours, starts the next READY pre-check as a
--    live run (one at a time per agent), with the configured payment. A payment
--    that differs from the CRM booking is held for the owner instead.
-- 5. Fix: ai_os_queue_hold logged with an actor type the activity log refuses.

alter table public.ai_os_live_approvals add column if not exists row_key text;
alter table public.ai_os_live_approvals add column if not exists "authorization" jsonb not null default '{}'::jsonb;
alter table public.ai_os_live_approvals add column if not exists source text not null default 'owner';
alter table public.ai_os_live_approvals add column if not exists notified_at timestamptz;
do $$ begin
  alter table public.ai_os_live_approvals add constraint ai_os_live_approvals_source_check check (source in ('owner','auto'));
exception when duplicate_object then null; end $$;

-- ── 5. queue hold fix ────────────────────────────────────────────────────────
create or replace function public.ai_os_queue_hold(p_agent_id uuid, p_scope text, p_row_key text, p_kind text default 'hold', p_reason text default '', p_snapshot jsonb default null)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare v_id uuid;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can hold queue rows'; end if;
  if p_kind not in ('hold', 'ignore') then raise exception 'kind must be hold or ignore'; end if;
  update public.ai_os_queue_holds set active = false, lifted_at = now(), lifted_reason = 'replaced'
   where agent_id = p_agent_id and scope = p_scope and row_key = p_row_key and active;
  insert into public.ai_os_queue_holds(agent_id, scope, row_key, kind, reason, snapshot, created_by)
  values (p_agent_id, p_scope, p_row_key, p_kind, left(coalesce(p_reason, ''), 500), p_snapshot, auth.uid()) returning id into v_id;
  insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary)
  values ('human', auth.uid(), 'queue.' || p_kind, 'agent', p_agent_id::text, p_scope || ' row ' || p_row_key || ': ' || left(coalesce(p_reason, ''), 300));
  return v_id;
end $$;

-- ── helpers ──────────────────────────────────────────────────────────────────
-- Is now inside the hours {days:[ISO 1-7], start:"HH:MM", end:"HH:MM", tz}?
create or replace function public.ai_os_within_hours(p_hours jsonb, p_at timestamptz default now())
returns boolean
language plpgsql
stable
set search_path to ''
as $$
declare
  v_tz text := coalesce(nullif(p_hours->>'tz',''), 'Asia/Kolkata');
  v_local timestamp;
  v_days int[];
begin
  if p_hours is null or jsonb_typeof(p_hours) <> 'object' then return false; end if;
  v_local := p_at at time zone v_tz;
  v_days := coalesce(array(select (x)::int from jsonb_array_elements_text(coalesce(p_hours->'days','[1,2,3,4,5,6]'::jsonb)) x), '{}');
  return extract(isodow from v_local)::int = any(v_days)
     and v_local::time >= coalesce(nullif(p_hours->>'start',''), '10:00')::time
     and v_local::time <= coalesce(nullif(p_hours->>'end',''), '19:45')::time;
end $$;

-- The CRM payment for a watch row, when the agent names a payment source:
-- workflow_authorization.payment_source = {table, key_column, row_column, amount_column, mode_column}
-- (e.g. booking.id = booking_temp.booking_id → booking_amount, booking_payment_mode).
create or replace function public.ai_os_crm_payment(p_agent uuid, p_table text, p_row_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  ps jsonb;
  v_link text;
  v_out jsonb;
begin
  select a.access->'workflow_authorization'->'payment_source' into ps from public.ai_control_agent_registry a where a.id = p_agent;
  if ps is null or p_table is null or p_row_key is null then return null; end if;
  if (ps->>'table') !~ '^[a-z_][a-z0-9_]{0,62}$' or (ps->>'key_column') !~ '^[a-z_][a-z0-9_]{0,62}$' or (ps->>'row_column') !~ '^[a-z_][a-z0-9_]{0,62}$'
     or (ps->>'amount_column') !~ '^[a-z_][a-z0-9_]{0,62}$' or coalesce(ps->>'mode_column','x') !~ '^[a-z_][a-z0-9_]{0,62}$' or p_table !~ '^[a-z_][a-z0-9_]{0,62}$' then
    return null;
  end if;
  execute format('select %I::text from public.%I where id::text = $1', ps->>'row_column', p_table) into v_link using p_row_key;
  if v_link is null then return null; end if;
  execute format('select jsonb_build_object(''amount'', %I, ''mode'', %s) from public.%I where %I::text = $1 limit 1',
                 ps->>'amount_column', case when ps ? 'mode_column' then format('%I', ps->>'mode_column') else 'null' end, ps->>'table', ps->>'key_column')
    into v_out using v_link;
  return v_out;
exception when others then
  return null; -- a misconfigured payment source never blocks the approver's own check
end $$;
revoke all on function public.ai_os_crm_payment(uuid, text, text) from public, anon, authenticated;

-- The fingerprint values of a pre-check's row (e.g. crm_opty_id, child_vc): a hold
-- placed with them lifts itself when the row changes (new opportunity or VC).
create or replace function public.ai_os_precheck_snapshot(p_precheck uuid)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select nullif(coalesce(jsonb_object_agg(f, s.row_data->f) filter (where f is not null), '{}'::jsonb), '{}'::jsonb)
    from public.ai_os_tasks t
    join public.ai_os_watch_seen s on s.id::text = t.input->'watch'->>'seen_id'
    join public.ai_control_agent_registry a on a.id = t.agent_id
    left join lateral jsonb_array_elements(coalesce(a.access->'watch','[]'::jsonb)) w on w->>'scope' = t.input->'watch'->>'scope'
    left join lateral jsonb_array_elements_text(coalesce(w->'fingerprint_columns','[]'::jsonb)) f on true
   where t.id = p_precheck;
$$;
revoke all on function public.ai_os_precheck_snapshot(uuid) from public, anon, authenticated;

-- ── 1. starting a live run (internal) ────────────────────────────────────────
create or replace function public.ai_os_start_live_run(p_precheck uuid, p_payment jsonb, p_note text, p_source text, p_approver uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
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
  v_id uuid;
begin
  if p_source not in ('owner','auto') then raise exception 'Bad source'; end if;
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
  if exists (select 1 from public.ai_os_txn_ledger l where lower(l.subject) = lower(v_subject) and l.status = 'unknown') then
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
    v_auth_text := E'\n\nAUTHORISATION (' || case when p_source = 'auto' then 'Automatic booking, turned ON by the owner' else 'approved by the owner for this booking only' end || E'):\n'
      || '- Booking: ' || v_subject || ', ' || coalesce(v_watch->>'table','') || ' row ' || coalesce(v_watch->>'row_key','') || E'\n'
      || '- Dealer account: ' || coalesce(v_wa->>'dealer_account','(as configured)') || E'\n'
      || '- Workflow: ' || coalesce(v_wa->>'workflow','your BOOKING STEPS') || E'\n'
      || '- Payment to record: ' || (v_pay->>'mode') || ' / ' || (v_pay->>'type') || ' / ' || to_char(v_amount, 'FM999999990.##') || E' (exactly this, exactly one payment row)\n'
      || '- No PAN / Form 60 declared by the customer: ' || case when (v_pay->>'form60')::boolean then 'yes (Form 60 Collected)' else 'NOT confirmed: if the Sales Order needs it, stop and report' end || E'\n'
      || 'Steps of this workflow for this booking run without asking again. Anything else asks, and the system refuses protected fields and any other amount.';
  else
    v_auth := jsonb_build_object('scope', v_watch->>'scope', 'table', v_watch->>'table', 'row_key', v_watch->>'row_key', 'subject', v_subject, 'source', p_source);
  end if;

  insert into public.ai_os_tasks(title, instruction, kind, agent_id, priority, max_attempts, input, created_by)
  values (left(case when p_source = 'auto' then 'AUTO: ' else 'LIVE: ' end || regexp_replace(pc.title, '^(Pre-check|Check)[^:]*:[ ]*', '', 'i'), 200),
          replace(replace(v_instr, '{subject}', v_subject), '{row_key}', coalesce(v_watch->>'row_key',''))
            || v_auth_text
            || E'\n\nYour read-only pre-check reported:\n' || left(coalesce(pc.output,''), 6000)
            || case when nullif(btrim(p_note),'') is not null then E'\n\nNote from the approver: ' || left(p_note, 1000) else '' end,
          'task', pc.agent_id, 8, 1,
          jsonb_build_object('supervised', true, 'live', true, 'subject', v_subject, 'watch', v_watch, 'precheck_id', pc.id, 'source', p_source),
          p_approver)
  returning id into v_id;
  insert into public.ai_os_live_approvals(task_id, precheck_id, agent_id, subject, approved_by, note, row_key, "authorization", source)
  values (v_id, pc.id, pc.agent_id, v_subject, p_approver, nullif(left(btrim(coalesce(p_note,'')), 1000), ''), v_watch->>'row_key', v_auth, p_source);
  insert into public.ai_os_activity(actor_type, actor_user, actor_agent, action, entity_type, entity_id, summary, detail)
  values (case when p_source = 'auto' then 'system' else 'human' end, p_approver, case when p_source = 'auto' then pc.agent_id end,
          case when p_source = 'auto' then 'task.auto_live_started' else 'task.live_approved' end, 'task', v_id::text,
          left(case when p_source = 'auto' then 'Automatic booking started for ' else 'Live run approved for ' end || v_subject
               || coalesce(' (payment ' || (v_pay->>'mode') || ' / ' || (v_pay->>'type') || ' / ' || (v_pay->>'amount') || ')', ''), 480),
          jsonb_build_object('precheck_id', pc.id, 'authorization', v_auth));
  return v_id;
end $$;
revoke all on function public.ai_os_start_live_run(uuid, jsonb, text, text, uuid) from public, anon, authenticated;

drop function if exists public.ai_os_approve_live_run(uuid, text);
create or replace function public.ai_os_approve_live_run(p_precheck uuid, p_note text default '', p_payment jsonb default null)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can approve a live run' using errcode = '42501'; end if;
  return public.ai_os_start_live_run(p_precheck, p_payment, p_note, 'owner', auth.uid());
end $$;
revoke all on function public.ai_os_approve_live_run(uuid, text, jsonb) from public, anon;
grant execute on function public.ai_os_approve_live_run(uuid, text, jsonb) to authenticated;

-- ── 2. what the approver sees ───────────────────────────────────────────────
create or replace function public.ai_os_live_run_preview(p_precheck uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  pc public.ai_os_tasks;
  v_wa jsonb;
  v_row jsonb;
  v_masked jsonb := '{}'::jsonb;
  k text;
  v text;
  v_verdict text;
begin
  if not public.ai_os_allowed('view') then raise exception 'Access denied' using errcode = '42501'; end if;
  select * into pc from public.ai_os_tasks where id = p_precheck;
  if not found or not (pc.input ? 'watch') then raise exception 'Pre-check task not found'; end if;
  select a.access->'workflow_authorization' into v_wa from public.ai_control_agent_registry a where a.id = pc.agent_id;
  select s.row_data into v_row from public.ai_os_watch_seen s where s.id::text = pc.input->'watch'->>'seen_id';
  for k, v in select * from jsonb_each_text(coalesce(v_row, '{}'::jsonb)) loop
    v_masked := v_masked || jsonb_build_object(k, case when k ~* '(phone|mobile)' and v is not null then '••••' || right(regexp_replace(v, '\D', '', 'g'), 4) else v end);
  end loop;
  v_verdict := substring(coalesce(pc.output,'') from '(?i)VERDICT:\s*([^\n]*)');
  return jsonb_build_object(
    'subject', pc.input->>'subject', 'row_key', pc.input->'watch'->>'row_key', 'table', pc.input->'watch'->>'table',
    'row', v_masked, 'verdict', btrim(v_verdict), 'status', pc.status,
    'crm_payment', public.ai_os_crm_payment(pc.agent_id, pc.input->'watch'->>'table', pc.input->'watch'->>'row_key'),
    'workflow', v_wa->>'workflow', 'dealer_account', v_wa->>'dealer_account',
    'requires_payment', coalesce((v_wa->>'enabled')::boolean, false),
    'default_payment', coalesce(v_wa->'default_payment', '{}'::jsonb),
    'payment_modes', coalesce(v_wa->'payment_modes','[]'::jsonb), 'payment_types', coalesce(v_wa->'payment_types','[]'::jsonb),
    'ledger', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'status', l.status, 'at', l.created_at) order by l.created_at)
                          from public.ai_os_txn_ledger l where lower(l.subject) = lower(pc.input->>'subject')), '[]'::jsonb),
    'open_live_run', exists (select 1 from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
                              where la.agent_id = pc.agent_id and t.status not in ('completed','failed','cancelled')));
end $$;
revoke all on function public.ai_os_live_run_preview(uuid) from public, anon;
grant execute on function public.ai_os_live_run_preview(uuid) to authenticated;

-- ── 3. the owner's Automatic booking switch ─────────────────────────────────
create or replace function public.ai_os_set_auto_booking(p_agent uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  a public.ai_control_agent_registry;
  v_auto jsonb;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Only AI OS approvers can switch automatic booking' using errcode = '42501'; end if;
  select * into a from public.ai_control_agent_registry where id = p_agent for update;
  if a.id is null then raise exception 'Agent not found'; end if;
  if not coalesce((a.access->'workflow_authorization'->>'enabled')::boolean, false) then raise exception 'This agent has no booking workflow authorisation configured'; end if;
  v_auto := coalesce(a.access->'workflow_authorization'->'automation', '{}'::jsonb);
  if p_on then
    if jsonb_typeof(v_auto->'hours') is distinct from 'object' then raise exception 'Set the operating hours first'; end if;
    if (v_auto->'payment'->>'amount') is null or nullif(v_auto->'payment'->>'mode','') is null or nullif(v_auto->'payment'->>'type','') is null then
      raise exception 'Set the payment rule for automatic bookings first';
    end if;
  end if;
  v_auto := v_auto || jsonb_build_object('enabled', p_on, 'changed_by', auth.uid(), 'changed_at', now());
  update public.ai_control_agent_registry
     set access = jsonb_set(access, '{workflow_authorization,automation}', v_auto, true), updated_at = now()
   where id = p_agent;
  insert into public.ai_os_activity(actor_type, actor_user, action, entity_type, entity_id, summary)
  values ('human', auth.uid(), case when p_on then 'agent.auto_booking_on' else 'agent.auto_booking_off' end, 'agent', p_agent::text,
          left(a.name || ': Automatic booking turned ' || case when p_on then 'ON' else 'OFF' end, 480));
  return v_auto;
end $$;
revoke all on function public.ai_os_set_auto_booking(uuid, boolean) from public, anon;
grant execute on function public.ai_os_set_auto_booking(uuid, boolean) to authenticated;

-- ── 4. automatic runs (agent server, service role only) ─────────────────────
create or replace function public.ai_os_auto_live_run(p_agent uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  a public.ai_control_agent_registry;
  v_auto jsonb;
  pc public.ai_os_tasks;
  v_crm jsonb;
  v_pay jsonb;
begin
  select * into a from public.ai_control_agent_registry where id = p_agent;
  if a.id is null or a.archived then return null; end if;
  v_auto := a.access->'workflow_authorization'->'automation';
  if not coalesce((a.access->'workflow_authorization'->>'enabled')::boolean, false) or not coalesce((v_auto->>'enabled')::boolean, false) then return null; end if;
  if not public.ai_os_within_hours(v_auto->'hours') then return null; end if;
  if exists (select 1 from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
              where la.agent_id = p_agent and t.status not in ('completed','failed','cancelled')) then return null; end if;
  v_pay := v_auto->'payment';

  for pc in
    select t.* from public.ai_os_tasks t
     where t.agent_id = p_agent and t.status = 'completed'
       and coalesce(t.input->>'read_only','') = 'true' and t.input ? 'watch'
       and t.created_at > now() - interval '3 days'
       and coalesce(t.output,'') ~* 'VERDICT:\s*READY' and coalesce(t.output,'') !~* 'VERDICT:\s*HOLD'
       and not exists (select 1 from public.ai_os_live_approvals la where la.precheck_id = t.id)
       and not exists (select 1 from public.ai_os_txn_ledger l where lower(l.subject) = lower(t.input->>'subject'))
       and not exists (select 1 from public.ai_os_queue_holds h where h.agent_id = p_agent and h.scope = t.input->'watch'->>'scope'
                         and h.row_key = t.input->'watch'->>'row_key' and h.active)
     order by nullif(regexp_replace(coalesce(t.input->'watch'->>'row_key',''), '\D', '', 'g'), '')::numeric nulls last, t.created_at
  loop
    -- A payment that differs from the CRM booking is a business exception: hold it for the owner.
    if coalesce((v_auto->>'require_crm_match')::boolean, true) then
      v_crm := public.ai_os_crm_payment(p_agent, pc.input->'watch'->>'table', pc.input->'watch'->>'row_key');
      if v_crm is null or (v_crm->>'amount') is null or (v_crm->>'amount')::numeric <> (v_pay->>'amount')::numeric
         or (jsonb_typeof(v_auto->'crm_modes') = 'array' and not exists (select 1 from jsonb_array_elements_text(v_auto->'crm_modes') m where lower(m) = lower(coalesce(v_crm->>'mode','')))) then
        insert into public.ai_os_queue_holds(agent_id, scope, row_key, kind, reason, snapshot)
        values (p_agent, pc.input->'watch'->>'scope', pc.input->'watch'->>'row_key', 'hold',
                left(format('Automatic booking held: the CRM payment (%s %s) differs from the automatic payment rule (%s %s). The owner decides.',
                            coalesce(v_crm->>'mode','?'), coalesce(v_crm->>'amount','?'), v_pay->>'mode', v_pay->>'amount'), 500), public.ai_os_precheck_snapshot(pc.id));
        insert into public.ai_os_activity(actor_type, actor_agent, action, entity_type, entity_id, summary)
        values ('system', p_agent, 'queue.auto_hold', 'task', pc.id::text,
                left(format('%s: %s held for the owner, CRM payment %s %s differs from the automatic rule', a.name, pc.input->>'subject', coalesce(v_crm->>'mode','?'), coalesce(v_crm->>'amount','?')), 480));
        continue;
      end if;
    end if;
    begin
      return public.ai_os_start_live_run(pc.id, v_pay, '', 'auto', null);
    exception when others then
      insert into public.ai_os_activity(actor_type, actor_agent, action, entity_type, entity_id, summary)
      values ('system', p_agent, 'task.auto_live_skipped', 'task', pc.id::text, left(a.name || ': not started automatically: ' || sqlerrm, 480));
      -- Mark the pre-check as used so it is not tried again every minute.
      insert into public.ai_os_queue_holds(agent_id, scope, row_key, kind, reason, snapshot)
      values (p_agent, pc.input->'watch'->>'scope', pc.input->'watch'->>'row_key', 'hold', left('Automatic booking could not start: ' || sqlerrm, 500), public.ai_os_precheck_snapshot(pc.id));
    end;
  end loop;
  return null;
end $$;
revoke all on function public.ai_os_auto_live_run(uuid) from public, anon, authenticated;
grant execute on function public.ai_os_auto_live_run(uuid) to service_role;
revoke all on function public.ai_os_within_hours(jsonb, timestamptz) from public, anon;
grant execute on function public.ai_os_within_hours(jsonb, timestamptz) to authenticated, service_role;
