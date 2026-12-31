SELECT b.reception_entry_id, b.code, left(b.reason, 250) reason, r.jc_number
FROM ai_job_card_blocks b
JOIN service_reception_entries r ON r.id = b.reception_entry_id
WHERE b.reception_entry_id = 16338;

SELECT name, agent_id::text, task_id::text, expires_at FROM ai_os_credential_leases WHERE name = 'tata-pv-dms-workshop';