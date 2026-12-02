-- Task Management hardening: block sensitive direct UPDATEs, reassign + patch RPCs, nav badge counts.

CREATE OR REPLACE FUNCTION public.staff_tasks_block_sensitive_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.staff_task_rpc', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF OLD.status IS DISTINCT FROM NEW.status
     OR OLD.hold_reason IS DISTINCT FROM NEW.hold_reason
     OR OLD.started_at IS DISTINCT FROM NEW.started_at
     OR OLD.done_at IS DISTINCT FROM NEW.done_at
     OR OLD.closed_at IS DISTINCT FROM NEW.closed_at
     OR OLD.closed_by IS DISTINCT FROM NEW.closed_by
     OR OLD.proof_attachment_path IS DISTINCT FROM NEW.proof_attachment_path
     OR OLD.proof_attachment_name IS DISTINCT FROM NEW.proof_attachment_name
     OR OLD.proof_uploaded_at IS DISTINCT FROM NEW.proof_uploaded_at
     OR OLD.proof_uploaded_by IS DISTINCT FROM NEW.proof_uploaded_by
  THEN
    RAISE EXCEPTION 'Task status and proof must be updated through the app workflow'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.assigned_to_employee_code IS DISTINCT FROM NEW.assigned_to_employee_code
     OR OLD.assigned_to_name IS DISTINCT FROM NEW.assigned_to_name
     OR OLD.assigned_to_user_id IS DISTINCT FROM NEW.assigned_to_user_id
  THEN
    RAISE EXCEPTION 'Task reassignment must use reassign_staff_task RPC'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_staff_tasks_block_sensitive_update ON public.staff_tasks;
CREATE TRIGGER trg_staff_tasks_block_sensitive_update
  BEFORE UPDATE ON public.staff_tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.staff_tasks_block_sensitive_update();

