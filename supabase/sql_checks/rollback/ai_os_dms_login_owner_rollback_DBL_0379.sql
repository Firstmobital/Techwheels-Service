-- Rollback of DBL-0379. First put the server version before it back (deploy/oracle-host/deploy.sh <ref>).
DO $do$
DECLARE r record; n int; last text; cur text;
BEGIN
  FOR r IN SELECT x.fn, x.old, x.new, lead(x.fn) OVER () AS next_fn FROM (VALUES
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)', $a$    -- DBL-0379: never two tasks of one DMS login in the same call
    select distinct on (coalesce(p.login, p.id::text)) p.id from (
    select q.id, q.priority, q.created_at, public.ai_os_dms_login(a.access) as login from public.ai_os_tasks q
$a$, $b$    select q.id from public.ai_os_tasks q
$b$),
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)', $a$          and public.ai_os_dms_login(oa.access) = public.ai_os_dms_login(a.access))
      -- DBL-0379: the employee who is signed in finishes all its due tasks first
      and not exists (
        select 1 from public.ai_os_credential_leases l
        where l.name = public.ai_os_dms_login(a.access) and l.owner is not null and l.expires_at > now()
          and l.agent_id <> a.id and public.ai_os_dms_agent_has_work(l.agent_id, null))
$a$, $b$          and public.ai_os_dms_login(oa.access) = public.ai_os_dms_login(a.access))
$b$),
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)', $a$least(coalesce(p_limit, 1), 20))) p
    order by coalesce(p.login, p.id::text), p.priority desc, p.created_at)
$a$, $b$least(coalesce(p_limit, 1), 20)))
$b$),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)', 'where (l.agent_id = excluded.agent_id and l.owner is null) or', 'where l.agent_id = excluded.agent_id or'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)', 'task_id = excluded.task_id, owner = null, expires_at', 'task_id = excluded.task_id, expires_at'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)', 'l.agent_id = p_agent_id and l.owner is null, l.agent_id', 'l.agent_id = p_agent_id, l.agent_id'),
    ('public.ai_os_credential_release(text,uuid)', ' AND owner IS NULL;', ';')
  ) AS x(fn, old, new) LOOP
    -- all changes of one function are put together, then written once
    IF last IS DISTINCT FROM r.fn THEN cur := replace(pg_get_functiondef(r.fn::regprocedure), chr(13), ''); last := r.fn; END IF;
    n := (length(cur) - length(replace(cur, r.old, ''))) / length(r.old);
    IF n <> 1 THEN RAISE EXCEPTION 'rollback DBL-0379: % is not the expected version (% places)', r.fn, n; END IF;
    cur := replace(cur, r.old, r.new);
    IF r.next_fn IS DISTINCT FROM r.fn THEN EXECUTE cur; END IF;
  END LOOP;
END $do$;
DROP FUNCTION public.ai_os_dms_agent_has_work(uuid, uuid), public.ai_os_dms_lease(text, text, uuid, uuid, integer), public.ai_os_dms_release(text, text);
ALTER TABLE public.ai_os_credential_leases DROP COLUMN owner;
