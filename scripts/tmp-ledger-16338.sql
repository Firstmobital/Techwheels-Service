SELECT kind, status, task_id::text, left(cleared_reason,80) clr, created_at
FROM ai_os_txn_ledger
WHERE subject ILIKE 'pv-jc:16338%'
ORDER BY created_at DESC LIMIT 10;

SELECT code, left(reason,200) FROM ai_job_card_blocks WHERE reception_entry_id = 16338;

SELECT id::text, status, not_before FROM ai_os_tasks
WHERE input->>'subject' = 'pv-jc:16338' AND status IN ('queued','running');