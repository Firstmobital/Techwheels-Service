SELECT id::text, status FROM ai_os_tasks
WHERE input->>'subject' = 'pv-jc:16338' AND status IN ('queued','running');