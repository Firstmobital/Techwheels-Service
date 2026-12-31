-- DBL-0351: job-card "3 tries" excludes transient runner/infrastructure outcomes (HOLD for tools/browser, empty CLI).
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_task_counts_as_job_card_try(p_agent uuid, p_subject text, p_status text, p_error text, p_output text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT p_status IN ('completed', 'failed')
    AND coalesce(p_output, '') !~ '(?n)^RESULT:[ \t]*WAITING'
    AND NOT public.ai_os_error_is_provider_limit(p_error)
    AND NOT (
      coalesce(p_output, '') ~ '(?n)^RESULT:[ \t]*HOLD'
      AND coalesce(p_output, '') ~* 'browser|tool|ask mode|provider limit|knowledge tools')
    AND NOT (
      p_status = 'failed'
      AND coalesce(p_error, '') ~* 'returned no result|timed out|provider limit');
$$;

DO $patch$
DECLARE r text[]; d text; v_old text; v_new text;
BEGIN
  v_old := $o$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND t.status IN ('completed', 'failed') AND coalesce(t.output, '') !~ '(?n)^RESULT:[ \t]*WAITING'
            AND NOT public.ai_os_error_is_provider_limit(t.error)) >= 3 THEN 'tried 3 times: open it by hand'$o$;
  v_new := $n$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND public.ai_os_task_counts_as_job_card_try(t.agent_id, t.input->>'subject', t.status, t.error, t.output)) >= 3
       THEN 'tried 3 times: open it by hand'$n$;
  FOREACH r SLICE 1 IN ARRAY ARRAY[
    ARRAY['public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)', v_old, v_new],
    ARRAY['public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb)', v_old, v_new]
  ] LOOP
    d := pg_get_functiondef(r[1]::regprocedure);
    IF strpos(d, r[3]) > 0 THEN CONTINUE; END IF;
    IF strpos(d, r[2]) = 0 THEN RAISE EXCEPTION '% missing expected try counter', r[1]; END IF;
    EXECUTE replace(d, r[2], r[3]);
  END LOOP;
END $patch$;

DO $kick$ BEGIN
  PERFORM public.ai_os_pv_job_card_queue(16257, now(), NULL);
  PERFORM public.ai_os_ev_job_card_queue(16369, now(), NULL);
  BEGIN PERFORM public.ai_os_kick_runner('infra-retry', true); EXCEPTION WHEN OTHERS THEN NULL; END;
END $kick$;

COMMIT;