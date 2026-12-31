SELECT id::text, status, created_at, updated_at, left(coalesce(output,''), 500) out_snip
FROM ai_os_tasks WHERE id IN (
  '336daf94-51c9-4e87-8636-cc42098ac843'::uuid,
  'ac4d80f7-6646-4290-8836-96e40b36b33d'::uuid,
  '76d57c15-8bfc-4949-ad96-37139bf5bdae'::uuid
);

UPDATE ai_os_credential_leases l
SET expires_at = now() - interval '1 minute'
WHERE l.name = 'tata-pv-dms-workshop'
  AND NOT EXISTS (SELECT 1 FROM ai_os_tasks t WHERE t.id = l.task_id AND t.status = 'running')
RETURNING name, agent_id::text, task_id::text;

SELECT public.ai_os_kick_runner('clear-stale-lease', true) as kicked;