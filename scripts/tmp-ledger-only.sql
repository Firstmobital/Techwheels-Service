SELECT kind, status, task_id::text, cleared_reason, created_at::text
FROM ai_os_txn_ledger
WHERE subject = 'pv-jc:16338'
ORDER BY created_at DESC LIMIT 10;