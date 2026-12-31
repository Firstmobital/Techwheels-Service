-- DBL-0387: a reading task created by the changed tick carries the new rules; the employee uses Cursor. Rolled back.
BEGIN;
DO $t$
DECLARE v text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ai_control_agent_registry WHERE id = '95000000-0000-0000-0000-0000000000aa' AND provider = 'Cursor'
      AND model = 'composer-2.5' AND provider_account_id = '95000000-0000-0000-0000-0000000000cc' AND instructions LIKE E'AUTOMATIC TASKS%\n\nYou file claims.%') THEN
    RAISE EXCEPTION 'the employee was not changed'; END IF;
  DELETE FROM public.bodyshop_tmi_intimations;
  INSERT INTO public.bodyshop_tmi_intimations (repair_card_id, status, trial) SELECT min(id), 'papers', true FROM public.bodyshop_repair_cards;
  PERFORM public.bodyshop_tmi_intimation_tick_run();
  SELECT instruction INTO v FROM public.ai_os_tasks WHERE title LIKE 'Read claim form:%' AND agent_id = '95000000-0000-0000-0000-0000000000aa';
  IF v IS NULL OR v NOT LIKE '%save_claim_reading once%A tick (a short stroke%name a side only when%Then answer in one short sentence%' THEN
    RAISE EXCEPTION 'reading task: %', v; END IF;
END $t$;
SELECT '2 checks passed: TMI Intimation on Cursor';
ROLLBACK;
