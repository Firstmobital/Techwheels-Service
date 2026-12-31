-- DBL-0350: provider-independent recovery — wake scheduled retries after provider switch,
-- clear stale agent errors, avoid duplicate job-card rows on provider-limit failures,
-- re-queue bodyshop estimate rows, wake agents when a provider account signs in again.
-- Rollback: supabase/sql_checks/rollback/ai_os_provider_recovery_rollback_DBL_0350.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_wake_tasks_after_provider_change(p_agent uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_q int := 0; v_f int := 0; v_id uuid; v_n int;
BEGIN
  -- Scheduled follow-ups (no error on row) after a provider-limit failure on the same car.
  UPDATE public.ai_os_tasks t
     SET not_before = NULL, runner_id = NULL
   WHERE t.agent_id = p_agent
     AND t.status = 'queued'
     AND t.not_before IS NOT NULL AND t.not_before > now()
     AND (
       public.ai_os_error_is_provider_limit(t.error)
       OR EXISTS (
         SELECT 1 FROM public.ai_os_tasks f
          WHERE f.agent_id = p_agent
            AND f.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND f.status = 'failed'
            AND public.ai_os_error_is_provider_limit(f.error))
     );
  GET DIAGNOSTICS v_q = ROW_COUNT;

  -- Open bodyshop estimates stuck on needs_staff because the task hit a provider limit.
  UPDATE public.bodyshop_ai_estimates e
     SET status = 'queued', staff_reason = NULL, updated_at = now()
    FROM public.ai_os_tasks t
   WHERE e.task_id = t.id AND t.agent_id = p_agent AND t.status = 'failed'
     AND public.ai_os_error_is_provider_limit(t.error)
     AND e.status = 'needs_staff';

  FOR v_id IN
    SELECT DISTINCT ON (t.input->>'subject') t.id
      FROM public.ai_os_tasks t
     WHERE t.agent_id = p_agent
       AND t.status = 'failed'
       AND public.ai_os_error_is_provider_limit(t.error)
       AND NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks o
          WHERE o.agent_id = p_agent
            AND o.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND o.status NOT IN ('completed', 'failed', 'cancelled'))
     ORDER BY t.input->>'subject', t.finished_at DESC NULLS LAST
     LIMIT 50
  LOOP
    UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
           claimed_at = NULL, finished_at = NULL, output = NULL, not_before = NULL
     WHERE id = v_id AND status = 'failed';
    IF FOUND THEN
      v_f := v_f + 1;
      PERFORM public.ai_os_log('system', 'task.retried', 'task', v_id::text, 'Re-queued after provider change', '{}'::jsonb, p_agent);
    END IF;
  END LOOP;

  UPDATE public.ai_os_tasks f
     SET status = 'cancelled', finished_at = now(),
         error = 'Superseded: an open recovery task exists for this car after provider change'
   WHERE f.agent_id = p_agent AND f.status = 'failed'
     AND public.ai_os_error_is_provider_limit(f.error)
     AND EXISTS (
       SELECT 1 FROM public.ai_os_tasks o
        WHERE o.agent_id = p_agent
          AND o.input->>'subject' IS NOT DISTINCT FROM f.input->>'subject'
          AND o.status IN ('queued', 'running'));
  GET DIAGNOSTICS v_n = ROW_COUNT;

  IF v_q > 0 OR v_f > 0 OR v_n > 0 THEN
    PERFORM public.ai_os_log('system', 'agent.provider_wake', 'agent', p_agent::text,
      format('Provider or account changed: %s queued task(s) ready now, %s failed task(s) re-queued, %s duplicate failure(s) cancelled',
        v_q, v_f, v_n),
      jsonb_build_object('queued_woken', v_q, 'failed_retried', v_f, 'failed_superseded', v_n), p_agent);
    BEGIN PERFORM public.ai_os_kick_runner('provider', true); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;

  UPDATE public.ai_control_agent_registry a
     SET status = 'idle', status_detail = NULL
   WHERE a.id = p_agent
     AND a.status IN ('error', 'waiting')
     AND (
       public.ai_os_error_is_provider_limit(a.status_detail)
       OR v_q > 0 OR v_f > 0
       OR NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks t
          WHERE t.agent_id = p_agent AND t.status = 'failed'
            AND NOT public.ai_os_error_is_provider_limit(t.error)));

  RETURN jsonb_build_object('queued_woken', v_q, 'failed_retried', v_f, 'failed_superseded', v_n);
END $function$;

