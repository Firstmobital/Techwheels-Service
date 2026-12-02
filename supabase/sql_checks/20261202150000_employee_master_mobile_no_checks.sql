-- Read-only checks for 20261202150000_employee_master_mobile_no.sql

-- Expect: 1
SELECT count(*) AS mobile_no_column_should_be_1
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'employee_master'
  AND column_name = 'mobile_no';

-- Expect: true
SELECT has_column_privilege('authenticated', 'public.employee_master', 'mobile_no', 'SELECT')
  AS mobile_no_select_should_be_true;

-- Expect: 0 rows (bank fields remain the only unselectable columns)
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'employee_master'
  AND column_name NOT IN ('bank_name', 'account_number', 'ifsc')
  AND NOT has_column_privilege('authenticated', 'public.employee_master', column_name, 'SELECT');
