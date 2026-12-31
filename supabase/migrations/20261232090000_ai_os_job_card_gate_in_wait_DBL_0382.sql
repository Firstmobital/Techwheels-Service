-- DBL-0382: a PV job card waits for Gate In by itself.
-- The PV DMS refuses New Job Card while Gate In Date/Time is empty (SBL-EXL-00151). That field is read-only for the DMS
-- login of the AI; it is filled from the SB+ app. The employee now stops before New Job Card, reports "gate-in missing",
-- and checks the same SR again by itself. The New SR record stays, so no second SR can be made.
SET LOCAL lock_timeout = '10s';

-- Changes one exact piece of a live function; stops if the piece is not there exactly once.
CREATE FUNCTION pg_temp.patch(p_fn regproc, p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_old, ''))) / length(p_old) <> 1 THEN RAISE EXCEPTION 'DBL-0382: % is not as expected', p_fn; END IF;
  EXECUTE replace(d, p_old, p_new);
END $$;

SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$  -- Something others clear: another session,$o$, $n$  -- The SR is ready, only Gate In is missing (DBL-0382). New Job Card was not clicked; the New SR record stays.
  ELSIF t.status = 'completed' AND v_res IN ('WAITING', 'HOLD') AND NOT v_jc_clicked AND v_why ~* 'gate.?in (date.?time )?(is )?(missing|empty)' THEN
    v_checks := coalesce((t.input->'wait'->>'gate_checks')::int, 0) + 1;
    v_first := coalesce((t.input->'wait'->>'gate_since')::timestamptz, now());
    v_next := public.ai_os_wait_next(t.agent_id, v_first, least(v_checks, 2));
    v_wait := jsonb_build_object('since', v_first, 'gate_since', v_first, 'gate_checks', v_checks, 'recover', 0, 'force', true, 'reason', 'gate-in missing');
    v_msg := CASE WHEN v_next IS NULL THEN 'still missing after the last check, open it by hand'
      WHEN p_kind = 'EV' THEN public.ai_os_ev_job_card_queue(v_id, v_next, v_wait) ELSE public.ai_os_pv_job_card_queue(v_id, v_next, v_wait) END;
    v_action := CASE WHEN v_msg IN ('queued', 'already_queued') THEN 'blocked' ELSE 'needs_person' END;
    v_msg := 'Gate In is missing on ' || CASE WHEN v_sr ~ '^SR-' THEN v_sr ELSE 'the SR' END || ', DMS makes no job card without it / '
      || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;

  -- Something others clear: another session,$n$);

SELECT pg_temp.patch('public.trg_ai_job_card_note', $o$      WHEN v_msg ~* 'KM reading is missing' THEN 'km'$o$, $n$      WHEN v_kind = 'blocked' AND v_msg ~* 'gate in is missing' THEN 'gate_in'
      WHEN v_msg ~* 'KM reading is missing' THEN 'km'$n$);

SELECT pg_temp.patch('public.ai_job_card_todo', $o$    WHEN 'session' THEN$o$, $n$    WHEN 'gate_in' THEN 'Do the Gate In of this car in the SB+ app. The AI checks again and opens the job card by itself.'
    WHEN 'session' THEN$n$);

SELECT pg_temp.patch('public.ai_job_card_pending', $o$'session', 'gate_wait')$o$, $n$'session', 'gate_wait', 'gate_in')$n$);

DO $$
DECLARE v text; n text;
BEGIN
  SELECT instructions INTO v FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001' FOR UPDATE;
  n := replace(v, 'If it is read-only or refused, leave it empty and go on: this is never a reason for HOLD.',
                  'If Gate In stays empty, DMS refuses the job card: do not click New Job Card, report WAITING with REASON "gate-in missing".');
  n := replace(n, 'and only if you have not clicked a New button.', 'and only if you have not clicked a New button (or gate-in is missing).');
  IF n NOT LIKE '%REASON "gate-in missing"%' OR n NOT LIKE '%(or gate-in is missing)%' OR length(n) > 8000 THEN RAISE EXCEPTION 'DBL-0382: instructions are not as expected (%)', length(n); END IF;
  UPDATE public.ai_control_agent_registry SET instructions = n WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
END $$;
