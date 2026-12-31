SELECT id::text, status, created_at, not_before
FROM ai_os_tasks
WHERE input->>'subject' = 'pv-jc:16338' AND created_at > '2026-12-30 19:19:35+05:30'
ORDER BY created_at;