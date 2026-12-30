-- DBL-0375: HOLD after unsaved New must always clear ledger and re-queue.
BEGIN;

DO $patch$
DECLARE d text; v_ins text;
BEGIN
  v_ins := $i$
  ELSIF NEW.status = 'completed' AND upper(v_res) = 'HOLD' AND v_clicked
       AND public.ai_os_job_card_unsaved_draft(public.ai_os_job_card_task_text(o, v_reason, NEW.error))
       AND coalesce(nullif(btrim(substring(o from '(?n)^JC:[ \t]*(.*)$')), ''), '') !~ '^JC-MBTPLT-JP1-' THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', cleared_reason = 'HOLD unsaved draft (DBL-0375)', updated_at = now()
     WHERE lower(l.subject) = lower(NEW.input->>'subject') AND l.status <> 'cleared';
    v_msg := public.ai_os_pv_job_card_queue(v_id, now() + interval '3 minutes', jsonb_build_object('reason', left(v_reason, 400), 'force', true));
    v_action := CASE WHEN v_msg = 'queued' THEN 'pv_job_card.blocked' ELSE 'pv_job_card.needs_person' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'unsaved SR after New'), 400) || ' / ' || v_msg;
$i$;
  d := pg_get_functiondef('public.trg_ai_os_pv_job_card_done()'::regprocedure);
  IF strpos(d, 'HOLD unsaved draft (DBL-0375)') > 0 THEN NULL;
  ELSIF strpos(d, 'ELSIF NEW.status = ''completed'' AND v_clicked') = 0 THEN
    RAISE EXCEPTION 'pv_job_card_done clicked anchor missing';
  ELSE
    d := replace(d, E'  ELSIF NEW.status = ''completed'' AND v_clicked', v_ins || E'\n  ELSIF NEW.status = ''completed'' AND v_clicked');
    EXECUTE d;
  END IF;
END $patch$;

DO $rj$ BEGIN
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '2 minutes', jsonb_build_object('force', true, 'reason', 'DBL-0375 LOV Tab commit + retry'));
  PERFORM public.ai_os_kick_runner('dbl-0375-rj14', true);
END $rj$;

COMMIT;