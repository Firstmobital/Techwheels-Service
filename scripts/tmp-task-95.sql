SELECT id::text, status, created_at, updated_at, left(output, 1500) as out_snip
FROM ai_os_tasks WHERE id = '95cc00f4-bf55-4148-b059-ee3616118d9c'::uuid;