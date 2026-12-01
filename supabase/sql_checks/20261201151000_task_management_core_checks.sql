-- Read-only verification checks for 20261201151000_task_management_core.sql

-- 1. Module registered
SELECT name, label, route, sort_order, is_active
FROM public.modules
WHERE name = 'task_management';

-- 2. Tables and RLS enabled
SELECT relname AS table_name, relrowsecurity AS rls_enabled
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relname IN ('staff_tasks', 'staff_task_logs')
ORDER BY relname;

-- 3. Policies present
SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('staff_tasks', 'staff_task_logs')
ORDER BY tablename, policyname;

-- 4. RPCs present with SECURITY DEFINER
SELECT proname, prosecdef AS security_definer
FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
  AND proname IN (
    'staff_tasks_before_write_trg',
    'staff_task_is_assignee',
    'update_staff_task_status',
    'attach_staff_task_proof',
    'add_staff_task_remark'
  )
ORDER BY proname;

-- 5. Key columns on staff_tasks (including require_proof & proof metadata)
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'staff_tasks'
  AND column_name IN (
    'task_no', 'status', 'priority', 'require_proof',
    'proof_attachment_path', 'proof_attachment_name',
    'assigned_to_employee_code', 'due_at', 'started_at', 'done_at', 'closed_at'
  )
ORDER BY column_name;
