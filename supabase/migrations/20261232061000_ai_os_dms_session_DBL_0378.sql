-- DBL-0378: one owner per Siebel (Tata DMS) login, for every AI employee and every AI provider.
-- 1. A login is reserved by one DMS session (owner), not by an employee, and is kept while the session is used.
-- 2. A runner takes a task only when no other task is running with the same DMS login; the next one then continues in
--    the same signed-in session (agent-server/src/dmsSession.js).
-- 3. The job card employees log "needs person" under its real name again (the name had been damaged by DBL-0360/0361).
-- Safe with the server version before this change. Rollback: supabase/sql_checks/rollback/ai_os_dms_session_rollback_DBL_0378.sql
ALTER TABLE public.ai_os_credential_leases ADD COLUMN IF NOT EXISTS owner text;
COMMENT ON COLUMN public.ai_os_credential_leases.owner IS 'The DMS session that holds this login (DBL-0378). Empty: a lease of one employee for another portal.';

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

-- The Siebel login an employee works with; NULL for everyone else.
CREATE OR REPLACE FUNCTION public.ai_os_dms_login(p_access jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE WHEN p_access->'browser'->>'start_url' ~* '/siebel/app/'
    THEN coalesce(nullif(p_access->'browser'->'login'->>'credential', ''), p_access->'browser'->'credentials'->>0) END;
$$;

-- Is another task for this login due now, or already taken by a runner?
CREATE OR REPLACE FUNCTION public.ai_os_dms_login_has_work(p_name text, p_except uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ai_os_tasks t JOIN public.ai_control_agent_registry a ON a.id = t.agent_id
     WHERE public.ai_os_dms_login(a.access) = p_name AND t.id IS DISTINCT FROM p_except AND NOT a.archived
       AND (t.status = 'running' OR (t.status = 'queued' AND a.status <> 'paused' AND (t.not_before IS NULL OR t.not_before <= now()))));
$$;

REVOKE ALL ON FUNCTION public.ai_os_dms_lease(text, text, uuid, uuid, integer), public.ai_os_dms_release(text, text),
  public.ai_os_dms_login(jsonb), public.ai_os_dms_login_has_work(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_dms_lease(text, text, uuid, uuid, integer), public.ai_os_dms_release(text, text),
  public.ai_os_dms_login(jsonb), public.ai_os_dms_login_has_work(text, uuid) TO service_role;

-- Edits the live functions in place and stops if one is not the expected version.
DO $do$
DECLARE r record; v text; n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.ai_os_runner_claim_tasks(text,text[],integer,text)',
     $a$      and a.execution_environment = any(p_environments)
$a$, $b$      and a.execution_environment = any(p_environments)
      and (public.ai_os_dms_login(a.access) is null or not exists (
        select 1 from public.ai_os_tasks r join public.ai_control_agent_registry ra on ra.id = r.agent_id
         where r.status = 'running' and public.ai_os_dms_login(ra.access) = public.ai_os_dms_login(a.access)))
$b$),
    -- An employee's own older lease must not walk over a session that is in use.
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)',
     'where l.agent_id = excluded.agent_id or l.expires_at < now();', 'where (l.agent_id = excluded.agent_id and l.owner is null) or l.expires_at < now();'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)',
     'task_id = excluded.task_id, expires_at', 'task_id = excluded.task_id, owner = null, expires_at'),
    ('public.ai_os_credential_lease(text,uuid,uuid,integer)',
     'select l.agent_id = p_agent_id, l.agent_id', 'select l.agent_id = p_agent_id and l.owner is null, l.agent_id'),
    ('public.ai_os_credential_release(text,uuid)', 'AND agent_id = p_agent_id;', 'AND agent_id = p_agent_id AND owner IS NULL;'),
    ('public.trg_ai_os_ev_job_card_done()', $a$'$a$ || chr(1) || $a$_job_card.needs_person'$a$, $b$'ev_job_card.needs_person'$b$),
    ('public.trg_ai_os_pv_job_card_done()', $a$'$a$ || chr(1) || $a$_job_card.needs_person'$a$, $b$'pv_job_card.needs_person'$b$)
  ) AS x(fn, old, new) LOOP
    v := replace(pg_get_functiondef(r.fn::regprocedure), chr(13), '');
    n := (length(v) - length(replace(v, r.old, ''))) / length(r.old);
    IF n <> 1 THEN RAISE EXCEPTION 'DBL-0378: % is not the expected version (% places)', r.fn, n; END IF;
    EXECUTE replace(v, r.old, r.new);
  END LOOP;
END $do$;

UPDATE public.ai_os_activity SET action = CASE WHEN actor_agent = 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev' ELSE 'pv' END || '_job_card.needs_person'
 WHERE action = chr(1) || '_job_card.needs_person';
