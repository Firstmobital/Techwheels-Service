-- Local-only stand-ins for DBL-0302 (shapes copied from production, 25 Dec 2026).
CREATE TABLE IF NOT EXISTS public.settings_insurance_companies (id bigserial PRIMARY KEY, dealer_code text DEFAULT 'GLOBAL',
  display_name text NOT NULL, sort_order integer DEFAULT 0, is_active boolean DEFAULT true, created_by text,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), claim_email text);
CREATE OR REPLACE FUNCTION public.resolve_settings_insurance_company_id(p_raw text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT id FROM public.settings_insurance_companies WHERE lower(display_name) = lower(btrim(coalesce(p_raw, ''))) LIMIT 1 $$;
CREATE TABLE IF NOT EXISTS public.audit_logs (id bigserial PRIMARY KEY, actor_id uuid NOT NULL, action text NOT NULL,
  resource_type text, resource_id text, details jsonb, "timestamp" timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS public.all_service_data (id bigserial PRIMARY KEY, vehicle_registration_number text, model text, idv numeric);
CREATE TABLE IF NOT EXISTS public.service_reception_entries (id bigserial PRIMARY KEY, model text);
ALTER TABLE public.service_reception_entries ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE public.bodyshop_step_config ADD COLUMN IF NOT EXISTS surveyor_mail jsonb NOT NULL DEFAULT '{}'::jsonb;
