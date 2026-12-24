-- Local stand-ins for the insurer list and its name lookup (DBL-0042 objects), used by the DBL-0293 tests.
CREATE TABLE IF NOT EXISTS public.settings_insurance_companies (
  id bigserial PRIMARY KEY, dealer_code text, display_name text NOT NULL, sort_order int DEFAULT 0, is_active boolean DEFAULT true,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
INSERT INTO public.settings_insurance_companies (display_name)
SELECT x FROM unnest(ARRAY['Future Generali', 'Generali Central', 'Liberty General', 'SBI General', 'New India', 'National Insurance']) x
 WHERE NOT EXISTS (SELECT 1 FROM public.settings_insurance_companies);
CREATE OR REPLACE FUNCTION public.resolve_settings_insurance_company_id(p_raw text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT id FROM public.settings_insurance_companies WHERE lower(btrim(p_raw)) LIKE lower(display_name) || '%' LIMIT 1 $$;
DO $$ BEGIN
  IF to_regclass('public.bodyshop_floor_role_daily_logs') IS NULL THEN
    CREATE TABLE public.bodyshop_floor_role_daily_logs (id bigserial PRIMARY KEY, job_card_number text, repair_card_id integer);
  END IF;
  IF to_regclass('public.bodyshop_floor_role_daily_log_photos') IS NULL THEN
    CREATE TABLE public.bodyshop_floor_role_daily_log_photos (id bigserial PRIMARY KEY, log_id bigint, storage_bucket text, storage_path text,
      drive_url text, drive_file_id text, file_size_bytes bigint, created_at timestamptz DEFAULT now());
  END IF;
END $$;
GRANT SELECT ON public.settings_insurance_companies TO authenticated;
