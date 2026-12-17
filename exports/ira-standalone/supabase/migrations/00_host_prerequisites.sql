-- Host prerequisites for Insurance Renewal Accounts (standalone edition).
-- Run this ONLY on a Supabase project that does not already have these objects (a new / empty CRM).
-- Every object is created only when missing, so it never replaces your own is_admin() or tables.
-- If your CRM already has users, modules, permissions and employees, skip this file and make sure your
-- own versions of these five functions exist with the same names and meaning:
--   is_admin(), has_module_view(text), has_module_modify(text), my_employee_code(), and table employee_master.
BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'user',          -- 'admin' / 'super_admin' see and do everything
  is_active boolean NOT NULL DEFAULT true,
  full_name text
);
CREATE TABLE IF NOT EXISTS public.modules (
  id serial PRIMARY KEY, name text NOT NULL UNIQUE, label text NOT NULL, description text, icon text, route text,
  sort_order int DEFAULT 0, is_active boolean DEFAULT true, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.user_module_permissions (
  user_id uuid NOT NULL, module_id int NOT NULL REFERENCES public.modules(id), can_view boolean NOT NULL DEFAULT false,
  can_modify boolean NOT NULL DEFAULT false, PRIMARY KEY (user_id, module_id)
);
CREATE TABLE IF NOT EXISTS public.employee_master (
  id bigserial PRIMARY KEY, employee_code text NOT NULL UNIQUE, employee_name text NOT NULL,
  location text,                               -- branch name; staff see their own branch unless finance_all_branches
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS public.user_employee_links (
  id bigserial PRIMARY KEY, user_id uuid NOT NULL, employee_code text NOT NULL REFERENCES public.employee_master(employee_code),
  is_primary boolean NOT NULL DEFAULT true, is_active boolean NOT NULL DEFAULT true
);
-- Used only to say "existing customer/vehicle" during bulk import and customer lookup.
CREATE TABLE IF NOT EXISTS public.vehicles (
  reg_number text PRIMARY KEY, vin text, model text, owner_name text, owner_phone text
);
-- Optional insurer list for the New entry dropdown (any column named name / company_name works).
CREATE TABLE IF NOT EXISTS public.settings_insurance_companies (id serial PRIMARY KEY, name text NOT NULL UNIQUE);

DO $$
BEGIN
  IF to_regprocedure('public.is_admin()') IS NULL THEN
    EXECUTE $f$CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $b$
      SELECT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND is_active AND role IN ('admin', 'super_admin')) $b$ $f$;
  END IF;
  IF to_regprocedure('public.has_module_view(text)') IS NULL THEN
    EXECUTE $f$CREATE FUNCTION public.has_module_view(p_module text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $b$
      SELECT public.is_admin() OR EXISTS (SELECT 1 FROM public.user_module_permissions p JOIN public.modules m ON m.id = p.module_id
        WHERE m.name = p_module AND p.user_id = auth.uid() AND p.can_view) $b$ $f$;
  END IF;
  IF to_regprocedure('public.has_module_modify(text)') IS NULL THEN
    EXECUTE $f$CREATE FUNCTION public.has_module_modify(p_module text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $b$
      SELECT public.is_admin() OR EXISTS (SELECT 1 FROM public.user_module_permissions p JOIN public.modules m ON m.id = p.module_id
        WHERE m.name = p_module AND p.user_id = auth.uid() AND p.can_modify) $b$ $f$;
  END IF;
  IF to_regprocedure('public.my_employee_code()') IS NULL THEN
    EXECUTE $f$CREATE FUNCTION public.my_employee_code() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $b$
      SELECT employee_code FROM public.user_employee_links WHERE user_id = auth.uid() AND is_primary AND is_active LIMIT 1 $b$ $f$;
  END IF;
END $$;

-- Lets staff with this module see every branch (otherwise only their employee_master.location)
INSERT INTO public.modules (name, label) VALUES ('finance_all_branches', 'Finance: all branches') ON CONFLICT (name) DO NOTHING;

-- Reference tables are read-only to signed-in users; manage them from the dashboard / your admin screens.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_module_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_master ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_employee_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings_insurance_companies ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['modules', 'employee_master', 'vehicles', 'settings_insurance_companies'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %1$s_read ON public.%1$I', t);
    EXECUTE format('CREATE POLICY %1$s_read ON public.%1$I FOR SELECT TO authenticated USING (true)', t);
  END LOOP;
END $$;
DROP POLICY IF EXISTS users_self ON public.users;
CREATE POLICY users_self ON public.users FOR SELECT TO authenticated USING (id = auth.uid());
DROP POLICY IF EXISTS ump_self ON public.user_module_permissions;
CREATE POLICY ump_self ON public.user_module_permissions FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS uel_self ON public.user_employee_links;
CREATE POLICY uel_self ON public.user_employee_links FOR SELECT TO authenticated USING (user_id = auth.uid());

COMMIT;
