SELECT id::text, status, updated_at, left(coalesce(output,''), 1200) out_snip
FROM ai_os_tasks WHERE id = '87111e1d-dcc0-4c77-9d47-33ac0e78f6fb';