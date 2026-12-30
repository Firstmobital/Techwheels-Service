-- DBL-0358: un-block RJ25/RJ60 recovery tasks after Cursor host fix (clear delay + agent error).
BEGIN;

UPDATE public.ai_control_agent_registry
   SET status = 'idle', status_detail = NULL
 WHERE id IN (
   'e7a0c0de-0310-4000-a000-000000000001',
   'e7a0c0de-0322-4000-a000-000000000001',
   'e7a0c0de-0329-4000-a000-000000000001',
   'e7a0c0de-0330-4000-a000-000000000001'
 )
   AND status IN ('error', 'waiting');

UPDATE public.ai_os_tasks
   SET not_before = now(), runner_id = NULL, error = NULL
 WHERE id IN (
   '7709902d-9055-4aac-91e2-9ca4748e723a',
   '80284b56-1790-4ccf-94fb-f16a7362f24c'
 )
   AND status = 'queued';

DO $$ BEGIN PERFORM public.ai_os_kick_runner('cursor-recovery-ready', true); END $$;

COMMIT;