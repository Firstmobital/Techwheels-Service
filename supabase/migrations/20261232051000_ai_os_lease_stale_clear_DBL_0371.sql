-- DBL-0371: Drop expired/orphan workshop leases; run queued RJ14 when login is free.
BEGIN;

DELETE FROM public.ai_os_credential_leases l
 WHERE l.name = 'tata-pv-dms-workshop'
   AND (
     l.expires_at < now()
     OR NOT EXISTS (SELECT 1 FROM public.ai_os_tasks t WHERE t.id = l.task_id AND t.status = 'running')
   );

UPDATE public.ai_os_tasks
   SET not_before = now(), updated_at = now()
 WHERE id = '76d57c15-8bfc-4949-ad96-37139bf5bdae'::uuid AND status = 'queued';

DO $k$ BEGIN PERFORM public.ai_os_kick_runner('dbl-0371-rj14', true); END $k$;

COMMIT;