CREATE OR REPLACE FUNCTION public.update_staff_task_status(
  p_task_id bigint,
  p_next_status text,
  p_remark text DEFAULT NULL,
  p_actor_name text DEFAULT NULL
)
RETURNS public.staff_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_task public.staff_tasks%ROWTYPE;
  v_old_status text;
  v_next text := lower(btrim(COALESCE(p_next_status, '')));
  v_remark text := NULLIF(btrim(COALESCE(p_remark, '')), '');
  v_actor text;
  v_is_manager boolean;
  v_is_assignee boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_task FROM public.staff_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002';
  END IF;

  v_old_status := v_task.status;

  v_is_manager := public.is_admin()
    OR (public.has_module_modify('task_management') AND public.dealer_code_in_scope(v_task.dealer_code));
  v_is_assignee := public.has_module_view('task_management')
    AND public.dealer_code_in_scope(v_task.dealer_code)
    AND public.staff_task_is_assignee(v_task);

  IF NOT v_is_manager AND NOT v_is_assignee THEN
    RAISE EXCEPTION 'Permission denied for this task' USING ERRCODE = '42501';
  END IF;

  IF v_next NOT IN ('pending', 'in_progress', 'on_hold', 'done_pending_verify', 'completed', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid target task status: %', v_next USING ERRCODE = '22023';
  END IF;

  IF v_next IN ('completed', 'cancelled') AND NOT v_is_manager THEN
    RAISE EXCEPTION 'Only Manager or Admin can close or cancel a task' USING ERRCODE = '42501';
  END IF;

  IF v_next = 'completed'
     AND v_old_status <> 'done_pending_verify'
     AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Task must be marked Done (Pending Verify) before manager approval'
      USING ERRCODE = '22023';
  END IF;

  IF v_old_status IN ('done_pending_verify', 'completed') AND v_next IN ('in_progress', 'pending') THEN
    IF NOT v_is_manager THEN
      RAISE EXCEPTION 'Only Manager or Admin can reopen a submitted task' USING ERRCODE = '42501';
    END IF;
    IF v_remark IS NULL THEN
      RAISE EXCEPTION 'Reopen reason is required' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_next = 'on_hold' AND v_remark IS NULL THEN
    RAISE EXCEPTION 'Hold reason is required when putting a task on hold' USING ERRCODE = '22023';
  END IF;

  IF v_next IN ('done_pending_verify', 'completed')
     AND v_task.require_proof = true
     AND NULLIF(btrim(COALESCE(v_task.proof_attachment_path, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Proof attachment (photo or PDF) is required before marking this task done' USING ERRCODE = '22023';
  END IF;

  v_actor := COALESCE(
    NULLIF(btrim(COALESCE(p_actor_name, '')), ''),
    NULLIF(btrim(COALESCE(auth.jwt() ->> 'email', '')), ''),
    auth.uid()::text
  );

  PERFORM set_config('app.staff_task_rpc', '1', true);

  UPDATE public.staff_tasks
  SET
    status = v_next,
    hold_reason = CASE WHEN v_next = 'on_hold' THEN v_remark ELSE NULL END,
    started_at = CASE
      WHEN v_next = 'in_progress' THEN COALESCE(started_at, now())
      ELSE started_at
    END,
    done_at = CASE
      WHEN v_next = 'done_pending_verify' THEN now()
      WHEN v_next IN ('in_progress', 'pending') THEN NULL
      ELSE done_at
    END,
    closed_at = CASE
      WHEN v_next IN ('completed', 'cancelled') THEN now()
      WHEN v_next IN ('in_progress', 'pending') THEN NULL
      ELSE closed_at
    END,
    closed_by = CASE
      WHEN v_next IN ('completed', 'cancelled') THEN v_actor
      WHEN v_next IN ('in_progress', 'pending') THEN NULL
      ELSE closed_by
    END,
    updated_at = now()
  WHERE id = p_task_id
  RETURNING * INTO v_task;

  INSERT INTO public.staff_task_logs (
    task_id, action_type, old_status, new_status, remark, actor_user_id, actor_name
  ) VALUES (
    p_task_id, 'status_change', v_old_status, v_next, v_remark, auth.uid(), v_actor
  );

  RETURN v_task;
END;
$$;

CREATE OR REPLACE FUNCTION public.attach_staff_task_proof(
  p_task_id bigint,
  p_attachment_path text,
  p_attachment_name text,
  p_remark text DEFAULT NULL,
  p_actor_name text DEFAULT NULL
)
RETURNS public.staff_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_task public.staff_tasks%ROWTYPE;
  v_path text := NULLIF(btrim(COALESCE(p_attachment_path, '')), '');
  v_name text := NULLIF(btrim(COALESCE(p_attachment_name, '')), '');
  v_remark text := NULLIF(btrim(COALESCE(p_remark, '')), '');
  v_actor text;
  v_is_manager boolean;
  v_is_assignee boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF v_path IS NULL OR v_name IS NULL THEN
    RAISE EXCEPTION 'Attachment path and filename are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_task FROM public.staff_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002';
  END IF;

  v_is_manager := public.is_admin()
    OR (public.has_module_modify('task_management') AND public.dealer_code_in_scope(v_task.dealer_code));
  v_is_assignee := public.has_module_view('task_management')
    AND public.dealer_code_in_scope(v_task.dealer_code)
    AND public.staff_task_is_assignee(v_task);

  IF NOT v_is_manager AND NOT v_is_assignee THEN
    RAISE EXCEPTION 'Permission denied for this task' USING ERRCODE = '42501';
  END IF;

  v_actor := COALESCE(
    NULLIF(btrim(COALESCE(p_actor_name, '')), ''),
    NULLIF(btrim(COALESCE(auth.jwt() ->> 'email', '')), ''),
    auth.uid()::text
  );

  PERFORM set_config('app.staff_task_rpc', '1', true);

  UPDATE public.staff_tasks
  SET
    proof_attachment_path = v_path,
    proof_attachment_name = v_name,
    proof_uploaded_at = now(),
    proof_uploaded_by = v_actor,
    updated_at = now()
  WHERE id = p_task_id
  RETURNING * INTO v_task;

  INSERT INTO public.staff_task_logs (
    task_id, action_type, remark, attachment_path, attachment_name, actor_user_id, actor_name
  ) VALUES (
    p_task_id, 'proof_uploaded', COALESCE(v_remark, 'Uploaded completion proof: ' || v_name), v_path, v_name, auth.uid(), v_actor
  );

  RETURN v_task;
END;
$$;

CREATE OR REPLACE FUNCTION public.reassign_staff_task(
  p_task_id bigint,
  p_employee_code text,
  p_employee_name text,
  p_user_id uuid DEFAULT NULL,
  p_department text DEFAULT NULL,
  p_branch text DEFAULT NULL,
  p_remark text DEFAULT NULL,
  p_actor_name text DEFAULT NULL
)
RETURNS public.staff_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_task public.staff_tasks%ROWTYPE;
  v_old_code text;
  v_old_name text;
  v_code text := upper(btrim(COALESCE(p_employee_code, '')));
  v_name text := btrim(COALESCE(p_employee_name, ''));
  v_remark text := NULLIF(btrim(COALESCE(p_remark, '')), '');
  v_actor text;
  v_log text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF v_code = '' OR v_name = '' THEN
    RAISE EXCEPTION 'Employee code and name are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_task FROM public.staff_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    public.is_admin()
    OR (public.has_module_modify('task_management') AND public.dealer_code_in_scope(v_task.dealer_code))
  ) THEN
    RAISE EXCEPTION 'Only Manager or Admin can reassign tasks' USING ERRCODE = '42501';
  END IF;

  v_old_code := upper(btrim(v_task.assigned_to_employee_code));
  v_old_name := v_task.assigned_to_name;

  IF v_old_code = v_code THEN
    RAISE EXCEPTION 'Select a different assignee' USING ERRCODE = '22023';
  END IF;

  v_actor := COALESCE(
    NULLIF(btrim(COALESCE(p_actor_name, '')), ''),
    NULLIF(btrim(COALESCE(auth.jwt() ->> 'email', '')), ''),
    auth.uid()::text
  );

  PERFORM set_config('app.staff_task_rpc', '1', true);

  UPDATE public.staff_tasks
  SET
    assigned_to_employee_code = v_code,
    assigned_to_name = v_name,
    assigned_to_user_id = p_user_id,
    department = COALESCE(NULLIF(btrim(COALESCE(p_department, '')), ''), department),
    branch = COALESCE(NULLIF(btrim(COALESCE(p_branch, '')), ''), branch),
    updated_at = now()
  WHERE id = p_task_id
  RETURNING * INTO v_task;

  v_log := format(
    'Reassigned from %s (%s) to %s (%s)%s',
    v_old_name,
    v_old_code,
    v_name,
    v_code,
    CASE WHEN v_remark IS NOT NULL THEN ' — ' || v_remark ELSE '' END
  );

  INSERT INTO public.staff_task_logs (
    task_id, action_type, remark, actor_user_id, actor_name
  ) VALUES (
    p_task_id, 'reassigned', v_log, auth.uid(), v_actor
  );

  RETURN v_task;
END;
$$;

CREATE OR REPLACE FUNCTION public.patch_staff_task(
  p_task_id bigint,
  p_title text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_priority text DEFAULT NULL,
  p_due_at timestamptz DEFAULT NULL,
  p_branch text DEFAULT NULL,
  p_department text DEFAULT NULL,
  p_linked_job_card_no text DEFAULT NULL,
  p_linked_reg_number text DEFAULT NULL,
  p_actor_name text DEFAULT NULL
)
RETURNS public.staff_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_task public.staff_tasks%ROWTYPE;
  v_actor text;
  v_title text := NULLIF(btrim(COALESCE(p_title, '')), '');
  v_priority text := lower(btrim(COALESCE(p_priority, '')));
  v_due_changed boolean := false;
  v_edited boolean := false;
  v_log_remark text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_task FROM public.staff_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    public.is_admin()
    OR (public.has_module_modify('task_management') AND public.dealer_code_in_scope(v_task.dealer_code))
  ) THEN
    RAISE EXCEPTION 'Only Manager or Admin can edit task details' USING ERRCODE = '42501';
  END IF;

  IF v_priority <> '' AND v_priority NOT IN ('low', 'medium', 'high', 'urgent') THEN
    RAISE EXCEPTION 'Invalid priority: %', v_priority USING ERRCODE = '22023';
  END IF;

  v_actor := COALESCE(
    NULLIF(btrim(COALESCE(p_actor_name, '')), ''),
    NULLIF(btrim(COALESCE(auth.jwt() ->> 'email', '')), ''),
    auth.uid()::text
  );

  v_due_changed := p_due_at IS NOT NULL
    AND (v_task.due_at IS NULL OR v_task.due_at IS DISTINCT FROM p_due_at);

  v_edited := (v_title IS NOT NULL AND v_title <> v_task.title)
    OR (p_description IS NOT NULL AND COALESCE(p_description, '') IS DISTINCT FROM COALESCE(v_task.description, ''))
    OR (v_priority <> '' AND v_priority <> v_task.priority)
    OR (p_branch IS NOT NULL)
    OR (p_department IS NOT NULL)
    OR (p_linked_job_card_no IS NOT NULL)
    OR (p_linked_reg_number IS NOT NULL);

  UPDATE public.staff_tasks
  SET
    title = COALESCE(v_title, title),
    description = CASE WHEN p_description IS NOT NULL THEN NULLIF(btrim(p_description), '') ELSE description END,
    priority = CASE WHEN v_priority <> '' THEN v_priority ELSE priority END,
    due_at = CASE WHEN p_due_at IS NOT NULL THEN p_due_at ELSE due_at END,
    branch = CASE WHEN p_branch IS NOT NULL THEN NULLIF(btrim(p_branch), '') ELSE branch END,
    department = CASE WHEN p_department IS NOT NULL THEN NULLIF(btrim(p_department), '') ELSE department END,
    linked_job_card_no = CASE
      WHEN p_linked_job_card_no IS NOT NULL THEN NULLIF(upper(btrim(p_linked_job_card_no)), '')
      ELSE linked_job_card_no
    END,
    linked_reg_number = CASE
      WHEN p_linked_reg_number IS NOT NULL THEN NULLIF(upper(btrim(p_linked_reg_number)), '')
      ELSE linked_reg_number
    END,
    updated_at = now()
  WHERE id = p_task_id
  RETURNING * INTO v_task;

  IF v_due_changed THEN
    INSERT INTO public.staff_task_logs (task_id, action_type, remark, actor_user_id, actor_name)
    VALUES (
      p_task_id,
      'due_changed',
      'Due date updated to ' || to_char(v_task.due_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') || ' IST',
      auth.uid(),
      v_actor
    );
  END IF;

  IF v_edited THEN
    v_log_remark := 'Task details updated';
    IF v_title IS NOT NULL AND v_title <> '' THEN
      v_log_remark := v_log_remark || ' · title';
    END IF;
    INSERT INTO public.staff_task_logs (task_id, action_type, remark, actor_user_id, actor_name)
    VALUES (p_task_id, 'edited', v_log_remark, auth.uid(), v_actor);
  END IF;

  RETURN v_task;
END;
$$;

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
    AND t.status NOT IN ('completed', 'cancelled')
    AND public.staff_task_is_assignee(t);

  SELECT count(*)::int INTO v_overdue_my
  FROM public.staff_tasks t
  WHERE public.dealer_code_in_scope(t.dealer_code)
    AND t.status NOT IN ('completed', 'cancelled', 'done_pending_verify')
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

REVOKE ALL ON FUNCTION public.reassign_staff_task(bigint, text, text, uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reassign_staff_task(bigint, text, text, uuid, text, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.patch_staff_task(bigint, text, text, text, timestamptz, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.patch_staff_task(bigint, text, text, text, timestamptz, text, text, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.staff_task_nav_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_task_nav_counts() TO authenticated, service_role;