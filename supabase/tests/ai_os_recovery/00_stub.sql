-- Local-only stand-ins for DBL-0378 (functions copied from production, 31 Dec 2026, shortened where marked).
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE public.ai_control_agent_registry (id uuid PRIMARY KEY, access jsonb NOT NULL DEFAULT '{}', status text DEFAULT 'idle', archived boolean DEFAULT false, instructions text DEFAULT '');
CREATE TABLE public.ai_os_tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), agent_id uuid, status text DEFAULT 'queued', runner_id text, claimed_at timestamptz, started_at timestamptz, finished_at timestamptz,
  not_before timestamptz, attempts int DEFAULT 0, max_attempts int DEFAULT 3, priority int DEFAULT 5, created_at timestamptz DEFAULT clock_timestamp(), input jsonb DEFAULT '{}', output text, error text);
CREATE TABLE public.bodyshop_ai_estimates (id serial PRIMARY KEY, task_id uuid, status text, staff_reason text, updated_at timestamptz);
CREATE FUNCTION public.bodyshop_ai_estimate_alert(int, text) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION public.ai_os_estimate_task_saved_draft(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION public.ai_os_error_is_estimate_infra(p text) RETURNS boolean LANGUAGE sql AS $$ SELECT p ~* 'timed out after [0-9]+s' $$;
-- shortened: the provider account part
CREATE FUNCTION public.ai_os_runner_claim_tasks(p_runner text, p_environments text[], p_limit integer, p_host text) RETURNS SETOF ai_os_tasks LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
begin
  return query
  update public.ai_os_tasks t set status = 'running', runner_id = p_runner, claimed_at = now(), started_at = coalesce(t.started_at, now()), attempts = t.attempts + 1
  where t.id in (
    select q.id from public.ai_os_tasks q
    join public.ai_control_agent_registry a on a.id = q.agent_id
    where q.status = 'queued'
      and (q.not_before is null or q.not_before <= now())
      and not a.archived
    order by q.priority desc, q.created_at
    for update of q skip locked
    limit greatest(1, least(coalesce(p_limit, 1), 20)))
  returning t.*;
end; $function$;
CREATE TABLE public.said (action text);
DO $do$ BEGIN EXECUTE $x$CREATE FUNCTION public.trg_ai_os_pv_job_card_done() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN INSERT INTO public.said VALUES ('$x$ || chr(1) || $x$_job_card.needs_person'); RETURN NULL; END $f$ $x$; END $do$;
INSERT INTO public.ai_control_agent_registry (id, access, instructions) VALUES
 ('e7a0c0de-0310-4000-a000-000000000001', '{"browser":{"login":{"credential":"ev"}}}', ''),
 ('e7a0c0de-0329-4000-a000-000000000001', '{"browser":{"credentials":["ev"]}}', 'a If it is not finished, do the rest first and try once more. Then, only because the DMS could not be read, leave labour rates empty and say it in the note. b'),
 ('e7a0c0de-0330-4000-a000-000000000001', '{"browser":{"login":{"credential":"pv"}}}', 'a A look-up that fails because the DMS login is in use: do the other steps and try once more. If it still fails, save the draft with empty rates and say so in the note. This is never a reason for estimate_needs_staff. b'),
 ('00000000-0000-4000-a000-000000000001', '{}', '');
CREATE TABLE public.before AS SELECT id, md5(instructions) h FROM public.ai_control_agent_registry;
