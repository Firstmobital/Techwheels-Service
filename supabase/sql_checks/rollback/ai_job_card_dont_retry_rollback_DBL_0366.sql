-- Rollback DBL-0366: restore pending/check_now from DBL-0326; drop pause helpers (columns kept empty).
BEGIN;

DROP FUNCTION IF EXISTS public.ai_job_card_dont_retry(bigint);
DROP FUNCTION IF EXISTS public.ai_job_card_cancel_queued(bigint);
DROP FUNCTION IF EXISTS public.ai_job_card_may_act(public.service_reception_entries);

CREATE OR REPLACE FUNCTION public.ai_job_card_pending()
RETURNS TABLE (reception_entry_id bigint, reg_number text, model text, sa_name text, employee text, reason text, todo text,
               can_check boolean, checking boolean, next_check_at timestamptz, blocked_since timestamptz, entry_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT (o.entry).id, (o.entry).reg_number, (o.entry).model, coalesce((o.entry).sa_display_name, (o.entry).sa_name), (o.block).employee,
         (o.block).reason, public.ai_job_card_todo((o.block).code),
         (o.block).code IN ('dms', 'check', 'session', 'gate_wait') AND (public.is_admin()
           OR (public.has_module_modify('reception') AND public.dealer_code_in_scope((o.entry).dealer_code))
           OR (public.has_module_modify('service_advisor') AND public.user_has_employee_code((o.entry).sa_employee_code))),
         coalesce(t.running, false), CASE WHEN NOT t.running THEN t.not_before END, (o.block).blocked_since, (o.entry).created_at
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
  v := CASE p.employee WHEN 'EV' THEN public.ai_os_ev_job_card_queue(p_entry) ELSE public.ai_os_pv_job_card_queue(p_entry) END;
  RETURN CASE v WHEN 'already_queued' THEN 'queued' WHEN 'off' THEN 'The AI employee is switched off.'
                WHEN 'not_applicable' THEN 'The AI does not handle this entry. Open the job card by hand.' ELSE v END;
END $function$;

-- Queue pause checks are removed by re-applying migrations 0324/0310 or manual function restore from backups.

COMMIT;