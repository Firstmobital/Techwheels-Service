SELECT id::text, status, not_before, runner_id, left(input::text, 400) inp
FROM ai_os_tasks WHERE id = '87111e1d-dcc0-4c77-9d47-33ac0e78f6fb';

SELECT code, left(reason,200) reason FROM ai_job_card_blocks WHERE reception_entry_id = 16338;

SELECT id::text, status, input->>'subject' subj, not_before
FROM ai_os_tasks
WHERE status IN ('queued','running')
  AND (input->>'subject' LIKE 'pv-jc:%' OR agent_id = 'e7a0c0de-0322-4000-a000-000000000001')
ORDER BY not_before NULLS FIRST, created_at
LIMIT 15;