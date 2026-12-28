-- Rollback of DBL-0330. The employee is archived, not deleted, so its task history stays. PV cars then wait with
-- "The PV estimate employee is not set up yet."; staff can always make their own estimate.
-- The login "tata-pv-dms-workshop" is taken away from it under AI OS -> Browser & Credentials (the PV job card employee keeps it).
BEGIN;
UPDATE public.bodyshop_ai_estimate_settings SET pv_agent_id = NULL, updated_at = now() WHERE id = 1 AND pv_agent_id = 'e7a0c0de-0330-4000-a000-000000000001';
UPDATE public.ai_os_tasks SET status = 'cancelled', finished_at = now(), error = 'PV Bodyshop Estimate employee removed'
 WHERE agent_id = 'e7a0c0de-0330-4000-a000-000000000001' AND status = 'queued';
UPDATE public.ai_control_agent_registry SET archived = true WHERE id = 'e7a0c0de-0330-4000-a000-000000000001';
COMMIT;
