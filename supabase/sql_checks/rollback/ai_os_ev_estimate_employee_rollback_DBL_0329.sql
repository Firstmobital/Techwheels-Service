-- Rollback of DBL-0329. The employee is archived, not deleted, so its task history stays.
BEGIN;
UPDATE public.bodyshop_ai_estimate_settings SET ev_agent_id = NULL, updated_at = now() WHERE ev_agent_id = 'e7a0c0de-0329-4000-a000-000000000001';
UPDATE public.ai_control_agent_registry SET archived = true, status = 'paused' WHERE id = 'e7a0c0de-0329-4000-a000-000000000001';
DROP FUNCTION IF EXISTS public.bodyshop_ai_ev_parts(uuid, text, text[], text);
COMMIT;
