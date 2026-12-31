SELECT id::text, status, updated_at, left(coalesce(output,''), 2000) out_snip
FROM ai_os_tasks WHERE id = '3431ecb0-d359-4ac1-9aee-585bb24ac760';