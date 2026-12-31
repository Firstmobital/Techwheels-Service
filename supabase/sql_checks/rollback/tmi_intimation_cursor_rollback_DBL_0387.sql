-- Rollback of DBL-0387: the reading task and the employee's instructions of before. The provider is changed on the AI Employees page.
BEGIN;
DO $m$
DECLARE
  v_def text := pg_get_functiondef('public.bodyshop_tmi_intimation_tick_run()'::regprocedure);
  v_new text := $b$'Am / pm: look at the enlarged strip. A tick (a short stroke down, then a longer one up to the right) chooses the printed word, '
          || 'also when it runs across the word; only a plain line through a word crosses it out. If you cannot tell which it is, am / pm is null. '
          || 'Damage: name a side only when a photo shows it damaged or the estimate lists a part of it. '
          || $b$;
BEGIN
  EXECUTE replace(v_def, v_new, '');
END $m$;
UPDATE public.ai_control_agent_registry a
   SET instructions = substr(a.instructions, strpos(a.instructions, 'tasks without these tools.') + length('tasks without these tools.') + 2)
  FROM public.bodyshop_tmi_settings s
 WHERE s.id = 1 AND a.id = s.agent_id AND a.instructions LIKE 'AUTOMATIC TASKS%tasks without these tools.%';
COMMIT;
