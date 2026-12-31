SELECT id::text, status, created_at, not_before
FROM ai_os_tasks
WHERE input->>'subject' = 'pv-jc:16338'
ORDER BY created_at DESC LIMIT 5;