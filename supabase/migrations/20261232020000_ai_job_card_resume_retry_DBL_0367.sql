-- DBL-0367: Undo mistaken "Don't retry" — resume automatic AI re-checks without starting a run now.
-- Rollback: supabase/sql_checks/rollback/ai_job_card_resume_retry_rollback_DBL_0367.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_job_card_resume_retry(p_entry bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE b public.ai_job_card_blocks; e public.service_reception_entries; v text;
BEGIN
  SELECT * INTO b FROM public.ai_job_card_blocks WHERE reception_entry_id = p_entry;
  IF NOT FOUND THEN RAISE EXCEPTION 'This car is not on the pending list any more.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO e FROM public.service_reception_entries WHERE id = p_entry;
  IF NOT public.ai_job_card_may_act(e) THEN RAISE EXCEPTION 'You do not have permission to change this.' USING ERRCODE = '42501'; END IF;
  UPDATE public.ai_job_card_blocks
     SET retry_paused_at = NULL, retry_paused_by = NULL, updated_at = now()
   WHERE reception_entry_id = p_entry;
  v := CASE b.employee
         WHEN 'EV' THEN public.ai_os_ev_job_card_queue(p_entry, now() + interval '2 minutes', jsonb_build_object('reason', 'Staff resumed automatic retry (DBL-0367)'))
         ELSE public.ai_os_pv_job_card_queue(p_entry, now() + interval '2 minutes', jsonb_build_object('reason', 'Staff resumed automatic retry (DBL-0367)')) END;
  RETURN CASE v WHEN 'queued' THEN 'queued' WHEN 'already_queued' THEN 'queued' WHEN 'retry_paused' THEN 'Still paused.' ELSE v END;
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_resume_retry(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_job_card_resume_retry(bigint) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.ai_job_card_pending();

CREATE OR REPLACE FUNCTION public.ai_job_card_pending()
RETURNS TABLE (reception_entry_id bigint, reg_number text, model text, sa_name text, employee text, reason text, todo text,
               can_check boolean, can_pause boolean, retry_paused boolean, can_resume boolean, checking boolean,
               next_check_at timestamptz, blocked_since timestamptz, entry_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT (o.entry).id, (o.entry).reg_number, (o.entry).model, coalesce((o.entry).sa_display_name, (o.entry).sa_name), (o.block).employee,
         (o.block).reason, public.ai_job_card_todo((o.block).code),
         (o.block).code IN ('dms', 'check', 'session', 'gate_wait') AND public.ai_job_card_may_act(o.entry),
         public.ai_job_card_may_act(o.entry),
         (o.block).retry_paused_at IS NOT NULL,
         public.ai_job_card_may_act(o.entry) AND NOT coalesce(t.running, false)
           AND ((o.block).retry_paused_at IS NOT NULL OR t.not_before IS NULL),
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

-- One-time: owner asked RJ25CB4008 paused, RJ14UJ3598 resumed (30 Dec 2026).
DO $fix$
DECLARE v14 bigint; v25 bigint;
BEGIN
  SELECT e.id INTO v14 FROM public.service_reception_entries e
    JOIN public.ai_job_card_blocks b ON b.reception_entry_id = e.id
   WHERE upper(regexp_replace(e.reg_number, '[^A-Za-z0-9]', '', 'g')) = 'RJ14UJ3598'
   ORDER BY e.created_at DESC LIMIT 1;
  SELECT e.id INTO v25 FROM public.service_reception_entries e
    JOIN public.ai_job_card_blocks b ON b.reception_entry_id = e.id
   WHERE upper(regexp_replace(e.reg_number, '[^A-Za-z0-9]', '', 'g')) = 'RJ25CB4008'
   ORDER BY e.created_at DESC LIMIT 1;
  IF v14 IS NOT NULL THEN
    UPDATE public.ai_job_card_blocks SET retry_paused_at = NULL, retry_paused_by = NULL, updated_at = now() WHERE reception_entry_id = v14;
    PERFORM public.ai_os_pv_job_card_queue(v14, now() + interval '2 minutes', jsonb_build_object('reason', 'Owner: resume automatic retry on RJ14UJ3598 (DBL-0367)'));
  END IF;
  IF v25 IS NOT NULL THEN
    UPDATE public.ai_job_card_blocks SET retry_paused_at = coalesce(retry_paused_at, now()), updated_at = now() WHERE reception_entry_id = v25;
    PERFORM public.ai_job_card_cancel_queued(v25);
  END IF;
END $fix$;

COMMIT;