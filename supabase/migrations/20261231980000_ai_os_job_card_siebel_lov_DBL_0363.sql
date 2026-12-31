-- DBL-0363: Siebel LOV pick tool guidance; self-hosted context failures re-queue; RJ14 reconcile.
BEGIN;

DO $instr$
DECLARE
  old text := $o$3. Click "Service Requests:New" once. In the new row click each cell, take a snapshot, type the value into its input, press Tab, wait:
   Mode = Workshop; Service Type (SR type) = Accident; Chassis No. = CHASSIS; Current KM = KM; Pickup & Drop = Not Required.$o$;
  neu text := $n$3. Click "Service Requests:New" once. In the new row set each field:
   For Mode, Service Type (SR type) and Pickup & Drop use browser_siebel_lov on the field ref (Siebel pick list — never type + Tab alone).
   For Chassis No. = CHASSIS and Current KM = KM use browser_fill, then Tab, and wait.
   Values: Mode = Workshop; Service Type = Accident; Pickup & Drop = Not Required.$n$;
  r record;
BEGIN
  FOR r IN SELECT id, instructions FROM public.ai_control_agent_registry
           WHERE id IN ('e7a0c0de-0322-4000-a000-000000000001', 'e7a0c0de-0310-4000-a000-000000000001')
  LOOP
    IF strpos(r.instructions, neu) = 0 AND strpos(r.instructions, old) > 0 THEN
      UPDATE public.ai_control_agent_registry SET instructions = replace(r.instructions, old, neu) WHERE id = r.id;
    END IF;
  END LOOP;
END $instr$;

CREATE OR REPLACE FUNCTION public.ai_os_error_is_context_limit(p_error text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_error, '') ~* 'needs about [0-9]+ tokens, but the server is set to|spent its whole answer limit.*thinking';
$$;

CREATE OR REPLACE FUNCTION public.ai_os_recover_infra_failed_tasks(p_limit integer DEFAULT 50)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_n int := 0; v_id uuid;
BEGIN
  FOR v_id IN
    SELECT DISTINCT ON (t.agent_id, t.input->>'subject') t.id
      FROM public.ai_os_tasks t
     WHERE t.status = 'failed'
       AND (public.ai_os_error_is_empty_cli(t.error) OR public.ai_os_error_is_context_limit(t.error))
       AND t.agent_id IN (
         'e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001',
         'e7a0c0de-0329-4000-a000-000000000001', 'e7a0c0de-0330-4000-a000-000000000001')
       AND public.ai_os_subject_empty_cli_failures(t.agent_id, t.input->>'subject') < 2
       AND NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks o
          WHERE o.agent_id = t.agent_id AND o.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND o.status IN ('queued', 'running'))
     ORDER BY t.agent_id, t.input->>'subject', t.finished_at DESC NULLS LAST
     LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
  LOOP
    UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
           claimed_at = NULL, finished_at = NULL, output = NULL, not_before = NULL
     WHERE id = v_id AND status = 'failed';
    IF FOUND THEN
      v_n := v_n + 1;
      PERFORM public.ai_os_log('system', 'task.retried', 'task', v_id::text, 'Re-queued after infra recovery (DBL-0363)', '{}'::jsonb);
    END IF;
  END LOOP;
  IF v_n > 0 THEN
    BEGIN PERFORM public.ai_os_kick_runner('infra-recover', true); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN v_n;
END $function$;

DO $rj14$ BEGIN
  UPDATE public.ai_job_card_blocks SET code = 'dms'
   WHERE reception_entry_id = 16338 AND code IN ('clicked', 'check');
  UPDATE public.ai_os_txn_ledger SET status = 'cleared', cleared_reason = 'LOV tool retry (DBL-0363)', updated_at = now()
   WHERE lower(subject) = 'pv-jc:16338' AND status <> 'cleared';
  UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'Replaced: Siebel LOV pick guidance (DBL-0363)'
   WHERE input->>'subject' = 'pv-jc:16338' AND status IN ('queued', 'running');
  PERFORM public.ai_os_pv_job_card_queue(16338, now(), jsonb_build_object('reason', 'LOV pick tool'));
  PERFORM public.ai_os_recover_infra_failed_tasks(30);
  PERFORM public.ai_os_kick_runner('lov-0363', true);
END $rj14$;

COMMIT;