DO $rj$ BEGIN
  PERFORM public.ai_os_pv_job_card_queue(16338, now(), jsonb_build_object('force', true, 'reason', 'post-0373 deploy retry'));
  PERFORM public.ai_os_kick_runner('rj14-post-0373', true);
END $rj$;

SELECT id::text, status, created_at FROM ai_os_tasks
 WHERE input->>'subject' = 'pv-jc:16338' ORDER BY created_at DESC LIMIT 2;