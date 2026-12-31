-- Rollback of DBL-0378. First put the server version before it back (deploy/oracle-host/deploy.sh <ref>).
DO $do$
DECLARE r record; v text; n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)',
     $a$      and (public.ai_os_dms_login(a.access) is null or not exists (
        select 1 from public.ai_os_tasks r join public.ai_control_agent_registry ra on ra.id = r.agent_id
         where r.status = 'running' and public.ai_os_dms_login(ra.access) = public.ai_os_dms_login(a.access)))
$a$, ''),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)', 'where (l.agent_id = excluded.agent_id and l.owner is null) or', 'where l.agent_id = excluded.agent_id or'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)', 'task_id = excluded.task_id, owner = null, expires_at', 'task_id = excluded.task_id, expires_at'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)', 'l.agent_id = p_agent_id and l.owner is null, l.agent_id', 'l.agent_id = p_agent_id, l.agent_id'),
    ('public.ai_os_credential_release(text,uuid)', ' AND owner IS NULL;', ';')
  ) AS x(fn, old, new) LOOP
    v := pg_get_functiondef(r.fn::regprocedure);
    n := (length(v) - length(replace(v, r.old, ''))) / length(r.old);
    IF n <> 1 THEN RAISE EXCEPTION 'rollback DBL-0378: % is not the expected version (% places)', r.fn, n; END IF;
    EXECUTE replace(v, r.old, r.new);
  END LOOP;
END $do$;
DROP FUNCTION public.ai_os_dms_login_has_work(text, uuid), public.ai_os_dms_lease(text, text, uuid, uuid, integer), public.ai_os_dms_release(text, text), public.ai_os_dms_login(jsonb);
ALTER TABLE public.ai_os_credential_leases DROP COLUMN owner;
