-- DBL-0362: Treat Siebel LOV "No search results" unsaved SR rows as dms (not clicked).
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_unsaved_draft(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'discarded unsaved|unsaved SR was discarded|no SR or job card exists|no SR or job card was|SR was never saved|not offered in the SR Service Type picklist|was not saved\.? No job card|no search results|discarded after';
$$;

DO $fix$ BEGIN
  UPDATE public.ai_job_card_blocks b SET code = 'dms'
   WHERE b.reception_entry_id = 16338 AND b.code = 'clicked';
  UPDATE public.ai_os_txn_ledger SET status = 'cleared', cleared_reason = 'LOV draft not saved (DBL-0362)', updated_at = now()
   WHERE lower(subject) = 'pv-jc:16338' AND status <> 'cleared';
  PERFORM public.ai_os_pv_job_card_queue(16338, now(), jsonb_build_object('reason', 'Retry after Siebel LOV pick guidance'));
  PERFORM public.ai_os_kick_runner('rj14-lov-retry', true);
END $fix$;

COMMIT;