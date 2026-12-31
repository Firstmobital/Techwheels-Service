-- DBL-0369: Session conflicts — don't count retriable HOLDs toward 3-try cap; force RJ14 recovery.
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
      coalesce(p_output, '') ~ '(?n)^RESULT:[ \t]*HOLD'
      AND (
        coalesce(p_output, '') ~* 'session warning|another siebel session|login is in use|another AI employee is signed in'
        OR public.ai_os_job_card_unsaved_draft(coalesce(p_output, '') || coalesce(substring(p_output from '(?n)^REASON:[ \t]*(.*)$'), ''))
      ))
    AND NOT (
      p_status = 'failed'
      AND coalesce(p_error, '') ~* 'returned no result|timed out|provider limit|stalled|execution server stopped');
$$;

DO $rj14$ BEGIN
  UPDATE public.ai_os_txn_ledger SET status = 'cleared', cleared_reason = 'Shared browser recovery (DBL-0369)', updated_at = now()
   WHERE lower(subject) = 'pv-jc:16338' AND status <> 'cleared';
  UPDATE public.ai_job_card_blocks SET code = 'dms', updated_at = now(),
    reason = 'DMS session management fixed: one browser profile per workshop login. Retry with search-first flow.',
    retry_paused_at = NULL, retry_paused_by = NULL
   WHERE reception_entry_id = 16338;
  UPDATE public.ai_os_tasks SET status = 'failed', finished_at = now(), runner_id = NULL,
         error = left('Superseded: shared DMS browser session (DBL-0369)', 400)
   WHERE input->>'subject' = 'pv-jc:16338' AND status IN ('running', 'queued');
  PERFORM public.ai_os_credential_release('tata-pv-dms-workshop', 'e7a0c0de-0322-4000-a000-000000000001');
  PERFORM public.ai_os_credential_release('tata-pv-dms-workshop', 'e7a0c0de-0330-4000-a000-000000000001');
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '1 minute', jsonb_build_object('force', true, 'reason', 'DBL-0369 shared browser'));
  PERFORM public.ai_os_kick_runner('dbl-0369-rj14', true);
END $rj14$;

COMMIT;