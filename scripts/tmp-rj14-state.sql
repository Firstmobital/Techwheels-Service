SELECT t.id::text, t.status, t.created_at, left(coalesce(t.output,''), 400) as out_snip
FROM ai_os_tasks t
WHERE t.input->>'subject' = 'pv-jc:16338'
ORDER BY t.created_at DESC LIMIT 6;