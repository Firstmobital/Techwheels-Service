-- Local-only stand-ins for DBL-0383 (columns copied from production, 31 Dec 2026).
ALTER TABLE public.all_service_data ADD COLUMN IF NOT EXISTS extended_warranty_end_date date;
CREATE TABLE IF NOT EXISTS public.open_job_cards (job_card_number text, created_date_time timestamptz);
CREATE TABLE IF NOT EXISTS public.rto_idspay (registration_no text, owner_name text, present_address text);
CREATE TABLE IF NOT EXISTS public.rto_cache (registration_no text, api_rc_owner text, api_rc_present_address text);
CREATE TABLE IF NOT EXISTS public.accounts_customers (phone text, gstin text);
