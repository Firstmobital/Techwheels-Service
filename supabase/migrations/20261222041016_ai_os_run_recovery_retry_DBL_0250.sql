-- Restore the original GrokBot booking workflow (PV Jagatpura) on top of the
-- recovery layer (20261230100000). Additive: replaces three functions, adds one.
--
-- 1. ai_os_booking_clear_unconfirmed: GrokBot retried a step when the DMS showed
--    it had not been created ("+ once more" when the payment auto-cancels;
--    Financier alert -> SELF, Sales Order once more; PAN / Accessory alert ->
--    OK, fix, + again; no row after + -> reopen the SO, once more). The ledger
--    blocked those retries. The agent may now clear an entry it can show was not
--    created: never one with a recorded number, and once per step per run.
-- 2. ai_os_auto_live_run: GrokBot booked every pending row at the standard
--    payment whatever the CRM booking amount was. The CRM amount / mode check is
--    removed. A booking it worked on before (quote or SO recorded) continues; only
--    a step still "started" or "unknown" blocks it until the resume clears it.
-- 3. ai_os_booking_resume_brief: rule 4 follows (2).

create or replace function public.ai_os_booking_clear_unconfirmed(p_agent uuid, p_subject text, p_task uuid, p_kind text, p_evidence text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  l public.ai_os_txn_ledger;
  v_ev text := left(nullif(btrim(coalesce(p_evidence, '')), ''), 500);
begin
  if p_kind not in ('quote', 'sales_order', 'payment') then return jsonb_build_object('ok', false, 'reason', 'unknown step'); end if;
  if v_ev is null then return jsonb_build_object('ok', false, 'reason', 'say what the screen shows'); end if;
  select * into l from public.ai_os_txn_ledger
   where lower(subject) = lower(p_subject) and kind = p_kind and status in ('done', 'unknown', 'started')
   order by created_at desc limit 1;
  if l.id is null then return jsonb_build_object('ok', false, 'reason', 'nothing is recorded for that step'); end if;
  if l.status = 'started' and l.task_id is distinct from p_task then
    return jsonb_build_object('ok', false, 'reason', 'another run is still doing that step');
  end if;
  if nullif(btrim(coalesce(l.detail->>'value', '')), '') is not null then
    return jsonb_build_object('ok', false, 'reason', format('%s %s was recorded: it exists', p_kind, l.detail->>'value'));
  end if;
  -- GrokBot's retries are each once, but one booking can meet two of them on the
  -- same step (the payment row auto-cancels, then a PAN / Accessory alert).
  if (select count(*) from public.ai_os_txn_ledger c where lower(c.subject) = lower(p_subject) and c.kind = p_kind
        and c.status = 'cleared' and c.detail->>'cleared_by_task' = p_task::text) >= 2 then
    return jsonb_build_object('ok', false, 'reason', 'this run already retried that step twice');
  end if;
  update public.ai_os_txn_ledger
     set status = 'cleared', updated_at = now(),
         cleared_reason = left('DMS shows it was not created: ' || v_ev, 500),
         detail = coalesce(detail, '{}'::jsonb) || jsonb_build_object('not_created', v_ev, 'cleared_by_task', p_task, 'cleared_by_agent', p_agent)
   where id = l.id;
  perform public.ai_os_booking_step(p_agent, p_subject, p_task, p_kind, jsonb_build_object('status', 'not_created', 'evidence', v_ev));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.ai_os_auto_live_run(p_agent uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  a public.ai_control_agent_registry;
  v_auto jsonb;
  pc public.ai_os_tasks;
begin
  select * into a from public.ai_control_agent_registry where id = p_agent;
  if a.id is null or a.archived then return null; end if;
  v_auto := a.access->'workflow_authorization'->'automation';
  if not coalesce((a.access->'workflow_authorization'->>'enabled')::boolean, false) or not coalesce((v_auto->>'enabled')::boolean, false) then return null; end if;
  if not public.ai_os_within_hours(v_auto->'hours') then return null; end if;
  if exists (select 1 from public.ai_os_live_approvals la join public.ai_os_tasks t on t.id = la.task_id
              where la.agent_id = p_agent and t.status not in ('completed','failed','cancelled')) then return null; end if;

  for pc in
    select t.* from public.ai_os_tasks t
     where t.agent_id = p_agent and t.status = 'completed'
       and coalesce(t.input->>'read_only','') = 'true' and t.input ? 'watch'
       and t.created_at > now() - interval '3 days'
       and coalesce(t.output,'') ~* 'VERDICT:\s*READY' and coalesce(t.output,'') !~* 'VERDICT:\s*HOLD'
       and not exists (select 1 from public.ai_os_live_approvals la where la.precheck_id = t.id)
       -- A step whose result is not known yet is settled by the recovery resume, never by a new run.
       and not exists (select 1 from public.ai_os_txn_ledger l where lower(l.subject) = lower(t.input->>'subject') and l.status in ('started','unknown'))
       and not exists (select 1 from public.ai_os_queue_holds h where h.agent_id = p_agent and h.scope = t.input->'watch'->>'scope'
                         and h.row_key = t.input->'watch'->>'row_key' and h.active)
     order by nullif(regexp_replace(coalesce(t.input->'watch'->>'row_key',''), '\D', '', 'g'), '')::numeric nulls last, t.created_at
  loop
    begin
      return public.ai_os_start_live_run(pc.id, v_auto->'payment', '', 'auto', null);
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
    || E'4. A quote / Sales Order / payment that is "unknown", or "done" with no number, in the ledger: look for it in the DMS. Found: record it with its number. Clearly not there (the Quotes / Orders list or Payment Details shows no such row): call booking_progress {"action":"not_created","step":"quote|sales_order|payment","evidence":"what the screen shows"} and do that step once more, as GrokBot did. One still "started" by another run, or you are not sure: stop and report.\n'
    || E'5. If the Sales Order and the payment already exist and only the CRM write-back is missing: run booking_progress {"action":"verify_final"} with what the Sales Order shows, then write crm_so_no.';
end $$;

revoke all on function public.ai_os_booking_clear_unconfirmed(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.ai_os_booking_clear_unconfirmed(uuid, text, uuid, text, text) to service_role;
