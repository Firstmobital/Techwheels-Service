-- Match tasks assigned via USER-/ADMIN- synthetic codes (unlinked app users) to the correct auth user.

CREATE OR REPLACE FUNCTION public.staff_task_is_assignee(p_task public.staff_tasks)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    p_task.assigned_to_user_id = auth.uid()
    OR (
      NULLIF(upper(btrim(COALESCE(public.my_employee_code(), ''))), '') IS NOT NULL
      AND upper(btrim(p_task.assigned_to_employee_code)) = upper(btrim(public.my_employee_code()))
    )
    OR EXISTS (
      SELECT 1
        FROM public.user_employee_links uel
       WHERE uel.user_id = auth.uid()
         AND COALESCE(uel.is_active, true) = true
         AND upper(btrim(uel.employee_code)) = upper(btrim(p_task.assigned_to_employee_code))
    )
    OR upper(btrim(p_task.assigned_to_employee_code)) = (
      'USER-' || upper(left(replace(auth.uid()::text, '-', ''), 6))
    )
    OR (
      EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.id = auth.uid()
          AND lower(coalesce(u.role, '')) = 'admin'
      )
      AND upper(btrim(p_task.assigned_to_employee_code)) = (
        'ADMIN-' || upper(left(replace(auth.uid()::text, '-', ''), 6))
      )
    );
$$;

-- Nav badge: count actionable work assigned to me (pending / in progress / on hold).
CREATE OR REPLACE FUNCTION public.staff_task_nav_counts()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_my_open int := 0;
  v_verify_queue int := 0;
  v_overdue_my int := 0;
  v_is_manager boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('my_open', 0, 'verify_queue', 0, 'overdue_my', 0, 'badge', 0);
  END IF;

  IF NOT (
    public.is_admin()
    OR public.has_module_modify('task_management')
    OR public.has_module_view('task_management')
  ) THEN
    RETURN jsonb_build_object('my_open', 0, 'verify_queue', 0, 'overdue_my', 0, 'badge', 0);
  END IF;

  v_is_manager := public.is_admin() OR public.has_module_modify('task_management');

  SELECT count(*)::int INTO v_my_open
  FROM public.staff_tasks t
  WHERE public.dealer_code_in_scope(t.dealer_code)
    AND t.status IN ('pending', 'in_progress', 'on_hold')
    AND public.staff_task_is_assignee(t);

  SELECT count(*)::int INTO v_overdue_my
  FROM public.staff_tasks t
  WHERE public.dealer_code_in_scope(t.dealer_code)
    AND t.status IN ('pending', 'in_progress', 'on_hold')
    AND t.due_at IS NOT NULL
    AND t.due_at < now()
    AND public.staff_task_is_assignee(t);

  IF v_is_manager THEN
    SELECT count(*)::int INTO v_verify_queue
    FROM public.staff_tasks t
    WHERE public.dealer_code_in_scope(t.dealer_code)
      AND t.status = 'done_pending_verify';
  END IF;

  RETURN jsonb_build_object(
    'my_open', v_my_open,
    'verify_queue', v_verify_queue,
    'overdue_my', v_overdue_my,
    'badge', v_my_open + CASE WHEN v_is_manager THEN v_verify_queue ELSE 0 END
  );
END;
$$;