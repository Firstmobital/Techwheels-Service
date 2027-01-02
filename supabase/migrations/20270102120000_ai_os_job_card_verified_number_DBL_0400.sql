-- DBL-0400: a job card number reaches Reception only when the AI OS program itself found it in the DMS (PV and EV, every AI provider).
-- The runner writes its proof to result.verified { jc, sr, ... } (agent-server/src/jobCardProof.js); words in a report are not proof.
-- Without the proof nothing is saved and the car is tried again by itself (5, 20, 60, 180 minutes), which finds an existing job card.
-- ORDER: apply this only after the runners with jobCardProof.js are live and their check was seen working in the real EV and PV DMS.
-- Before that no task has result.verified, and no job card number would be saved.
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.patch(p_fn regproc, p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_old, ''))) / length(p_old) <> 1 THEN RAISE EXCEPTION 'DBL-0400: % is not as expected near: %', p_fn, left(p_old, 80); END IF;
  EXECUTE replace(d, p_old, p_new);
END $$;

SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$v_refused text;
BEGIN$o$, $n$v_refused text; v_unproven boolean;
BEGIN$n$);
SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$  -- The DMS refused New Job Card, so that click made nothing (DBL-0390).$o$, $n$  -- A reported number counts only with the program's own proof from the DMS (DBL-0400).
  v_unproven := t.status = 'completed' AND v_res IN ('OPENED', 'EXISTS')
    AND (upper(coalesce(t.result->'verified'->>'jc', '')) <> v_jc OR upper(coalesce(t.result->'verified'->>'sr', '')) <> v_sr OR v_jc = '');
  IF v_unproven THEN v_why := 'The reported job card ' || coalesce(nullif(v_jc, ''), '(none)') || ' could not be checked in the DMS, nothing was saved'; END IF;
  -- The DMS refused New Job Card, so that click made nothing (DBL-0390).$n$);
SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$  IF t.status = 'completed' AND v_res IN ('OPENED', 'EXISTS') AND v_jc ~$o$, $n$  IF t.status = 'completed' AND v_res IN ('OPENED', 'EXISTS') AND NOT v_unproven AND v_jc ~$n$);
SELECT pg_temp.patch('public.ai_os_job_card_finish', $o$  ELSIF t.status = 'failed' OR v_res NOT IN$o$, $n$  ELSIF t.status = 'failed' OR v_unproven OR v_res NOT IN$n$);
