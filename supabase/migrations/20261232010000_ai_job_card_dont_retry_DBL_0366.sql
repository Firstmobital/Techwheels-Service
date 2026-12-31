-- DBL-0366: "Don't retry" on Job card pending — staff pause automatic AI re-checks until "Fixed, check now".
-- Rollback: supabase/sql_checks/rollback/ai_job_card_dont_retry_rollback_DBL_0366.sql
BEGIN;

ALTER TABLE public.ai_job_card_blocks
  ADD COLUMN IF NOT EXISTS retry_paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS retry_paused_by uuid REFERENCES public.users(id);

COMMENT ON COLUMN public.ai_job_card_blocks.retry_paused_at IS 'Staff asked not to auto-queue again until Fixed, check now (DBL-0366).';

CREATE OR REPLACE FUNCTION public.ai_job_card_may_act(p_entry public.service_reception_entries)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT public.is_admin()
    OR (public.has_module_modify('reception') AND public.dealer_code_in_scope(p_entry.dealer_code))
    OR (public.has_module_modify('service_advisor') AND public.user_has_employee_code(p_entry.sa_employee_code));
$function$;
REVOKE ALL ON FUNCTION public.ai_job_card_may_act(public.service_reception_entries) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_job_card_may_act(public.service_reception_entries) TO authenticated, service_role;

-- Stop future queued runs for this car.
CREATE OR REPLACE FUNCTION public.ai_job_card_cancel_queued(p_entry bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  UPDATE public.ai_os_tasks t
     SET status = 'cancelled', finished_at = now(), error = 'Automatic retry paused by staff (DBL-0366)'
   WHERE t.input->>'subject' IN ('pv-jc:' || p_entry, 'ev-jc:' || p_entry)
     AND t.agent_id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001')
     AND t.status = 'queued';
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_cancel_queued(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_job_card_cancel_queued(bigint) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ai_job_card_dont_retry(p_entry bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE e public.service_reception_entries;
BEGIN
  SELECT r.* INTO e FROM public.ai_job_card_blocks b
    JOIN public.service_reception_entries r ON r.id = b.reception_entry_id
   WHERE b.reception_entry_id = p_entry;
  IF NOT FOUND THEN RAISE EXCEPTION 'This car is not on the pending list any more.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.ai_job_card_may_act(e) THEN RAISE EXCEPTION 'You do not have permission to change this.' USING ERRCODE = '42501'; END IF;
  UPDATE public.ai_job_card_blocks
     SET retry_paused_at = now(), retry_paused_by = auth.uid(), updated_at = now()
   WHERE reception_entry_id = p_entry;
  PERFORM public.ai_job_card_cancel_queued(p_entry);
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_dont_retry(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_job_card_dont_retry(bigint) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.ai_job_card_pending();

CREATE OR REPLACE FUNCTION public.ai_job_card_pending()
RETURNS TABLE (reception_entry_id bigint, reg_number text, model text, sa_name text, employee text, reason text, todo text,
               can_check boolean, can_pause boolean, retry_paused boolean, checking boolean, next_check_at timestamptz,
               blocked_since timestamptz, entry_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT (o.entry).id, (o.entry).reg_number, (o.entry).model, coalesce((o.entry).sa_display_name, (o.entry).sa_name), (o.block).employee,
         (o.block).reason, public.ai_job_card_todo((o.block).code),
         (o.block).code IN ('dms', 'check', 'session', 'gate_wait') AND public.ai_job_card_may_act(o.entry),
         public.ai_job_card_may_act(o.entry),
         (o.block).retry_paused_at IS NOT NULL,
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

CREATE OR REPLACE FUNCTION public.ai_job_card_check_now(p_entry bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE p record; v text;
BEGIN
  SELECT * INTO p FROM public.ai_job_card_pending() x WHERE x.reception_entry_id = p_entry;
  IF NOT FOUND THEN RETURN 'This car is not on the pending list any more.'; END IF;
  IF p.checking THEN RETURN 'queued'; END IF;
  IF NOT p.can_check THEN RAISE EXCEPTION 'The AI cannot check this car again. %', p.todo USING ERRCODE = '42501'; END IF;
  UPDATE public.ai_job_card_blocks SET retry_paused_at = NULL, retry_paused_by = NULL, updated_at = now()
   WHERE reception_entry_id = p_entry;
  PERFORM public.ai_job_card_cancel_queued(p_entry);
  v := CASE p.employee WHEN 'EV' THEN public.ai_os_ev_job_card_queue(p_entry) ELSE public.ai_os_pv_job_card_queue(p_entry) END;
  RETURN CASE v WHEN 'already_queued' THEN 'queued' WHEN 'retry_paused' THEN 'queued'
                WHEN 'off' THEN 'The AI employee is switched off.'
                WHEN 'not_applicable' THEN 'The AI does not handle this entry. Open the job card by hand.' ELSE v END;
END $function$;

-- Respect pause inside the queue functions (auto-retries from task-done triggers).
DO $pvq$
DECLARE d text; ins text;
BEGIN
  ins := $i$
  IF EXISTS (SELECT 1 FROM public.ai_job_card_blocks b WHERE b.reception_entry_id = p_entry AND b.retry_paused_at IS NOT NULL) THEN
    RETURN 'retry_paused';
  END IF;
$i$;
  d := pg_get_functiondef('public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)'::regprocedure);
  IF strpos(d, 'retry_paused_at IS NOT NULL') = 0 THEN
    IF strpos(d, 'PERFORM pg_advisory_xact_lock(hashtext(''ai_os_pv_job_card:'' || p_entry));') = 0 THEN
      RAISE EXCEPTION 'pv_job_card_queue lock anchor missing';
    END IF;
    d := replace(d,
      'PERFORM pg_advisory_xact_lock(hashtext(''ai_os_pv_job_card:'' || p_entry));',
      'PERFORM pg_advisory_xact_lock(hashtext(''ai_os_pv_job_card:'' || p_entry));' || ins);
    EXECUTE d;
  END IF;
END $pvq$;

DO $evq$
DECLARE d text; ins text;
BEGIN
  ins := $i$
  IF EXISTS (SELECT 1 FROM public.ai_job_card_blocks b WHERE b.reception_entry_id = p_entry AND b.retry_paused_at IS NOT NULL) THEN
    RETURN 'retry_paused';
  END IF;
$i$;
  d := pg_get_functiondef('public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb)'::regprocedure);
  IF strpos(d, 'retry_paused_at IS NOT NULL') = 0 THEN
    IF strpos(d, 'PERFORM pg_advisory_xact_lock(hashtext(''ai_os_ev_job_card:'' || p_entry));') = 0 THEN
      RAISE EXCEPTION 'ev_job_card_queue lock anchor missing';
    END IF;
    d := replace(d,
      'PERFORM pg_advisory_xact_lock(hashtext(''ai_os_ev_job_card:'' || p_entry));',
      'PERFORM pg_advisory_xact_lock(hashtext(''ai_os_ev_job_card:'' || p_entry));' || ins);
    EXECUTE d;
  END IF;
END $evq$;

COMMIT;