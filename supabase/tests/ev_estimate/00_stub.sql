-- Local-only stand-ins (columns and types copied from production, 28 Dec 2026). Invented cars, parts and prices.
ALTER TABLE public.ai_control_agent_registry ADD COLUMN IF NOT EXISTS name text, ADD COLUMN IF NOT EXISTS department text, ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS role text, ADD COLUMN IF NOT EXISTS model text, ADD COLUMN IF NOT EXISTS execution_environment text, ADD COLUMN IF NOT EXISTS execution_mode text,
  ADD COLUMN IF NOT EXISTS tools text[], ADD COLUMN IF NOT EXISTS max_turns integer CHECK (max_turns BETWEEN 1 AND 50), ADD COLUMN IF NOT EXISTS timeout_seconds integer CHECK (timeout_seconds BETWEEN 10 AND 3600),
  ADD COLUMN IF NOT EXISTS monthly_budget_usd numeric, ADD COLUMN IF NOT EXISTS created_by uuid, ADD COLUMN IF NOT EXISTS access jsonb,
  ADD COLUMN IF NOT EXISTS instructions text CHECK (char_length(btrim(instructions)) BETWEEN 1 AND 8000);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true, ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
ALTER TABLE public.all_service_data ADD COLUMN IF NOT EXISTS product_line text;
CREATE TABLE IF NOT EXISTS public.busy_parts (id bigserial PRIMARY KEY, job_card_no text, invoice_no text, invoice_date date, net_amount numeric, source_row_key text UNIQUE);
CREATE TABLE IF NOT EXISTS public.part_master (part_number text PRIMARY KEY, part_description text);
CREATE TABLE IF NOT EXISTS public.ggn_stock_data (part_number text, part_description text);
CREATE TABLE IF NOT EXISTS public.service_parts_stock_snapshot_data (part_number text, part_description text);
CREATE TABLE IF NOT EXISTS public.service_parts_order_data (part_number text, part_description text);
CREATE TABLE IF NOT EXISTS public.warranty_labour_data (part_number text, list_price numeric, hsn_code text, invc_date date);
CREATE TABLE IF NOT EXISTS public.rto_idspay (registration_no text, vehicle_colour text);
CREATE TABLE IF NOT EXISTS public.job_card_closed_data (id bigserial PRIMARY KEY);
ALTER TABLE public.job_card_closed_data ADD COLUMN IF NOT EXISTS job_card_number text, ADD COLUMN IF NOT EXISTS parent_product_line text, ADD COLUMN IF NOT EXISTS product_line text,
  ADD COLUMN IF NOT EXISTS chassis_number text, ADD COLUMN IF NOT EXISTS created_date_time timestamptz;
