-- DBL-0390: a New Job Card click that the DMS refused no longer blocks the car (PV and EV).
-- Proof is the DMS's own error alert (with a Siebel code, SBL-...), recorded by the browser host after the click; words in a report are not.
-- The car is then tried again by itself, and the buttons on Reception always start a run. The agent server still allows no second
-- New SR or New Job Card while a click is on record, and every run first looks for a job card in the DMS.
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.ai_os_job_card_refusal(p_subject text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT x.d->>'message'
    FROM public.ai_os_txn_ledger l
    LEFT JOIN public.ai_os_browser_sessions s ON s.agent_id = l.agent_id
   CROSS JOIN LATERAL (SELECT d FROM jsonb_array_elements(coalesce(nullif(l.detail->'dialogs', 'null'), '[]'::jsonb)) d
                       UNION ALL
                       SELECT d FROM jsonb_array_elements(coalesce(nullif(s.dialogs, 'null'), '[]'::jsonb)) d WHERE (d->>'at')::timestamptz <= l.created_at + interval '20 seconds') x
   WHERE lower(l.subject) = lower(p_subject) AND l.kind = 'job_card' AND l.status <> 'cleared'
     AND x.d->>'type' = 'alert' AND x.d->>'message' ~ 'SBL-[A-Z]{3}-\d+' AND (x.d->>'at')::timestamptz >= l.created_at
   ORDER BY (x.d->>'at')::timestamptz DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.ai_os_job_card_refusal(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_job_card_refusal(text) TO service_role;

-- Changes one exact piece of a live function; stops if the piece is not there exactly once.
CREATE FUNCTION pg_temp.patch(p_fn regproc, p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_old, ''))) / length(p_old) <> 1 THEN RAISE EXCEPTION 'DBL-0390: % is not as expected', p_fn; END IF;
  EXECUTE replace(d, p_old, p_new);
END $$;

SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$ v_known text := t.input->>'chassis';$o$, $n$ v_known text := t.input->>'chassis'; v_refused text;$n$);
SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$  SELECT count(*) > 0, coalesce(bool_or(l.kind = 'job_card'), false)$o$, $n$  -- The DMS refused New Job Card, so that click made nothing (DBL-0390).
  IF v_jc !~ '^JC-' THEN v_refused := public.ai_os_job_card_refusal(v_subject); END IF;
  IF v_refused IS NOT NULL THEN
    UPDATE public.ai_os_txn_ledger l SET status = 'cleared', updated_at = now(), cleared_reason = left('The DMS refused the click, no job card was made (DBL-0390): ' || v_refused, 500)
     WHERE lower(l.subject) = v_subject AND l.kind = 'job_card' AND l.status <> 'cleared';
  END IF;
  SELECT count(*) > 0, coalesce(bool_or(l.kind = 'job_card'), false)$n$);
SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$  -- The SR is ready, only Gate In is missing (DBL-0382).$o$, $n$  ELSIF t.status = 'completed' AND v_res IN ('WAITING', 'HOLD') AND v_refused IS NOT NULL THEN
    v_checks := coalesce((t.input->'wait'->>'refused_checks')::int, 0) + 1;
    v_first := coalesce((t.input->'wait'->>'refused_since')::timestamptz, now());
    v_next := public.ai_os_wait_next(t.agent_id, v_first, v_checks);
    v_wait := jsonb_build_object('since', v_first, 'refused_since', v_first, 'refused_checks', v_checks, 'recover', 0, 'force', true, 'reason', left(v_refused, 400));
    v_msg := CASE WHEN v_next IS NULL THEN 'still refused after the last check, open it by hand'
      WHEN p_kind = 'EV' THEN public.ai_os_ev_job_card_queue(v_id, v_next, v_wait) ELSE public.ai_os_pv_job_card_queue(v_id, v_next, v_wait) END;
    v_action := CASE WHEN v_msg IN ('queued', 'already_queued') THEN 'blocked' ELSE 'needs_person' END;
    v_msg := left('DMS refused the job card: ' || v_refused || CASE WHEN v_why <> v_refused THEN ' (' || v_why || ')' ELSE '' END, 600) || ' / '
      || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;

  -- The SR is ready, only Gate In is missing (DBL-0382).$n$);

