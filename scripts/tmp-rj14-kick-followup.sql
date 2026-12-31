DO $rj$ BEGIN
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '3 minutes', jsonb_build_object('force', true, 'reason', 'Follow-up after 0369 deploy + later lease/LOV fixes'));
  PERFORM public.ai_os_kick_runner('rj14-followup', true);
END $rj$;

SELECT id::text, status, not_before FROM ai_os_tasks
 WHERE input->>'subject' = 'pv-jc:16338' AND status = 'queued'
 ORDER BY created_at DESC LIMIT 1;