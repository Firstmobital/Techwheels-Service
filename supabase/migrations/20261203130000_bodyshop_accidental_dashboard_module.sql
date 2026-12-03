-- GM accidental department dashboard (prototype UI); assign via Admin → Modules.

SELECT setval(pg_get_serial_sequence('public.modules', 'id'), (SELECT COALESCE(MAX(id), 1) FROM public.modules));

INSERT INTO public.modules (name, label, description, icon, route, sort_order, is_active)
VALUES (
  'bodyshop_dashboard',
  'Bodyshop Dashboard',
  'Accidental department executive dashboard with drill-down KPIs (WIP, stages, floor lanes)',
  'grid',
  '/bodyshop-dashboard',
  25,
  true
)
ON CONFLICT (name) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  route = EXCLUDED.route,
  is_active = true;