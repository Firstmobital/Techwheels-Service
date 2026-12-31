-- Regression for DBL-0347 / DBL-0348: provider-limit retries, bulk retry, provider-switch wake.
\set ON_ERROR_STOP 1

CREATE OR REPLACE FUNCTION pg_temp.check(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT coalesce(p_ok, false) THEN RAISE EXCEPTION 'assertion failed: %', p_label; END IF; END $$;

DO $body$
DECLARE
  v_agent uuid := gen_random_uuid();
  v_q uuid; v_f uuid; v_other uuid;
BEGIN
  INSERT INTO public.ai_control_agent_registry(id, name, department, provider, instructions, role, model, created_by)
  VALUES (v_agent, 'Limit test', 'Service', 'Claude Code', 'x', 'test', 'claude-sonnet-5-6', '00000000-0000-0000-0000-000000000001');

  INSERT INTO public.ai_os_tasks(id, title, instruction, kind, agent_id, status, error, not_before, input)
  VALUES (gen_random_uuid(), 'q', 'i', 'event', v_agent, 'queued',
    'Claude Code: You''ve hit your weekly limit - resets 12pm (UTC)',
    now() + interval '6 hours', '{}'::jsonb)
  RETURNING id INTO v_q;

  INSERT INTO public.ai_os_tasks(id, title, instruction, kind, agent_id, status, error, finished_at, input)
  VALUES (gen_random_uuid(), 'f', 'i', 'event', v_agent, 'failed',
    'Claude Code: rate limited', now(), '{"subject":"test-subj-1"}'::jsonb)
  RETURNING id INTO v_f;

  INSERT INTO public.ai_os_tasks(id, title, instruction, kind, agent_id, status, error, finished_at, input)
  VALUES (gen_random_uuid(), 'lim-sib', 'i', 'event', v_agent, 'failed',
    'rate limited', now(), '{"subject":"test-subj-2"}'::jsonb);

  INSERT INTO public.ai_os_tasks(id, title, instruction, kind, agent_id, status, error, not_before, input)
  VALUES (gen_random_uuid(), 'wait', 'i', 'event', v_agent, 'queued', NULL,
    now() + interval '2 hours', '{"subject":"test-subj-2"}'::jsonb)
  RETURNING id INTO v_other;

  PERFORM pg_temp.check(
    (SELECT public.ai_os_wake_tasks_after_provider_change(v_agent)->>'queued_woken')::int = 2,
    'wakes provider-limit queued tasks and follow-ups blocked by a limit failure on the same subject');

  PERFORM pg_temp.check(
    (SELECT not_before IS NULL AND error IS NULL FROM public.ai_os_tasks WHERE id = v_q),
    'cleared not_before on woken queued task');

  INSERT INTO public.ai_os_tasks(id, title, instruction, kind, agent_id, status, error, not_before, input)
  VALUES (gen_random_uuid(), 'plain-wait', 'i', 'event', v_agent, 'queued', NULL,
    now() + interval '2 hours', '{"subject":"test-subj-plain"}'::jsonb);

  PERFORM pg_temp.check(
    (SELECT not_before > now() FROM public.ai_os_tasks WHERE id = v_other),
    'wakes follow-up queued after sibling limit failure');

  PERFORM pg_temp.check(
    (SELECT not_before > now() FROM public.ai_os_tasks WHERE title = 'plain-wait'),
    'does not wake ordinary scheduled waits');

  UPDATE public.ai_control_agent_registry SET provider = 'Cursor', model = 'composer-2.5' WHERE id = v_agent;

  PERFORM pg_temp.check(
    (SELECT status = 'queued' AND attempts = 0 FROM public.ai_os_tasks WHERE id = v_f),
    'provider change trigger re-queues failed limit task');

  PERFORM pg_temp.check(
  public.ai_os_error_is_provider_limit('x weekly limit y')
    AND NOT public.ai_os_error_is_provider_limit('chassis number is not known'),
    'provider limit classifier');

  DELETE FROM public.ai_os_tasks WHERE agent_id = v_agent;
  DELETE FROM public.ai_control_agent_registry WHERE id = v_agent;
END $body$;