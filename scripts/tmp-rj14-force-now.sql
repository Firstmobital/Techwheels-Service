UPDATE ai_os_tasks SET not_before = now(), updated_at = now()
 WHERE id = '3431ecb0-d359-4ac1-9aee-585bb24ac760'::uuid AND status = 'queued';

UPDATE ai_job_card_blocks SET retry_paused_at = NULL, retry_paused_by = NULL, code = 'dms', updated_at = now(),
  reason = 'Forced retry after DBL-0372 browser lease fix.'
 WHERE reception_entry_id = 16338;

DO $k$ BEGIN PERFORM public.ai_os_kick_runner('rj14-force-0372', true); END $k$;