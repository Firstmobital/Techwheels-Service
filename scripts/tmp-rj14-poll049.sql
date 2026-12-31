SELECT id::text, status, updated_at, left(coalesce(output,''), 2500) out_snip
FROM ai_os_tasks WHERE id = '04924c81-4feb-4eac-83cd-45a10b25348c';