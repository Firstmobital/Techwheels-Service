-- Task Management: List ALL active employees + ALL active app users & admins for task assignment & filtering.
-- Additive migration: non-admin managers can also see Admins and app users who may not be in employee_master.
--
-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.list_task_assignable_people();

CREATE OR REPLACE FUNCTION public.list_task_assignable_people()
RETURNS TABLE (
  employee_code text,
  employee_name text,
  department text,
  location text,
  role text,
  user_id uuid,
  is_admin boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    public.is_admin()
    OR public.has_module_modify('task_management')
    OR public.has_module_view('task_management')
  ) THEN
    RAISE EXCEPTION 'Permission denied for task_management' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH active_links AS (
    SELECT DISTINCT ON (upper(btrim(uel.employee_code)))
      upper(btrim(uel.employee_code)) AS emp_code,
      uel.user_id
    FROM public.user_employee_links uel
    WHERE COALESCE(uel.is_active, true) = true
    ORDER BY upper(btrim(uel.employee_code)), uel.is_primary DESC, uel.created_at DESC NULLS LAST
  ),
  emp_rows AS (
    SELECT
      upper(btrim(em.employee_code)) AS employee_code,
      btrim(em.employee_name) AS employee_name,
      NULLIF(btrim(em.department), '') AS department,
      NULLIF(btrim(em.location), '') AS location,
      NULLIF(btrim(em.role), '') AS role,
      al.user_id,
      COALESCE(u.role = 'admin', false) AS is_admin
    FROM public.employee_master em
    LEFT JOIN active_links al
      ON al.emp_code = upper(btrim(em.employee_code))
    LEFT JOIN public.users u
      ON u.id = al.user_id
    WHERE COALESCE(em.is_active, true) = true
      AND NULLIF(btrim(em.employee_code), '') IS NOT NULL
      AND NULLIF(btrim(em.employee_name), '') IS NOT NULL
  ),
  unlinked_users AS (
    SELECT
      CASE
        WHEN u.role = 'admin' THEN 'ADMIN-' || upper(left(replace(u.id::text, '-', ''), 6))
        ELSE 'USER-' || upper(left(replace(u.id::text, '-', ''), 6))
      END AS employee_code,
      COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.email), ''), 'App User') AS employee_name,
      CASE WHEN u.role = 'admin' THEN 'Admin' ELSE initcap(u.role) END AS department,
      NULLIF(btrim(u.branch), '') AS location,
      CASE WHEN u.role = 'admin' THEN 'Admin' ELSE initcap(u.role) END AS role,
      u.id AS user_id,
      (u.role = 'admin') AS is_admin
    FROM public.users u
    WHERE COALESCE(u.is_active, true) = true
      AND NOT EXISTS (
        SELECT 1 FROM emp_rows er WHERE er.user_id = u.id
      )
  ),
  combined AS (
    SELECT * FROM emp_rows
    UNION ALL
    SELECT * FROM unlinked_users
  )
  SELECT
    d.employee_code,
    d.employee_name,
    d.department,
    d.location,
    d.role,
    d.user_id,
    d.is_admin
  FROM (
    SELECT DISTINCT ON (c.employee_code)
      c.employee_code,
      c.employee_name,
      c.department,
      c.location,
      c.role,
      c.user_id,
      c.is_admin
    FROM combined c
    ORDER BY c.employee_code, c.is_admin DESC, c.employee_name
  ) d
  ORDER BY d.is_admin DESC, d.employee_name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_task_assignable_people() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_task_assignable_people() TO authenticated, service_role;
