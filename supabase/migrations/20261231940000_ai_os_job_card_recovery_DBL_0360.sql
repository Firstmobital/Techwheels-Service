-- DBL-0360: job-card recovery — unsaved DMS drafts are not "clicked"; infra empty-CLI can re-queue once fixed.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_unsaved_draft(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'discarded unsaved|no SR or job card exists|no SR or job card was|SR was never saved|not offered in the SR Service Type picklist|was not saved\.? No job card';
$$;

CREATE OR REPLACE FUNCTION public.trg_ai_job_card_note()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_kind text := split_part(NEW.action, '.', 2);
  v_msg text := regexp_replace(coalesce(NEW.summary, ''), '^[A-Za-z0-9]+: ', '');
  v_code text;
BEGIN
  IF v_kind = 'saved' THEN
    DELETE FROM public.ai_job_card_blocks WHERE reception_entry_id = NEW.entity_id::bigint;
    RETURN NULL;
  END IF;
  IF public.ai_os_job_card_unsaved_draft(v_msg) THEN
    v_code := 'dms';
  ELSE
    v_code := CASE
      WHEN v_msg ~* 'already clicked|was clicked' THEN 'clicked'
      WHEN v_msg ~* 'KM reading is missing' THEN 'km'
      WHEN v_msg ~* 'model is missing' THEN 'model'
      WHEN v_msg ~* 'chassis number is not known' THEN 'chassis'
      WHEN v_msg ~* 'employee is paused' THEN 'paused'
      WHEN v_msg ~* 'by hand|no DMS login' THEN 'hand'
      WHEN v_kind = 'blocked' AND v_msg ~* 'no gate SR yet' THEN 'gate_wait'
      WHEN v_kind = 'blocked' AND v_msg ~* 'session warning|another .*session|active session' THEN 'session'
      WHEN v_kind = 'blocked' THEN 'dms'
      ELSE 'check' END;
  END IF;
  v_msg := regexp_replace(regexp_replace(v_msg, '^job card not started, ', ''), ' / next(:| check) .*$', '');
  v_msg := regexp_replace(btrim(v_msg), '\.+$', '');
  PERFORM public.ai_job_card_block(NEW.entity_id::bigint, upper(left(NEW.action, 2)), v_code, upper(left(v_msg, 1)) || substr(v_msg, 2));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_job_card_note (%): %', NEW.entity_id, sqlerrm;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.ai_os_recover_infra_failed_tasks(p_limit integer DEFAULT 50)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_n int := 0; v_id uuid;
BEGIN
  FOR v_id IN
    SELECT DISTINCT ON (t.agent_id, t.input->>'subject') t.id
      FROM public.ai_os_tasks t
     WHERE t.status = 'failed'
       AND public.ai_os_error_is_empty_cli(t.error)
       AND t.agent_id IN (
         'e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001',
         'e7a0c0de-0329-4000-a000-000000000001', 'e7a0c0de-0330-4000-a000-000000000001')
       AND public.ai_os_subject_empty_cli_failures(t.agent_id, t.input->>'subject') < 2
       AND NOT EXISTS (
         SELECT 1 FROM public.ai_os_tasks o
          WHERE o.agent_id = t.agent_id AND o.input->>'subject' IS NOT DISTINCT FROM t.input->>'subject'
            AND o.status IN ('queued', 'running'))
     ORDER BY t.agent_id, t.input->>'subject', t.finished_at DESC NULLS LAST
     LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
  LOOP
    UPDATE public.ai_os_tasks SET status = 'queued', error = NULL, attempts = 0, state = NULL, runner_id = NULL,
           claimed_at = NULL, finished_at = NULL, output = NULL, not_before = NULL
     WHERE id = v_id AND status = 'failed';
    IF FOUND THEN
      v_n := v_n + 1;
      PERFORM public.ai_os_log('system', 'task.retried', 'task', v_id::text, 'Re-queued after infra recovery (DBL-0360)', '{}'::jsonb);
    END IF;
  END LOOP;
  IF v_n > 0 THEN
    BEGIN PERFORM public.ai_os_kick_runner('infra-recover', true); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN v_n;
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_recover_infra_failed_tasks(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_os_recover_infra_failed_tasks(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.ai_os_retry_failed_tasks(p_agent uuid DEFAULT NULL, p_provider_limit_only boolean DEFAULT true, p_limit integer DEFAULT 50)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_n int := 0; v_id uuid;
BEGIN
  IF NOT public.ai_os_allowed('edit') THEN RAISE EXCEPTION 'Access denied' USING errcode = '42501'; END IF;
  IF p_limit < 1 OR p_limit > 200 THEN RAISE EXCEPTION 'limit must be 1..200'; END IF;
  FOR v_id IN
    SELECT t.id FROM public.ai_os_tasks t
     WHERE t.status IN ('failed', 'cancelled')
       AND (p_agent IS NULL OR t.agent_id = p_agent)
       AND (
         (p_provider_limit_only AND public.ai_os_error_is_provider_limit(t.error))
         OR (NOT p_provider_limit_only AND (
           public.ai_os_error_is_provider_limit(t.error)
           OR public.ai_os_error_is_empty_cli(t.error)
           OR coalesce(t.error, '') ~* 'timed out')))
     ORDER BY t.finished_at DESC NULLS LAST
     LIMIT p_limit
  LOOP
    PERFORM public.ai_os_retry_task(v_id);
    v_n := v_n + 1;
  END LOOP;
  IF v_n > 0 THEN
    PERFORM public.ai_os_log('human', 'task.retried_bulk', 'agent', coalesce(p_agent::text, 'all'),
      format('Re-queued %s task(s)%s', v_n, CASE WHEN p_provider_limit_only THEN ' after provider limit' ELSE ' (infra/limit)' END), '{}'::jsonb);
    BEGIN PERFORM public.ai_os_kick_runner('retry-bulk', true); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN v_n;
END $function$;

-- Patch PV/EV job-card done: unsaved drafts clear the click ledger and surface as dms blocks (Fixed, check now).
DO $patch$
DECLARE d text; fn text; v_ins text;
BEGIN
  v_ins := $i$
  ELSIF NEW.status = 'completed' AND public.ai_os_job_card_unsaved_draft(o) THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'Unsaved DMS draft (DBL-0360)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(regexp_replace(o, E'[\n\r]+', ' ', 'g'), 450);
$i$;
  FOREACH fn IN ARRAY ARRAY['public.trg_ai_os_ev_job_card_done()', 'public.trg_ai_os_pv_job_card_done()'] LOOP
    d := pg_get_functiondef(fn::regprocedure);
    IF strpos(d, 'ai_os_job_card_unsaved_draft') > 0 THEN CONTINUE; END IF;
    IF strpos(d, 'ELSIF NEW.status = ''failed'' AND NOT v_clicked') = 0 THEN
      RAISE EXCEPTION 'job_card_done patch anchor missing in %', d;
    END IF;
    d := replace(d, 'ELSIF NEW.status = ''failed'' AND NOT v_clicked', v_ins || E'\n  ELSIF NEW.status = ''failed'' AND NOT v_clicked');
    EXECUTE d;
  END LOOP;
END $patch$;

-- Reconcile stranded clicked blocks where DMS has no saved SR/JC.
UPDATE public.ai_job_card_blocks b
   SET code = 'dms', updated_at = now()
 WHERE b.code = 'clicked' AND public.ai_os_job_card_unsaved_draft(b.reason);

UPDATE public.ai_os_txn_ledger l
   SET status = 'cleared', cleared_reason = 'Unsaved DMS draft reconciled (DBL-0360)', updated_at = now()
 WHERE l.status <> 'cleared'
   AND EXISTS (
     SELECT 1 FROM public.service_reception_entries e
      WHERE nullif(btrim(e.jc_number), '') IS NULL
        AND lower(l.subject) IN ('pv-jc:' || e.id::text, 'ev-jc:' || e.id::text)
        AND EXISTS (SELECT 1 FROM public.ai_job_card_blocks b
                     WHERE b.reception_entry_id = e.id AND public.ai_os_job_card_unsaved_draft(b.reason)));

DO $reconcile$ DECLARE r record; v text; BEGIN
  PERFORM public.ai_os_recover_infra_failed_tasks(50);
  FOR r IN
    SELECT e.id FROM public.service_reception_entries e
     WHERE nullif(btrim(e.jc_number), '') IS NULL AND lower(btrim(e.service_type)) = 'accident'
       AND e.created_at > now() - interval '15 days'
       AND EXISTS (SELECT 1 FROM public.ai_job_card_blocks b WHERE b.reception_entry_id = e.id)
  LOOP
    v := public.ai_os_pv_job_card_queue(r.id, now(), NULL);
    IF v IN ('queued', 'already_queued') THEN CONTINUE; END IF;
    PERFORM public.ai_os_ev_job_card_queue(r.id, now(), NULL);
  END LOOP;
  PERFORM public.ai_os_kick_runner('job-card-reconcile', true);
END $reconcile$;

COMMIT;