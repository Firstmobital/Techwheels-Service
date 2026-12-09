-- Idempotent refresh: dashboard 360 input RLS + admin module access + PostgREST schema reload.

CREATE OR REPLACE FUNCTION public.bodyshop_dashboard_can_view()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin()
      OR public.has_module_view('admin') OR public.has_module_modify('admin')
      OR public.has_module_view('bodyshop_repair') OR public.has_module_modify('bodyshop_repair')
      OR public.has_module_view('bodyshop_floor')  OR public.has_module_modify('bodyshop_floor')
      OR public.has_module_view('bodyshop_tracker')
      OR public.has_module_view('service_advisor') OR public.has_module_modify('service_advisor')
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_dashboard_can_edit_ops()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin()
      OR public.has_module_view('admin') OR public.has_module_modify('admin')
      OR public.bodyshop_floor_full_editor()
      OR public.has_module_modify('bodyshop_repair')
      OR public.has_module_modify('bodyshop_floor')
      OR public.has_module_modify('service_advisor')
$$;

REVOKE ALL ON FUNCTION public.bodyshop_dashboard_can_view() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_dashboard_can_edit_ops() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_dashboard_can_view() TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_dashboard_can_edit_ops() TO authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bodyshop_hold_events','bodyshop_parts_requests','bodyshop_daily_attendance',
                           'bodyshop_billing_targets','bodyshop_floor_capacity','bodyshop_stage_tat_targets']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.bodyshop_dashboard_can_view())',
      t || '_select', t
    );
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
END $$;

INSERT INTO public.bodyshop_stage_tat_targets (stage_key, label, target_hours, sort_order) VALUES
  ('estimate', 'Estimate', 2, 1),
  ('intimation', 'Intimation', 2, 2),
  ('survey', 'Survey', 24, 3),
  ('approval', 'Insurance approval', 48, 4),
  ('floor', 'Floor work', 96, 5),
  ('qc_ri', 'QC + RI', 4, 6),
  ('billing', 'Billing', 4, 7),
  ('do_delivery', 'Billing → Delivery', 48, 8),
  ('gate_to_gate', 'Gate-in to gate-out', 168, 9)
ON CONFLICT (stage_key) DO NOTHING;

NOTIFY pgrst, 'reload schema';