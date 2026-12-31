SELECT id::text, status, updated_at, not_before, left(coalesce(output,''), 800) as out_snip
FROM ai_os_tasks t
WHERE id = '76d57c15-8bfc-4949-ad96-37139bf5bdae'::uuid
   OR (input->>'subject' = 'pv-jc:16338' AND status IN ('running','queued'))
ORDER BY created_at DESC LIMIT 3;

SELECT jc_number FROM service_reception_entries WHERE id = 16338;

SELECT name, agent_id::text, task_id::text, expires_at FROM ai_os_credential_leases WHERE name = 'tata-pv-dms-workshop';