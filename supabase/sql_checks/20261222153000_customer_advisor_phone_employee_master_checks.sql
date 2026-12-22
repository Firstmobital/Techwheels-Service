-- DBL-0252 checks: customer advisor phone from employee_master (read-only)
SELECT
  exists(
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'customer_employee_phone10'
  ) AS has_customer_employee_phone10_fn,
  public.customer_employee_phone10('BSA1') = '8955131286' AS bsa1_phone_matches;