-- DBL-0368: PV job card — AI clears stale open SR blockers (change type to Accident), un-pause RJ25, admin force-retry past 3-try cap.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_task_counts_as_job_card_try(p_agent uuid, p_subject text, p_status text, p_error text, p_output text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT p_status IN ('completed', 'failed')
    AND coalesce(p_output, '') !~ '(?n)^RESULT:[ \t]*WAITING'
    AND coalesce(p_output, '') !~* 'DMS allows no new SR|older open SR'
    AND NOT public.ai_os_error_is_provider_limit(p_error)
    AND NOT (
      coalesce(p_output, '') ~ '(?n)^RESULT:[ \t]*HOLD'
      AND coalesce(p_output, '') ~* 'browser|tool|ask mode|provider limit|knowledge tools|execution server stopped|stalled')
    AND NOT (
      p_status = 'failed'
      AND coalesce(p_error, '') ~* 'returned no result|timed out|provider limit');
$$;

CREATE OR REPLACE FUNCTION public.ai_job_card_force_retry(p_entry bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE b public.ai_job_card_blocks; e public.service_reception_entries; v text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only an admin can force a retry.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO b FROM public.ai_job_card_blocks WHERE reception_entry_id = p_entry;
  IF NOT FOUND THEN RAISE EXCEPTION 'This car is not on the pending list any more.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO e FROM public.service_reception_entries WHERE id = p_entry;
  UPDATE public.ai_job_card_blocks SET retry_paused_at = NULL, retry_paused_by = NULL, updated_at = now() WHERE reception_entry_id = p_entry;
  PERFORM public.ai_job_card_cancel_queued(p_entry);
  v := CASE b.employee WHEN 'EV' THEN public.ai_os_ev_job_card_queue(p_entry, now(), jsonb_build_object('force', true))
         ELSE public.ai_os_pv_job_card_queue(p_entry, now(), jsonb_build_object('force', true, 'reason', 'Admin forced retry (DBL-0368)')) END;
  RETURN CASE v WHEN 'queued' THEN 'queued' WHEN 'already_queued' THEN 'queued' ELSE v END;
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_force_retry(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_job_card_force_retry(bigint) TO authenticated, service_role;

DO $patch$
DECLARE d text; v_old text; v_new text;
BEGIN
  v_old := $o$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND public.ai_os_task_counts_as_job_card_try(t.agent_id, t.input->>'subject', t.status, t.error, t.output)) >= 3
       THEN 'tried 3 times: open it by hand'$o$;
  v_new := $n$WHEN coalesce(p_wait->>'force', 'false') <> 'true'
       AND (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND public.ai_os_task_counts_as_job_card_try(t.agent_id, t.input->>'subject', t.status, t.error, t.output)) >= 3
       THEN 'tried 3 times: open it by hand'$n$;
  d := pg_get_functiondef('public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)'::regprocedure);
  IF strpos(d, 'coalesce(p_wait->>''force''') = 0 THEN
    IF strpos(d, v_old) = 0 THEN RAISE EXCEPTION 'pv_job_card_queue try counter anchor missing'; END IF;
    EXECUTE replace(d, v_old, v_new);
  END IF;
  d := pg_get_functiondef('public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb)'::regprocedure);
  IF strpos(d, 'coalesce(p_wait->>''force''') = 0 THEN
    IF strpos(d, v_old) = 0 THEN RAISE EXCEPTION 'ev_job_card_queue try counter anchor missing'; END IF;
    EXECUTE replace(d, v_old, v_new);
  END IF;
END $patch$;

DO $instr$
DECLARE t text; old text; new text;
BEGIN
  SELECT instructions INTO t FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
  old := $o$   a. An older row (dated before SEARCH_FROM) that is not Closed or Cancelled: DMS allows no new SR while it is open. Create nothing, sign out. If it is SR type Accident with a Job Card #, report HOLD (it may be this same visit); otherwise report WAITING. Give its SR number, date, type and Job Card # in REASON.$o$;
  new := $n$   a. An older row (dated before SEARCH_FROM) that is not Closed or Cancelled: DMS allows no new SR while that row stays open. If it is Accident with a Job Card #, report HOLD with SR number, date, type and JC #. If it is Accident without a Job Card #, open that SR and continue at step 4. If it is any other service type and Job Card # is empty: open that SR, change Service Type to Accident using the pick list (not free text), press Control+s; if save succeeds continue at step 4; if DMS refuses, report HOLD with the exact message. Give SR number, date, type and Job Card # in REASON whenever you stop.$n$;
  IF t IS NOT NULL AND strpos(t, new) = 0 AND strpos(t, old) > 0 THEN
    UPDATE public.ai_control_agent_registry SET instructions = replace(t, old, new)
     WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
  END IF;
END $instr$;

CREATE OR REPLACE FUNCTION public.ai_job_card_todo(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $function$
  SELECT CASE p_code
    WHEN 'km' THEN 'Fill the KM reading on the Reception entry. The AI then starts by itself.'
    WHEN 'model' THEN 'Fill the model on the Reception entry. The AI then starts by itself.'
    WHEN 'chassis' THEN 'Check the registration number. If it is right, open the job card in DMS and type its number on Reception.'
    WHEN 'hand' THEN 'Open the job card in DMS by hand and type its number on Reception.'
    WHEN 'clicked' THEN 'An SR or job card may already exist. Check DMS first, then type the job card number on Reception. Do not make a second one.'
    WHEN 'gate_wait' THEN 'Nothing to do yet. The AI checks again by itself.'
    WHEN 'session' THEN 'Someone is signed in to DMS with the login of the AI. Sign out there. The AI checks again by itself.'
    WHEN 'paused' THEN 'The AI employee is paused. Open the job card by hand, or ask an admin to start it.'
    WHEN 'dms' THEN 'The AI employee is fixing this in DMS on the next run. If it stays stuck, press Fixed, check now.'
    ELSE 'The AI employee is working on this in DMS. Use Fixed, check now or Resume automatic retry if it stops.'
  END
$function$;

DROP FUNCTION IF EXISTS public.ai_job_card_pending();

CREATE OR REPLACE FUNCTION public.ai_job_card_pending()
RETURNS TABLE (reception_entry_id bigint, reg_number text, model text, sa_name text, employee text, reason text, todo text,
               can_check boolean, can_pause boolean, retry_paused boolean, can_resume boolean, can_force boolean,
               checking boolean, next_check_at timestamptz, blocked_since timestamptz, entry_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT (o.entry).id, (o.entry).reg_number, (o.entry).model, coalesce((o.entry).sa_display_name, (o.entry).sa_name), (o.block).employee,
         (o.block).reason, public.ai_job_card_todo((o.block).code),
         (o.block).code IN ('dms', 'check', 'session', 'gate_wait') AND public.ai_job_card_may_act(o.entry),
         public.ai_job_card_may_act(o.entry),
         (o.block).retry_paused_at IS NOT NULL,
         public.ai_job_card_may_act(o.entry) AND NOT coalesce(t.running, false)
           AND ((o.block).retry_paused_at IS NOT NULL OR t.not_before IS NULL),
         public.is_admin() AND public.ai_job_card_may_act(o.entry) AND NOT coalesce(t.running, false),
         coalesce(t.running, false),
         CASE WHEN (o.block).retry_paused_at IS NOT NULL THEN NULL WHEN NOT coalesce(t.running, false) THEN t.not_before END,
         (o.block).blocked_since, (o.entry).created_at
    FROM public.ai_job_card_open() o
    LEFT JOIN LATERAL (SELECT k.not_before, (k.status <> 'queued' OR coalesce(k.not_before, now()) <= now()) AS running
                         FROM public.ai_os_tasks k
                        WHERE k.agent_id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001')
                          AND k.input->>'subject' = lower((o.block).employee) || '-jc:' || (o.entry).id
                          AND k.status NOT IN ('completed', 'failed', 'cancelled')
                        ORDER BY k.created_at DESC LIMIT 1) t ON true
   WHERE auth.uid() IS NOT NULL AND (public.is_admin()
      OR (public.has_module_view('reception') AND public.dealer_code_in_scope((o.entry).dealer_code))
      OR (public.has_module_view('service_advisor') AND public.user_has_employee_code((o.entry).sa_employee_code)))
   ORDER BY (o.block).blocked_since
$function$;
REVOKE ALL ON FUNCTION public.ai_job_card_pending() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_job_card_pending() TO authenticated, service_role;

-- Un-pause RJ25CB4008 and re-queue both stuck PV cars (owner 30 Dec 2026).
DO $kick$
DECLARE v bigint;
BEGIN
  FOR v IN
    SELECT e.id FROM public.service_reception_entries e
      JOIN public.ai_job_card_blocks b ON b.reception_entry_id = e.id
     WHERE upper(regexp_replace(e.reg_number, '[^A-Za-z0-9]', '', 'g')) IN ('RJ25CB4008', 'RJ14UJ3598')
  LOOP
    UPDATE public.ai_job_card_blocks SET retry_paused_at = NULL, retry_paused_by = NULL, updated_at = now() WHERE reception_entry_id = v;
    PERFORM public.ai_job_card_cancel_queued(v);
    PERFORM public.ai_os_pv_job_card_queue(v, now(), jsonb_build_object('force', true, 'reason', 'DBL-0368 stale SR blocker fix'));
  END LOOP;
  BEGIN PERFORM public.ai_os_kick_runner('job-card-0368', true); EXCEPTION WHEN OTHERS THEN NULL; END;
END $kick$;

COMMIT;