CREATE OR REPLACE FUNCTION public.trg_ai_os_provider_account_wake()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_agent uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = 'signed_in' AND OLD.status IS DISTINCT FROM NEW.status THEN
    FOR v_agent IN
      SELECT id FROM public.ai_control_agent_registry
       WHERE provider_account_id = NEW.id AND NOT archived
    LOOP
      PERFORM public.ai_os_wake_tasks_after_provider_change(v_agent);
    END LOOP;
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_os_provider_account_wake() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ai_os_provider_account_wake ON public.ai_os_provider_accounts;
CREATE TRIGGER ai_os_provider_account_wake
  AFTER UPDATE OF status ON public.ai_os_provider_accounts
  FOR EACH ROW EXECUTE FUNCTION public.trg_ai_os_provider_account_wake();

-- Provider-limit failures re-queue on the same task row (no second queued row for the same car).
CREATE OR REPLACE FUNCTION public.trg_ai_os_ev_job_card_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  o text := coalesce(NEW.output, ''); v_id bigint := (NEW.input->>'reception_entry_id')::bigint;
  v_res text := upper(btrim(coalesce(substring(o from '(?n)^RESULT:[ \t]*(.*)$'), '')));
  v_jc text := upper(btrim(coalesce(substring(o from '(?n)^JC:[ \t]*(.*)$'), '')));
  v_reg text := upper(regexp_replace(coalesce(substring(o from '(?n)^REG:[ \t]*(.*)$'), ''), '[^A-Za-z0-9]', '', 'g'));
  v_ch text := upper(btrim(coalesce(substring(o from '(?n)^CHASSIS:[ \t]*(.*)$'), '')));
  v_reason text := btrim(coalesce(substring(o from '(?n)^REASON:[ \t]*(.*)$'), ''));
  v_clicked boolean; v_jc_clicked boolean; v_n int; v_action text; v_msg text;
  v_first timestamptz; v_checks int; v_next timestamptz;
