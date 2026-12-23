-- Checks for DBL-0286 (read-only)
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
SELECT 'checklist reads saved ticks once' AS check_name, prosrc LIKE '%v_saved%' AND NOT prosecdef AS ok
  FROM pg_proc WHERE oid = 'public.bodyshop_step_checklist(integer,integer)'::regprocedure
UNION ALL
SELECT 'mailbox lookup split in two', prosrc LIKE '%UNION ALL%' AND NOT prosecdef
  FROM pg_proc WHERE oid = 'public.bodyshop_mailbox_do(integer)'::regprocedure
UNION ALL
SELECT 'anon cannot run them', NOT has_function_privilege('anon', 'public.bodyshop_step_checklist(integer,integer)', 'execute')
                           AND NOT has_function_privilege('anon', 'public.bodyshop_mailbox_do(integer)', 'execute')
UNION ALL
SELECT 'staff can run them', has_function_privilege('authenticated', 'public.bodyshop_step_checklist(integer,integer)', 'execute')
                         AND has_function_privilege('authenticated', 'public.bodyshop_mailbox_do(integer)', 'execute');
