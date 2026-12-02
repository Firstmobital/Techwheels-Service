-- Read-only checks for 20261202170000_staff_task_groups.sql
SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name = 'staff_task_groups'
) AS has_staff_task_groups;

SELECT COUNT(*) FILTER (WHERE column_name = 'group_id') AS staff_tasks_group_id_col
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'staff_tasks';

SELECT proname FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND proname = 'create_staff_task_group';