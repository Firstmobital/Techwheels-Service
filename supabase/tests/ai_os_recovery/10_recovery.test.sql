\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF; END $$;
CREATE TRIGGER t_est AFTER UPDATE OF status ON public.ai_os_tasks FOR EACH ROW WHEN (NEW.input ? 'bodyshop_estimate_id') EXECUTE FUNCTION public.trg_bodyshop_ai_estimate_task();
CREATE TRIGGER t_jc AFTER UPDATE OF status ON public.ai_os_tasks FOR EACH ROW WHEN (NEW.input->>'subject' LIKE 'pv-jc:%') EXECUTE FUNCTION public.trg_ai_os_pv_job_card_done();
INSERT INTO public.ai_os_tasks (id, agent_id, status) VALUES ('00000000-0000-4000-b000-000000000001', 'e7a0c0de-0310-4000-a000-000000000001', 'running');
INSERT INTO public.ai_os_tasks (id, agent_id) VALUES ('00000000-0000-4000-b000-000000000002', 'e7a0c0de-0329-4000-a000-000000000001'), ('00000000-0000-4000-b000-000000000003', 'e7a0c0de-0330-4000-a000-000000000001'),
  ('00000000-0000-4000-b000-000000000004', '00000000-0000-4000-a000-000000000001'), ('00000000-0000-4000-b000-000000000005', '00000000-0000-4000-a000-000000000001');
CREATE TEMP TABLE got AS SELECT right(id::text, 1) n FROM public.ai_os_runner_claim_tasks('r', '{agent_host}', 10, 'h');
SELECT pg_temp.ok((SELECT string_agg(n, '' ORDER BY n) FROM got) = '345', 'EV login in use: only the EV estimate waits; no login = no waiting');
UPDATE public.ai_os_tasks SET status = 'completed' WHERE right(id::text, 1) = '1';
SELECT pg_temp.ok((SELECT right(id::text, 1) FROM public.ai_os_runner_claim_tasks('r', '{agent_host}', 10, 'h')) = '2', 'login free: the EV estimate starts');

INSERT INTO public.ai_os_tasks (id, status, input) VALUES ('00000000-0000-4000-b000-000000000009', 'running', '{"bodyshop_estimate_id":1}');
INSERT INTO public.bodyshop_ai_estimates (task_id, status) VALUES ('00000000-0000-4000-b000-000000000009', 'working');
DO $$ BEGIN
  FOR i IN 1..3 LOOP
    UPDATE public.ai_os_tasks SET status = 'failed', error = 'Timed out after 3000s.' WHERE right(id::text, 1) = '9';
    PERFORM pg_temp.ok((SELECT status = 'queued' AND not_before > now() FROM public.ai_os_tasks WHERE right(id::text, 1) = '9'), 'starts again ' || i);
    UPDATE public.ai_os_tasks SET status = 'running' WHERE right(id::text, 1) = '9';
  END LOOP;
  UPDATE public.ai_os_tasks SET status = 'failed', error = 'Timed out after 3000s.' WHERE right(id::text, 1) = '9';
END $$;
SELECT pg_temp.ok((SELECT status FROM public.ai_os_tasks WHERE right(id::text, 1) = '9') = 'failed' AND (SELECT status FROM public.bodyshop_ai_estimates) = 'needs_staff', 'not without end: then staff are told');

SELECT pg_temp.ok(public.ai_os_job_card_login_contention('Session Warning Message — You have initiated a Siebel session') AND NOT public.ai_os_job_card_login_contention('older open SR, KM mismatch'), 'session warning = login in use');
UPDATE public.ai_os_tasks SET input = '{"subject":"pv-jc:1"}', status = 'completed' WHERE right(id::text, 1) = '4';
SELECT pg_temp.ok((SELECT action FROM public.said) = 'pv_job_card.needs_person', 'staff get the note');
ROLLBACK;
\o
\echo 'ok  10 one DMS login at a time, recovery with an end'
