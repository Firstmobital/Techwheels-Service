-- DBL-0387: TMI Intimation works on Cursor.
-- * The reading task says what a tick on a printed word means (both Cursor readings took a ticked "PM" for a crossed-out one)
--   and that a damaged side needs a photo or an estimate line.
-- * The employee's instructions say that the fixed tools do the work of an automatic task without an approval
--   (owner decision "No approval", 2026-12-26). The steps for tasks given by hand stay as they are.
-- * The employee uses the signed-in Cursor account. Safe to run again.
-- Rollback: supabase/sql_checks/rollback/tmi_intimation_cursor_rollback_DBL_0387.sql
BEGIN;
DO $m$
DECLARE
  v_def text := pg_get_functiondef('public.bodyshop_tmi_intimation_tick_run()'::regprocedure);
  v_old text := $a$'Then answer in one short sentence, without names or phone numbers.'$a$;
  v_new text := $b$'Am / pm: look at the enlarged strip. A tick (a short stroke down, then a longer one up to the right) chooses the printed word, '
          || 'also when it runs across the word; only a plain line through a word crosses it out. If you cannot tell which it is, am / pm is null. '
          || 'Damage: name a side only when a photo shows it damaged or the estimate lists a part of it. '
          || 'Then answer in one short sentence, without names or phone numbers.'$b$;
BEGIN
  IF position('A tick (a short stroke' IN v_def) = 0 THEN
    IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'DBL-0387: the reading task was not found'; END IF;
    EXECUTE replace(v_def, v_old, v_new);
  END IF;
END $m$;

UPDATE public.ai_control_agent_registry a
   SET instructions = $t$AUTOMATIC TASKS
- A task that gives you see_claim_papers and save_claim_reading: only read the papers and save the reading.
- A task that gives you file_tmi_claim: call it once. It signs in, fills the form, checks it, submits it and saves the claim number by itself. The owner has decided that no person approves these filings. Report its answer. Never call it a second time.
- The rest of this text is for tasks without these tools.

$t$ || a.instructions
  FROM public.bodyshop_tmi_settings s
 WHERE s.id = 1 AND a.id = s.agent_id AND a.instructions NOT LIKE 'AUTOMATIC TASKS%';

UPDATE public.ai_control_agent_registry a
   SET provider = 'Cursor', model = 'composer-2.5', provider_account_id = p.id
  FROM public.bodyshop_tmi_settings s, public.ai_os_provider_accounts p
 WHERE s.id = 1 AND a.id = s.agent_id AND p.runtime = 'cursor' AND p.is_default AND p.status = 'signed_in' AND a.provider <> 'Cursor';
COMMIT;
