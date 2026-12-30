-- DBL-0347: provider quota / rate-limit failures are transient — do not count as real job-card tries; retry at reset time.
-- Rollback: supabase/sql_checks/rollback/ai_os_provider_limit_retry_rollback_DBL_0347.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_error_is_provider_limit(p_error text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_error, '') ~* 'weekly limit|rate limit|too many requests|overloaded|usage limit|quota exceeded|you''ve hit your';
$$;
REVOKE ALL ON FUNCTION public.ai_os_error_is_provider_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_error_is_provider_limit(text) TO service_role;

-- Next run time parsed from messages like "resets 12pm (UTC)"; otherwise sensible defaults.
CREATE OR REPLACE FUNCTION public.ai_os_provider_limit_retry_at(p_error text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_m text[]; v_h int; v_min int; v_ampm text; v_tz text; v_at timestamptz;
BEGIN
  IF NOT public.ai_os_error_is_provider_limit(p_error) THEN RETURN now() + interval '15 minutes'; END IF;
  v_m := regexp_match(coalesce(p_error, ''), 'resets?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*\(?(UTC|IST)\)?', 'i');
  IF v_m IS NULL THEN
    RETURN now() + CASE WHEN coalesce(p_error, '') ~* 'weekly limit' THEN interval '24 hours' ELSE interval '30 minutes' END;
  END IF;
  v_h := v_m[1]::int; v_min := coalesce(nullif(v_m[2], ''), '0')::int;
  v_ampm := lower(coalesce(v_m[3], '')); v_tz := upper(coalesce(v_m[4], 'UTC'));
  IF v_ampm = 'pm' AND v_h < 12 THEN v_h := v_h + 12; END IF;
  IF v_ampm = 'am' AND v_h = 12 THEN v_h := 0; END IF;
  IF v_tz = 'IST' THEN
    v_at := ((now() AT TIME ZONE 'Asia/Kolkata')::date + make_time(v_h, v_min, 0)) AT TIME ZONE 'Asia/Kolkata';
  ELSE
    v_at := (date_trunc('day', now() AT TIME ZONE 'UTC') + make_time(v_h, v_min, 0)) AT TIME ZONE 'UTC';
  END IF;
  IF v_at <= now() THEN v_at := v_at + interval '1 day'; END IF;
  RETURN v_at + interval '2 minutes';
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_provider_limit_retry_at(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_provider_limit_retry_at(text) TO service_role;

-- Re-queue failed / cancelled tasks (optionally only provider-limit failures).
CREATE OR REPLACE FUNCTION public.ai_os_retry_failed_tasks(p_agent uuid DEFAULT NULL, p_provider_limit_only boolean DEFAULT true, p_limit integer DEFAULT 50)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_n int := 0; v_id uuid;
BEGIN
  IF NOT public.ai_os_allowed('edit') THEN RAISE EXCEPTION 'Access denied' USING errcode = '42501'; END IF;
  IF p_limit < 1 OR p_limit > 200 THEN RAISE EXCEPTION 'limit must be 1..200'; END IF;
  FOR v_id IN
    SELECT t.id FROM public.ai_os_tasks t
     WHERE t.status IN ('failed', 'cancelled')
       AND coalesce(t.input->>'live', 'false') <> 'true'
       AND (p_agent IS NULL OR t.agent_id = p_agent)
       AND (NOT p_provider_limit_only OR public.ai_os_error_is_provider_limit(t.error))
     ORDER BY t.finished_at DESC NULLS LAST
     LIMIT p_limit
  LOOP
    PERFORM public.ai_os_retry_task(v_id);
    v_n := v_n + 1;
  END LOOP;
  IF v_n > 0 THEN
    PERFORM public.ai_os_log('human', 'task.retried_bulk', 'agent', coalesce(p_agent::text, 'all'),
      format('Re-queued %s task(s)%s', v_n, CASE WHEN p_provider_limit_only THEN ' after provider limit' ELSE '' END), '{}'::jsonb);
  END IF;
  RETURN v_n;
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_retry_failed_tasks(uuid, boolean, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_os_retry_failed_tasks(uuid, boolean, integer) TO authenticated;

DO $patch$
DECLARE r text[]; d text; v_old text; v_new text;
BEGIN
  v_old := $o$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
            AND t.status IN ('completed', 'failed') AND coalesce(t.output, '') !~ '(?n)^RESULT:[ \t]*WAITING') >= 3 THEN 'tried 3 times: open it by hand'$o$;
  v_new := $n$WHEN (SELECT count(*) FROM public.ai_os_tasks t WHERE t.agent_id = c_agent AND t.input->>'subject' = v_subject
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

  v_old := $o$v_msg := public.ai_os_pv_job_card_queue(v_id, now() + interval '15 minutes', NEW.input->'wait');$o$;
  v_new := $n$v_msg := public.ai_os_pv_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');$n$;
  d := pg_get_functiondef('public.trg_ai_os_pv_job_card_done()'::regprocedure);
  IF strpos(d, v_new) = 0 THEN
    IF (length(d) - length(replace(d, v_old, ''))) / length(v_old) <> 1 THEN RAISE EXCEPTION 'trg_ai_os_pv_job_card_done is not the expected version'; END IF;
    EXECUTE replace(d, v_old, v_new);
  END IF;

  v_old := $o$v_msg := public.ai_os_ev_job_card_queue(v_id, now() + interval '15 minutes', NEW.input->'wait');$o$;
  v_new := $n$v_msg := public.ai_os_ev_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');$n$;
  d := pg_get_functiondef('public.trg_ai_os_ev_job_card_done()'::regprocedure);
  IF strpos(d, v_new) = 0 THEN
    IF (length(d) - length(replace(d, v_old, ''))) / length(v_old) <> 1 THEN RAISE EXCEPTION 'trg_ai_os_ev_job_card_done is not the expected version'; END IF;
    EXECUTE replace(d, v_old, v_new);
  END IF;
END $patch$;

COMMIT;