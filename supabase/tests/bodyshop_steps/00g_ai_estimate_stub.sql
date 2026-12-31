-- Local-only stand-ins for DBL-0328 (columns copied from production, 28 Dec 2026).
ALTER TABLE public.ai_os_tasks ADD COLUMN IF NOT EXISTS finished_at timestamptz, ADD COLUMN IF NOT EXISTS error text;
ALTER TABLE public.all_service_data ADD COLUMN IF NOT EXISTS chassis_no text, ADD COLUMN IF NOT EXISTS powertrain_type text;
ALTER TABLE public.service_reception_entries ADD COLUMN IF NOT EXISTS km_reading integer;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF; END $$;
