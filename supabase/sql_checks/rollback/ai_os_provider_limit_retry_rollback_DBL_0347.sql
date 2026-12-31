-- Rollback DBL-0347 — restore job-card retry timing and 3-try rule without provider-limit carve-out.
BEGIN;

DO $patch$
DECLARE r text[]; d text; v_old text; v_new text;
BEGIN
  v_new := $o$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND t.status IN ('completed', 'failed') AND coalesce(t.output, '') !~ '(?n)^RESULT:[ \t]*WAITING') >= 3 THEN 'tried 3 times: open it by hand'$o$;
  v_old := $n$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND t.status IN ('completed', 'failed') AND coalesce(t.output, '') !~ '(?n)^RESULT:[ \t]*WAITING'
            AND NOT public.ai_os_error_is_provider_limit(t.error)) >= 3 THEN 'tried 3 times: open it by hand'$n$;
  FOREACH r SLICE 1 IN ARRAY ARRAY[
    ARRAY['public.ai_os_pv_job_card_queue(bigint, timestamptz, jsonb)', v_old, v_new],
    ARRAY['public.ai_os_ev_job_card_queue(bigint, timestamptz, jsonb)', v_old, v_new]
  ] LOOP
    d := pg_get_functiondef(r[1]::regprocedure);
    IF strpos(d, r[3]) > 0 THEN CONTINUE; END IF;
    IF (length(d) - length(replace(d, r[2], ''))) / length(r[2]) <> 1 THEN RAISE EXCEPTION '% is not the expected version', r[1]; END IF;
    EXECUTE replace(d, r[2], r[3]);
  END LOOP;

  v_new := $o$v_msg := public.ai_os_pv_job_card_queue(v_id, now() + interval '15 minutes', NEW.input->'wait');$o$;
  v_old := $n$v_msg := public.ai_os_pv_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');$n$;
  d := pg_get_functiondef('public.trg_ai_os_pv_job_card_done()'::regprocedure);
  IF strpos(d, v_new) = 0 AND (length(d) - length(replace(d, v_old, ''))) / length(v_old) = 1 THEN
    EXECUTE replace(d, v_old, v_new);
  END IF;

  v_new := $o$v_msg := public.ai_os_ev_job_card_queue(v_id, now() + interval '15 minutes', NEW.input->'wait');$o$;
  v_old := $n$v_msg := public.ai_os_ev_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');$n$;
  d := pg_get_functiondef('public.trg_ai_os_ev_job_card_done()'::regprocedure);
  IF strpos(d, v_new) = 0 AND (length(d) - length(replace(d, v_old, ''))) / length(v_old) = 1 THEN
    EXECUTE replace(d, v_old, v_new);
  END IF;
END $patch$;

DROP FUNCTION IF EXISTS public.ai_os_retry_failed_tasks(uuid, boolean, integer);
DROP FUNCTION IF EXISTS public.ai_os_provider_limit_retry_at(text);
DROP FUNCTION IF EXISTS public.ai_os_error_is_provider_limit(text);

COMMIT;