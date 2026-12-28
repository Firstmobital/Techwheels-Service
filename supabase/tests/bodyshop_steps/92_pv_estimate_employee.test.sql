-- DBL-0330: the PV estimate employee is there, paused, and nothing else changed. Run after the migration ran twice.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; END $$;
\o /dev/null
SELECT pg_temp.ok(count(*) = 1 AND bool_and(status = 'paused' AND NOT archived AND department = 'Service' AND execution_environment = 'agent_host' AND tools = '{browser}'), 'one row, installed paused')
  FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0330-4000-a000-000000000001';
SELECT pg_temp.ok(access->'pv_estimate' = 'true' AND access->'browser'->'allowed_hosts' = '["carsdms.inservices.tatamotors.com"]' AND NOT access::text ~* 'password|secret'
  AND access->'browser'->'login'->>'credential' = 'tata-pv-dms-workshop', 'look-ups only on the PV DMS, the login only by its name')
  FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0330-4000-a000-000000000001';
SELECT pg_temp.ok(pv_agent_id = 'e7a0c0de-0330-4000-a000-000000000001' AND ev_agent_id IS NULL AND NOT enabled, 'only the PV column is set; the estimate flow stays off')
  FROM public.bodyshop_ai_estimate_settings WHERE id = 1;
\o
SELECT 'passed (DBL-0330 PV estimate employee)' AS result;
ROLLBACK;
