SELECT reception_entry_id, code, left(reason, 300) reason FROM ai_job_card_blocks WHERE reception_entry_id = 16338;

UPDATE ai_os_tasks SET not_before = now(), updated_at = now()
 WHERE id = '87111e1d-dcc0-4c77-9d47-33ac0e78f6fb'::uuid AND status = 'queued';

DO $k$ BEGIN PERFORM public.ai_os_kick_runner('rj14-now', true); END $k$;