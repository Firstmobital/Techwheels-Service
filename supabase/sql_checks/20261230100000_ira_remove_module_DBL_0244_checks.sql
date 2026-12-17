-- Checks for DBL-0244 (IRA module removed). Every column should be 0.
SELECT
  (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'ira\_%') AS ira_relations,
  (SELECT count(*) FROM pg_proc  WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'ira\_%') AS ira_functions,
  (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND policyname LIKE 'ira\_%') AS ira_storage_policies,
  (SELECT count(*) FROM public.modules WHERE name IN ('insurance_renewal_accounts','ira_accounts','ira_accounts_manager','ira_insurance_manager')) AS ira_modules,
  (SELECT count(*) FROM vault.secrets WHERE name LIKE 'ira\_%') AS ira_secrets;
