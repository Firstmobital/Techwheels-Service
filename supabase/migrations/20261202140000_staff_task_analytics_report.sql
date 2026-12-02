-- Task Management analytics: daily completions + per-employee turnaround (manager report).

CREATE OR REPLACE FUNCTION public.staff_task_analytics_report(
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_from timestamptz;
  v_to timestamptz;
  v_full_team boolean;
  v_summary jsonb;
  v_daily jsonb;
  v_employees jsonb;
  v_recent jsonb;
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

  v_full_team := public.is_admin() OR public.has_module_modify('task_management');

  v_to := coalesce(p_to, now());
  v_from := coalesce(
    p_from,
  v_to - interval '30 days');
  IF v_from >= v_to THEN
    v_from := v_to - interval '7 days';
  END IF;

  WITH scoped AS (
    SELECT t.*
    FROM public.staff_tasks t
    WHERE public.dealer_code_in_scope(t.dealer_code)
      AND (
        v_full_team
        OR public.staff_task_is_assignee(t)
        OR t.assigned_by_user_id = auth.uid()
      )
  ),
  completed_in_range AS (
    SELECT *
    FROM scoped s
    WHERE s.status = 'completed'
      AND s.closed_at IS NOT NULL
      AND s.closed_at >= v_from
      AND s.closed_at < v_to
  ),
  summary_row AS (
    SELECT
      (SELECT count(*)::int FROM completed_in_range) AS completed,
      (SELECT count(*)::int FROM scoped s
        WHERE s.done_at IS NOT NULL AND s.done_at >= v_from AND s.done_at < v_to) AS submitted_for_verify,
      (SELECT count(*)::int FROM scoped s
        WHERE s.created_at >= v_from AND s.created_at < v_to) AS created,
      (SELECT round(avg(
        extract(epoch FROM (coalesce(s.done_at, s.closed_at) - coalesce(s.started_at, s.created_at))) / 3600.0
      )::numeric, 2)
       FROM scoped s
       WHERE s.done_at IS NOT NULL
         AND s.done_at >= v_from AND s.done_at < v_to) AS avg_hours_to_done,
      (SELECT round(avg(
        extract(epoch FROM (s.closed_at - coalesce(s.started_at, s.created_at))) / 3600.0
      )::numeric, 2)
       FROM completed_in_range) AS avg_hours_to_close
  )
  SELECT jsonb_build_object(
    'completed', completed,
    'submitted_for_verify', submitted_for_verify,
    'created', created,
    'avg_hours_to_done', coalesce(avg_hours_to_done, 0),
    'avg_hours_to_close', coalesce(avg_hours_to_close, 0)
  ) INTO v_summary FROM summary_row;

  WITH bounds AS (
    SELECT
      (v_from AT TIME ZONE 'Asia/Kolkata')::date AS d0,
      ((v_to - interval '1 second') AT TIME ZONE 'Asia/Kolkata')::date AS d1
  ),
  days AS (
    SELECT gs::date AS day
    FROM bounds b,
    LATERAL generate_series(b.d0, b.d1, interval '1 day') AS gs
  ),
  scoped AS (
    SELECT t.*
    FROM public.staff_tasks t
    WHERE public.dealer_code_in_scope(t.dealer_code)
      AND (
        v_full_team
        OR public.staff_task_is_assignee(t)
        OR t.assigned_by_user_id = auth.uid()
      )
  )
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'day', to_char(d.day, 'YYYY-MM-DD'),
      'label', to_char(d.day, 'DD Mon'),
      'completed', coalesce(c.cnt, 0),
      'submitted', coalesce(sv.cnt, 0),
      'created', coalesce(cr.cnt, 0)
    )
    ORDER BY d.day
  ), '[]'::jsonb) INTO v_daily
  FROM days d
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS cnt
    FROM scoped t
    WHERE t.status = 'completed'
      AND t.closed_at IS NOT NULL
      AND (t.closed_at AT TIME ZONE 'Asia/Kolkata')::date = d.day
  ) c ON true
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS cnt
    FROM scoped t
    WHERE t.done_at IS NOT NULL
      AND (t.done_at AT TIME ZONE 'Asia/Kolkata')::date = d.day
  ) sv ON true
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS cnt
    FROM scoped t
    WHERE (t.created_at AT TIME ZONE 'Asia/Kolkata')::date = d.day
  ) cr ON true;

  WITH scoped AS (
    SELECT t.*
    FROM public.staff_tasks t
    WHERE public.dealer_code_in_scope(t.dealer_code)
      AND (
        v_full_team
        OR public.staff_task_is_assignee(t)
        OR t.assigned_by_user_id = auth.uid()
      )
  ),
  completed_in_range AS (
    SELECT *
    FROM scoped s
    WHERE s.status = 'completed'
      AND s.closed_at IS NOT NULL
      AND s.closed_at >= v_from
      AND s.closed_at < v_to
  ),
  open_now AS (
    SELECT
      upper(btrim(assigned_to_employee_code)) AS code,
      count(*)::int AS open_tasks
    FROM scoped
    WHERE status NOT IN ('completed', 'cancelled')
    GROUP BY 1
  ),
  emp AS (
    SELECT
      upper(btrim(c.assigned_to_employee_code)) AS employee_code,
      max(c.assigned_to_name) AS employee_name,
      count(*)::int AS completed,
      round(avg(
        extract(epoch FROM (c.closed_at - coalesce(c.started_at, c.created_at))) / 3600.0
      )::numeric, 2) AS avg_hours_to_close,
      round(avg(
        CASE WHEN c.done_at IS NOT NULL THEN
          extract(epoch FROM (c.done_at - coalesce(c.started_at, c.created_at))) / 3600.0
        ELSE NULL END
      )::numeric, 2) AS avg_hours_to_done
    FROM completed_in_range c
    GROUP BY 1
  )
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'employee_code', e.employee_code,
      'employee_name', e.employee_name,
      'completed', e.completed,
      'avg_hours_to_close', coalesce(e.avg_hours_to_close, 0),
      'avg_hours_to_done', coalesce(e.avg_hours_to_done, 0),
      'open_tasks', coalesce(o.open_tasks, 0)
    )
    ORDER BY e.completed DESC, e.employee_name
  ), '[]'::jsonb) INTO v_employees
  FROM emp e
  LEFT JOIN open_now o ON o.code = e.employee_code;

  WITH scoped AS (
    SELECT t.*
    FROM public.staff_tasks t
    WHERE public.dealer_code_in_scope(t.dealer_code)
      AND (
        v_full_team
        OR public.staff_task_is_assignee(t)
        OR t.assigned_by_user_id = auth.uid()
      )
  )
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'task_no', s.task_no,
      'title', s.title,
      'employee_name', s.assigned_to_name,
      'employee_code', s.assigned_to_employee_code,
      'hours_to_done',
        round((
          extract(epoch FROM (coalesce(s.done_at, s.closed_at) - coalesce(s.started_at, s.created_at))) / 3600.0
        )::numeric, 2),
      'hours_to_close',
        CASE WHEN s.closed_at IS NOT NULL THEN round((
          extract(epoch FROM (s.closed_at - coalesce(s.started_at, s.created_at))) / 3600.0
        )::numeric, 2) ELSE NULL END,
      'completed_at', s.closed_at,
      'done_at', s.done_at
    )
    ORDER BY s.closed_at DESC NULLS LAST
  ), '[]'::jsonb) INTO v_recent
  FROM (
    SELECT * FROM scoped
    WHERE status = 'completed'
      AND closed_at IS NOT NULL
      AND closed_at >= v_from
      AND closed_at < v_to
    ORDER BY closed_at DESC
    LIMIT 25
  ) s;

  RETURN jsonb_build_object(
    'from', v_from,
    'to', v_to,
    'summary', v_summary,
    'daily', v_daily,
    'by_employee', v_employees,
    'recent', v_recent
  );
END;
$$;

REVOKE ALL ON FUNCTION public.staff_task_analytics_report(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_task_analytics_report(timestamptz, timestamptz) TO authenticated, service_role;