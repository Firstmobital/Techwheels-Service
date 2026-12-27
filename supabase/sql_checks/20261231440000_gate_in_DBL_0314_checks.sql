-- Checks for DBL-0314 (Gate In). Read-only.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
SELECT 'module' AS check, count(*) = 1 AS ok FROM public.modules WHERE name = 'gate_in' AND is_active
UNION ALL SELECT 'rls on', relrowsecurity FROM pg_class WHERE oid = 'public.gate_in_entries'::regclass
UNION ALL SELECT 'table closed to app roles', NOT has_table_privilege('authenticated', 'public.gate_in_entries', 'SELECT,INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('anon', 'public.gate_in_entries', 'SELECT,INSERT,UPDATE,DELETE')
UNION ALL SELECT '5 functions, staff only', count(*) = 5 AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'gate\_in\_%';
