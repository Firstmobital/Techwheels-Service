-- DBL-0379: one owner per DMS login, for every AI employee and every AI provider (goes on from DBL-0378).
-- 1. A login is reserved by one DMS session (owner), not by an employee, and stays reserved until its sign-out is proven.
-- 2. The queue gives out one task per DMS login at a time, and first all due tasks of the employee who is signed in. So
--    they run in one session, and the login changes hands only after a proven sign-out (agent-server/src/dmsLogin.js).
-- Safe with the server version before this change. Rollback: supabase/sql_checks/rollback/ai_os_dms_login_owner_rollback_DBL_0379.sql
ALTER TABLE public.ai_os_credential_leases ADD COLUMN IF NOT EXISTS owner text;
COMMENT ON COLUMN public.ai_os_credential_leases.owner IS 'The DMS session that holds this login (DBL-0379). Empty: a lease of one employee for another portal.';

CREATE OR REPLACE FUNCTION public.ai_os_dms_lease(p_name text, p_owner text, p_agent_id uuid, p_task_id uuid, p_seconds integer DEFAULT 300)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_owner text;
BEGIN
  IF nullif(btrim(p_owner), '') IS NULL THEN RAISE EXCEPTION 'owner is required'; END IF;
  INSERT INTO public.ai_os_credential_leases AS l (name, agent_id, task_id, owner, expires_at)
  VALUES (p_name, p_agent_id, p_task_id, p_owner, now() + make_interval(secs => greatest(60, least(coalesce(p_seconds, 300), 3600))))
  ON CONFLICT (name) DO UPDATE SET agent_id = excluded.agent_id, task_id = excluded.task_id, owner = excluded.owner, expires_at = excluded.expires_at,
    acquired_at = CASE WHEN l.owner = excluded.owner THEN l.acquired_at ELSE now() END
  WHERE l.owner = excluded.owner OR l.expires_at < now()
  RETURNING l.owner INTO v_owner;
  RETURN v_owner IS NOT NULL;
END $$;

CREATE OR REPLACE FUNCTION public.ai_os_dms_release(p_name text, p_owner text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
  DELETE FROM public.ai_os_credential_leases WHERE name = p_name AND owner = p_owner;
$$;

-- Has this employee another task that is due now, or already taken by a runner?
CREATE OR REPLACE FUNCTION public.ai_os_dms_agent_has_work(p_agent_id uuid, p_except uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ai_os_tasks t JOIN public.ai_control_agent_registry a ON a.id = t.agent_id
     WHERE t.agent_id = p_agent_id AND t.id IS DISTINCT FROM p_except AND NOT a.archived
       AND (t.status = 'running' OR (t.status = 'queued' AND a.status <> 'paused' AND (t.not_before IS NULL OR t.not_before <= now()))));
$$;

REVOKE ALL ON FUNCTION public.ai_os_dms_lease(text, text, uuid, uuid, integer), public.ai_os_dms_release(text, text),
  public.ai_os_dms_agent_has_work(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_dms_lease(text, text, uuid, uuid, integer), public.ai_os_dms_release(text, text),
  public.ai_os_dms_agent_has_work(uuid, uuid) TO service_role;

-- Edits the live functions in place and stops if one is not the expected version.
DO $do$
DECLARE r record; n int; last text; cur text;
BEGIN
  FOR r IN SELECT x.fn, x.old, x.new, lead(x.fn) OVER () AS next_fn FROM (VALUES
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)', $a$    select q.id from public.ai_os_tasks q
$a$, $b$    -- DBL-0379: never two tasks of one DMS login in the same call
    select distinct on (coalesce(p.login, p.id::text)) p.id from (
    select q.id, q.priority, q.created_at, public.ai_os_dms_login(a.access) as login from public.ai_os_tasks q
$b$),
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)', $a$          and public.ai_os_dms_login(oa.access) = public.ai_os_dms_login(a.access))
$a$, $b$          and public.ai_os_dms_login(oa.access) = public.ai_os_dms_login(a.access))
      -- DBL-0379: the employee who is signed in finishes all its due tasks first
      and not exists (
        select 1 from public.ai_os_credential_leases l
        where l.name = public.ai_os_dms_login(a.access) and l.owner is not null and l.expires_at > now()
          and l.agent_id <> a.id and public.ai_os_dms_agent_has_work(l.agent_id, null))
$b$),
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)', $a$least(coalesce(p_limit, 1), 20)))
$a$, $b$least(coalesce(p_limit, 1), 20))) p
    order by coalesce(p.login, p.id::text), p.priority desc, p.created_at)
$b$),
    -- An employee's own older lease must not walk over a session that is in use.
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)',
     'where l.agent_id = excluded.agent_id or l.expires_at < now();', 'where (l.agent_id = excluded.agent_id and l.owner is null) or l.expires_at < now();'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)',
     'task_id = excluded.task_id, expires_at', 'task_id = excluded.task_id, owner = null, expires_at'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)',
     'select l.agent_id = p_agent_id, l.agent_id', 'select l.agent_id = p_agent_id and l.owner is null, l.agent_id'),
    ('public.ai_os_credential_release(text,uuid)', 'AND agent_id = p_agent_id;', 'AND agent_id = p_agent_id AND owner IS NULL;')
  ) AS x(fn, old, new) LOOP
    -- all changes of one function are put together, then written once
    IF last IS DISTINCT FROM r.fn THEN cur := replace(pg_get_functiondef(r.fn::regprocedure), chr(13), ''); last := r.fn; END IF;
    n := (length(cur) - length(replace(cur, r.old, ''))) / length(r.old);
    IF n <> 1 THEN RAISE EXCEPTION 'DBL-0379: % is not the expected version (% places)', r.fn, n; END IF;
    cur := replace(cur, r.old, r.new);
    IF r.next_fn IS DISTINCT FROM r.fn THEN EXECUTE cur; END IF;
  END LOOP;
END $do$;
