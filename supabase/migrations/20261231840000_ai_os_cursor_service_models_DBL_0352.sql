-- DBL-0352: Cursor service employees use an explicit CLI model; clear stale provider-limit errors.
BEGIN;
UPDATE public.ai_control_agent_registry
   SET model = 'composer-2.5',
       status = CASE WHEN status = 'error' AND public.ai_os_error_is_provider_limit(status_detail) THEN 'idle' ELSE status END,
       status_detail = CASE WHEN status = 'error' AND public.ai_os_error_is_provider_limit(status_detail) THEN NULL ELSE status_detail END
 WHERE id IN (
   'e7a0c0de-0310-4000-a000-000000000001',
   'e7a0c0de-0322-4000-a000-000000000001',
   'e7a0c0de-0329-4000-a000-000000000001',
   'e7a0c0de-0330-4000-a000-000000000001'
 );
UPDATE public.ai_control_agent_registry
   SET status = 'idle', status_detail = NULL
 WHERE id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001')
   AND status = 'error'
   AND status_detail ~* 'returned no result';
DO $k$ BEGIN PERFORM public.ai_os_kick_runner('cursor-model', true); EXCEPTION WHEN OTHERS THEN NULL; END; $k$;
COMMIT;