-- Bodyshop 360 Action desk: task done/snooze state and saved AI coach briefs.

CREATE TABLE IF NOT EXISTS public.bodyshop_action_task_status (
  id          bigserial PRIMARY KEY,
  task_date   date NOT NULL,
  task_key    text NOT NULL,
  branch      text NOT NULL DEFAULT 'all',
  status      text NOT NULL CHECK (status IN ('done', 'snoozed')),
  note        text,
  done_by     uuid DEFAULT auth.uid(),
  done_by_name text,
  done_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_date, branch, task_key)
);
CREATE INDEX IF NOT EXISTS idx_bodyshop_action_task_status_date ON public.bodyshop_action_task_status (task_date);

CREATE TABLE IF NOT EXISTS public.bodyshop_ai_briefs (
  id          bigserial PRIMARY KEY,
  branch      text NOT NULL DEFAULT 'all',
  period_from date,
  period_to   date,
  question    text,
  result      jsonb NOT NULL,
  model       text,
  created_by  uuid DEFAULT auth.uid(),
  created_by_name text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bodyshop_ai_briefs_created ON public.bodyshop_ai_briefs (created_at DESC);

ALTER TABLE public.bodyshop_action_task_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_ai_briefs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bodyshop_action_task_status_select ON public.bodyshop_action_task_status;
CREATE POLICY bodyshop_action_task_status_select ON public.bodyshop_action_task_status
  FOR SELECT TO authenticated USING (public.bodyshop_dashboard_can_view());
DROP POLICY IF EXISTS bodyshop_action_task_status_write ON public.bodyshop_action_task_status;
CREATE POLICY bodyshop_action_task_status_write ON public.bodyshop_action_task_status
  FOR ALL TO authenticated USING (public.bodyshop_dashboard_can_view()) WITH CHECK (public.bodyshop_dashboard_can_view());

DROP POLICY IF EXISTS bodyshop_ai_briefs_select ON public.bodyshop_ai_briefs;
CREATE POLICY bodyshop_ai_briefs_select ON public.bodyshop_ai_briefs
  FOR SELECT TO authenticated USING (public.bodyshop_dashboard_can_view());
-- Inserts come from the bodyshop-ai-coach edge function (service role) only.

GRANT SELECT, INSERT, UPDATE, DELETE ON public.bodyshop_action_task_status TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.bodyshop_action_task_status_id_seq TO authenticated;
GRANT SELECT ON public.bodyshop_ai_briefs TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'bodyshop_action_task_status') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.bodyshop_action_task_status;
  END IF;
END $$;

-- Stamp who ticked the task from the signed-in user.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_action_task_status_stamp()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.done_by := auth.uid();
  NEW.done_by_name := COALESCE((SELECT u.full_name FROM public.users u WHERE u.id = auth.uid()), NEW.done_by_name);
  NEW.done_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_bodyshop_action_task_status_stamp ON public.bodyshop_action_task_status;
CREATE TRIGGER trg_bodyshop_action_task_status_stamp
  BEFORE INSERT OR UPDATE ON public.bodyshop_action_task_status
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_action_task_status_stamp();