-- A click on record does not stop the run any more: the run looks in the DMS and goes on from what is there.
SELECT pg_temp.patch('public.ai_os_ev_job_card_queue', $o$    WHEN p_wait->>'recover' IS NULL AND EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> 'cleared')
      THEN 'an earlier run already clicked New SR or New Job Card: check DMS by hand'
$o$, '');
SELECT pg_temp.patch('public.ai_os_pv_job_card_queue', $o$    WHEN p_wait->>'recover' IS NULL AND EXISTS (SELECT 1 FROM public.ai_os_txn_ledger l WHERE lower(l.subject) = v_subject AND l.status <> 'cleared')
      THEN 'an earlier run already clicked New SR or New Job Card: check DMS by hand'
$o$, '');

-- The buttons: a person asked for it, so the 3-tries limit does not apply.
SELECT pg_temp.patch('public.ai_job_card_check_now', $o$public.ai_os_ev_job_card_queue(p_entry) ELSE public.ai_os_pv_job_card_queue(p_entry) END$o$,
  $n$public.ai_os_ev_job_card_queue(p_entry, now(), '{"force":true,"reason":"Staff pressed Fixed, check now"}'::jsonb)
         ELSE public.ai_os_pv_job_card_queue(p_entry, now(), '{"force":true,"reason":"Staff pressed Fixed, check now"}'::jsonb) END$n$);
SELECT pg_temp.patch('public.ai_job_card_resume_retry', $o$public.ai_os_ev_job_card_queue(p_entry, now() + interval '2 minutes', jsonb_build_object($o$, $n$public.ai_os_ev_job_card_queue(p_entry, now(), jsonb_build_object('force', true, $n$);
SELECT pg_temp.patch('public.ai_job_card_resume_retry', $o$public.ai_os_pv_job_card_queue(p_entry, now() + interval '2 minutes', jsonb_build_object($o$, $n$public.ai_os_pv_job_card_queue(p_entry, now(), jsonb_build_object('force', true, $n$);

SELECT pg_temp.patch('public.trg_ai_job_card_note', $o$      WHEN v_kind = 'blocked' AND v_msg ~* 'gate in is missing' THEN 'gate_in'$o$, $n$      WHEN v_kind = 'blocked' AND v_msg ~* 'gate in (is missing|date time)' THEN 'gate_in'
      WHEN v_kind = 'blocked' AND v_msg ~* '^DMS refused the job card' THEN 'refused'$n$);
SELECT pg_temp.patch('public.ai_job_card_todo', $o$    WHEN 'session' THEN$o$, $n$    WHEN 'refused' THEN 'Fix in DMS what the message says, then press Fixed, check now. The AI also tries again by itself.'
    WHEN 'session' THEN$n$);
SELECT pg_temp.patch('public.ai_job_card_todo', $o$'An SR or job card may already exist. Check DMS first, then type the job card number on Reception. Do not make a second one.'$o$,
  $n$'An SR or job card may already exist, so do not make a second one. Press Fixed, check now: the AI looks in DMS and goes on from there.'$n$);
SELECT pg_temp.patch('public.ai_job_card_pending', $o$'gate_wait', 'gate_in')$o$, $n$'gate_wait', 'gate_in', 'refused', 'clicked')$n$);

DO $$
DECLARE v text; n text;
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0310-4000-a000-000000000001' FOR UPDATE;
  n := replace(v, '6. Check once more: SR type Accident, REG, CHASSIS, KM. Then click', '6. Check once more: SR type Accident, REG, CHASSIS, KM, and the Job Card list of this SR is empty. Then click');
  n := replace(n, 'no job card was made: do not click again, report HOLD with the message.', 'no job card was made: do not click again, report HOLD with the message. If it says an active SR exists for this chassis, search the Service Request screen by Chassis No. = CHASSIS and give the number, type and status of each other SR that is not Closed or Cancelled in REASON.');
  IF n NOT LIKE '%Job Card list of this SR is empty%' OR n NOT LIKE '%active SR exists for this chassis%' OR length(n) > 8000 THEN RAISE EXCEPTION 'DBL-0390: instructions are not as expected (%)', length(n); END IF;
  UPDATE public.ai_control_agent_registry SET instructions = n WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';
END $$;
