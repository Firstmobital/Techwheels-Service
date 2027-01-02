-- Rollback of DBL-0401: first look 30 minutes after the Reception entry again, normal re-check times for "no gate SR yet".
BEGIN;
UPDATE public.ai_control_agent_registry SET access = jsonb_set(access, '{pv_job_card,first_check_minutes}', '30')
 WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
DO $rb$
DECLARE
  d text := pg_get_functiondef('public.ai_os_job_card_finish'::regproc);
  a int := strpos(d, '    -- No gate SR yet: look again at the latest when a new SR is allowed (DBL-0401).');
  e constant text := E'x.due > now()), v_next);\n    END IF;\n';
  b int := strpos(d, e);
BEGIN
  IF a = 0 OR b < a THEN RAISE EXCEPTION 'DBL-0401 is not in ai_os_job_card_finish'; END IF;
  EXECUTE left(d, a - 1) || substr(d, b + length(e));
END $rb$;
COMMIT;
