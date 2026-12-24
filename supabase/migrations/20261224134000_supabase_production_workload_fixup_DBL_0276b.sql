-- DBL-0276b — fix deploy issues from DBL-0276 (nav badge cache volatility; RPC overload ambiguity)
BEGIN;

DROP FUNCTION IF EXISTS public.payment_inbox_list_dos(text, text, integer, integer);

CREATE OR REPLACE FUNCTION public.get_nav_badges()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cached jsonb;
  v_complaints integer := 0;
  v_help integer := 0;
  v_chat integer := 0;
  v_tasks jsonb := jsonb_build_object('my_open', 0, 'verify_queue', 0, 'overdue_my', 0, 'badge', 0);
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('notifications', 0, 'complaints', 0, 'help_tickets', 0, 'chat', 0, 'tasks', v_tasks);
  END IF;

  SELECT c.payload INTO v_cached
  FROM public.nav_badges_cache c
  WHERE c.user_id = v_uid
    AND c.refreshed_at > now() - interval '55 seconds';
  IF v_cached IS NOT NULL THEN
    RETURN v_cached;
  END IF;

  BEGIN v_complaints := COALESCE(public.get_unread_complaint_notification_count(), 0);
  EXCEPTION WHEN OTHERS THEN v_complaints := 0; END;

  BEGIN v_help := COALESCE(public.get_unread_help_ticket_notification_count(), 0);
  EXCEPTION WHEN OTHERS THEN v_help := 0; END;

  IF public.is_admin() OR public.has_module_view('chat') OR public.has_module_modify('chat') THEN
    BEGIN v_chat := COALESCE(public.advisor_chat_unread_count(), 0);
    EXCEPTION WHEN OTHERS THEN v_chat := 0; END;
  END IF;

  BEGIN v_tasks := COALESCE(public.staff_task_nav_counts(), v_tasks);
  EXCEPTION WHEN OTHERS THEN NULL; END;

  v_out := jsonb_build_object(
    'notifications', v_complaints + v_help,
    'complaints', v_complaints,
    'help_tickets', v_help,
    'chat', v_chat,
    'tasks', v_tasks
  );

  INSERT INTO public.nav_badges_cache (user_id, payload, refreshed_at)
  VALUES (v_uid, v_out, now())
  ON CONFLICT (user_id) DO UPDATE
  SET payload = EXCLUDED.payload, refreshed_at = EXCLUDED.refreshed_at;

  RETURN v_out;
END;
$$;

COMMIT;