BEGIN
  SELECT count(*) > 0, coalesce(bool_or(l.kind = 'job_card'), false) INTO v_clicked, v_jc_clicked
    FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
  IF NEW.status = 'completed' AND v_res IN ('OPENED', 'EXISTS') AND v_jc ~ '^JC-MBTPLT-JP2-\d{4}-\d{6}$'
     AND v_reg = NEW.input->>'reg' AND v_ch = NEW.input->>'chassis' AND (v_res = 'EXISTS' OR v_jc_clicked) THEN
    IF EXISTS (SELECT 1 FROM public.service_reception_entries x WHERE upper(btrim(x.jc_number)) = v_jc AND x.id <> v_id) THEN
      v_action := 'ev_job_card.needs_person'; v_msg := v_jc || ' is already on another Reception entry';
    ELSE
      UPDATE public.service_reception_entries SET jc_number = v_jc
       WHERE id = v_id AND nullif(btrim(jc_number), '') IS NULL
         AND upper(regexp_replace(reg_number, '[^A-Za-z0-9]', '', 'g')) = NEW.input->>'reg';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_action := CASE WHEN v_n = 1 THEN 'ev_job_card.saved' ELSE 'ev_job_card.needs_person' END;
      v_msg := v_jc || CASE WHEN v_n = 1 THEN ' saved on Reception' ELSE ' not saved: the Reception entry was changed meanwhile' END;
    END IF;
  ELSIF NEW.status = 'completed' AND v_res = 'WAITING' AND NOT v_clicked THEN
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_ev_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'ev_job_card.blocked' ELSE 'ev_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
  ELSIF NEW.status = 'failed' AND NOT v_clicked THEN
    IF public.ai_os_error_is_provider_limit(NEW.error) THEN
      UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
             claimed_at = NULL, finished_at = NULL, output = NULL,
             not_before = public.ai_os_provider_limit_retry_at(NEW.error)
       WHERE id = NEW.id;
      v_action := 'ev_job_card.retry';
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: queued on same task (provider limit)';
    ELSE
      v_msg := public.ai_os_ev_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');
      v_action := CASE WHEN v_msg = 'queued' THEN 'ev_job_card.retry' ELSE 'ev_job_card.needs_person' END;
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: ' || v_msg;
    END IF;
  ELSE
    v_action := 'ev_job_card.needs_person';
    v_msg := CASE WHEN v_clicked THEN 'New SR or New Job Card was clicked, check DMS first. ' ELSE '' END
             || coalesce(nullif(v_reason, ''), NEW.error, 'the report did not prove a job card number');
  END IF;
  PERFORM public.ai_os_log('system', v_action, 'reception_entry', v_id::text, (NEW.input->>'reg') || ': ' || v_msg,
                           jsonb_build_object('task_id', NEW.id, 'result', v_res), NEW.agent_id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_ev_job_card_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_job_card_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  o text := coalesce(NEW.output, ''); v_id bigint := (NEW.input->>'reception_entry_id')::bigint;
  v_res text := upper(btrim(coalesce(substring(o from '(?n)^RESULT:[ \t]*(.*)$'), '')));
  v_jc text := upper(btrim(coalesce(substring(o from '(?n)^JC:[ \t]*(.*)$'), '')));
  v_reg text := upper(regexp_replace(coalesce(substring(o from '(?n)^REG:[ \t]*(.*)$'), ''), '[^A-Za-z0-9]', '', 'g'));
  v_ch text := upper(btrim(coalesce(substring(o from '(?n)^CHASSIS:[ \t]*(.*)$'), '')));
  v_reason text := btrim(coalesce(substring(o from '(?n)^REASON:[ \t]*(.*)$'), ''));
  v_clicked boolean; v_jc_clicked boolean; v_n int; v_action text; v_msg text;
  v_first timestamptz; v_checks int; v_next timestamptz;
BEGIN
  SELECT count(*) > 0, coalesce(bool_or(l.kind = 'job_card'), false) INTO v_clicked, v_jc_clicked
    FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
  IF NEW.status = 'completed' AND v_res IN ('OPENED', 'EXISTS') AND v_jc ~ '^JC-MBTPLT-JP1-\d{4}-\d{6}$'
     AND v_reg = NEW.input->>'reg' AND v_ch = NEW.input->>'chassis' AND (v_res = 'EXISTS' OR v_jc_clicked) THEN
    IF EXISTS (SELECT 1 FROM public.service_reception_entries x WHERE upper(btrim(x.jc_number)) = v_jc AND x.id <> v_id) THEN
      v_action := 'pv_job_card.needs_person'; v_msg := v_jc || ' is already on another Reception entry';
    ELSE
      UPDATE public.service_reception_entries SET jc_number = v_jc
       WHERE id = v_id AND nullif(btrim(jc_number), '') IS NULL
         AND upper(regexp_replace(reg_number, '[^A-Za-z0-9]', '', 'g')) = NEW.input->>'reg';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_action := CASE WHEN v_n = 1 THEN 'pv_job_card.saved' ELSE 'pv_job_card.needs_person' END;
      v_msg := v_jc || CASE WHEN v_n = 1 THEN ' saved on Reception' ELSE ' not saved: the Reception entry was changed meanwhile' END;
    END IF;
  ELSIF NEW.status = 'completed' AND v_res = 'WAITING' AND NOT v_clicked THEN
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.blocked' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
  ELSIF NEW.status = 'failed' AND NOT v_clicked THEN
    IF public.ai_os_error_is_provider_limit(NEW.error) THEN
      UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
             claimed_at = NULL, finished_at = NULL, output = NULL,
             not_before = public.ai_os_provider_limit_retry_at(NEW.error)
       WHERE id = NEW.id;
      v_action := 'pv_job_card.retry';
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: queued on same task (provider limit)';
    ELSE
      v_msg := public.ai_os_pv_job_card_queue(v_id, public.ai_os_provider_limit_retry_at(NEW.error), NEW.input->'wait');
      v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.retry' ELSE 'pv_job_card.needs_person' END;
      v_msg := left(coalesce(NEW.error, ''), 250) || ' / next: ' || v_msg;
    END IF;
  ELSE
    v_action := 'pv_job_card.needs_person';
    v_msg := CASE WHEN v_clicked THEN 'New SR or New Job Card was clicked, check DMS first. ' ELSE '' END
             || coalesce(nullif(v_reason, ''), NEW.error, 'the report did not prove a job card number');
  END IF;
  PERFORM public.ai_os_log('system', v_action, 'reception_entry', v_id::text, (NEW.input->>'reg') || ': ' || v_msg,
                           jsonb_build_object('task_id', NEW.id, 'result', v_res), NEW.agent_id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_pv_job_card_done (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

-- Migrate service employees to the shared Cursor account and recover outstanding reception work.
DO $recover$
DECLARE
  c_cursor uuid := '871e80c1-1b8d-4e5a-be30-7b91cb34e967';
  a uuid;
BEGIN
  FOREACH a IN ARRAY ARRAY[
    'e7a0c0de-0310-4000-a000-000000000001'::uuid,
    'e7a0c0de-0322-4000-a000-000000000001'::uuid,
    'e7a0c0de-0329-4000-a000-000000000001'::uuid,
    'e7a0c0de-0330-4000-a000-000000000001'::uuid
  ] LOOP
    UPDATE public.ai_control_agent_registry
       SET provider = 'Cursor',
           provider_account_id = c_cursor,
           execution_environment = 'agent_host'
     WHERE id = a AND (provider IS DISTINCT FROM 'Cursor' OR provider_account_id IS DISTINCT FROM c_cursor);
    PERFORM public.ai_os_wake_tasks_after_provider_change(a);
  END LOOP;

  PERFORM public.ai_os_pv_job_card_queue(16257, now(), NULL);
  PERFORM public.ai_os_ev_job_card_queue(16369, now(), NULL);
  BEGIN PERFORM public.ai_os_kick_runner('recovery', true); EXCEPTION WHEN OTHERS THEN NULL; END;
END $recover$;

COMMIT;