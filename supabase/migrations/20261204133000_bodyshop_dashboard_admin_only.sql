-- Bodyshop executive dashboard: admin module only (no separate bodyshop_dashboard grants).

DELETE FROM public.user_module_permissions ump
USING public.modules m
WHERE ump.module_id = m.id
  AND m.name = 'bodyshop_dashboard';

UPDATE public.modules
SET
  is_active = false,
  description = 'Admin-only: Accidental executive dashboard at /bodyshop-dashboard (assign Admin module, not this row).'
WHERE name = 'bodyshop_dashboard';