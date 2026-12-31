-- Rollback DBL-0369: restore ai_os_runner_recover_stale from DBL-0356-era definition (no estimate stall branch).
-- Re-apply 20261222041015_ai_os_run_recovery_DBL_0250.sql function body for ai_os_runner_recover_stale if needed.
BEGIN;
UPDATE public.ai_control_agent_registry SET model = '' WHERE id IN (
  'e7a0c0de-0329-4000-a000-000000000001', 'e7a0c0de-0330-4000-a000-000000000001');
COMMIT;