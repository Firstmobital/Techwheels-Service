-- DBL-0374: WAITING + session/unsaved after New must clear txn ledger and re-queue.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_unsaved_draft(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'discarded.{0,80}unsaved|escape.{0,40}discarded|unsaved.{0,40}(sr|row).{0,40}discarded|no sr for this visit|cannot be used a second time|mode lov did not accept|would not accept workshop|not offered in the SR Service Type picklist|no search results|no sr or job card|sr was never saved|was not saved|discarded after|service type.{0,40}required field';
$$;

DO $patch$
DECLARE d text; v_ins text;
BEGIN
  v_ins := $i$
  ELSIF NEW.status = 'completed' AND upper(v_res) = 'WAITING' AND v_clicked
       AND coalesce(nullif(btrim(substring(o from '(?n)^SR:[ \t]*(.*)$')), ''), '') !~ '^SR-MBTPLT'
       AND (
         public.ai_os_job_card_login_contention(coalesce(v_reason, o))
         OR public.ai_os_job_card_unsaved_draft(public.ai_os_job_card_task_text(o, v_reason, NEW.error))
       ) THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'WAITING after New without saved SR (DBL-0374)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500), 'force', true)) END;
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.blocked' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'blocked'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
$i$;
  d := pg_get_functiondef('public.trg_ai_os_pv_job_card_done()'::regprocedure);
  IF strpos(d, 'WAITING after New without saved SR (DBL-0374)') > 0 THEN NULL;
  ELSIF strpos(d, E'  ELSIF NEW.status = ''completed'' AND v_res = ''WAITING'' AND NOT v_clicked') = 0 THEN
    RAISE EXCEPTION 'pv_job_card_done WAITING anchor missing';
  ELSE
    d := replace(d,
      E'  ELSIF NEW.status = ''completed'' AND v_res = ''WAITING'' AND NOT v_clicked',
      v_ins || E'\n  ELSIF NEW.status = ''completed'' AND v_res = ''WAITING'' AND NOT v_clicked');
    EXECUTE d;
  END IF;
END $patch$;

DO $rj$ BEGIN
  UPDATE public.ai_os_txn_ledger SET status = 'cleared', cleared_reason = 'RJ14 retry (DBL-0374)', updated_at = now()
   WHERE lower(subject) = 'pv-jc:16338' AND status <> 'cleared';
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '2 minutes', jsonb_build_object('force', true, 'reason', 'DBL-0374 WAITING ledger'));
  PERFORM public.ai_os_kick_runner('dbl-0374-rj14', true);
END $rj$;

COMMIT;