-- Local stand-ins for the parts of production "Create from DMS" (DBL-0309) runs through.
ALTER TABLE public.service_reception_entries
  ADD COLUMN IF NOT EXISTS reg_number text, ADD COLUMN IF NOT EXISTS service_type text, ADD COLUMN IF NOT EXISTS sa_employee_code text,
  ADD COLUMN IF NOT EXISTS sa_name text, ADD COLUMN IF NOT EXISTS sa_display_name text, ADD COLUMN IF NOT EXISTS owner_name text,
  ADD COLUMN IF NOT EXISTS owner_phone text, ADD COLUMN IF NOT EXISTS source text, ADD COLUMN IF NOT EXISTS jc_number text,
  ADD COLUMN IF NOT EXISTS branch text, ADD COLUMN IF NOT EXISTS portal text, ADD COLUMN IF NOT EXISTS dealer_code text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
CREATE TABLE IF NOT EXISTS public.test_dms_live (jc text, invoice_number text, invoice_date date, amount numeric, account text);
DROP FUNCTION public.bodyshop_latest_live_dms_invoice(text);
CREATE FUNCTION public.bodyshop_latest_live_dms_invoice(p_job_card_no text)
RETURNS TABLE(invoice_number text, invoice_date date, total_invoice_amount numeric, account text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT * FROM (SELECT d.invoice_number, d.invoice_date, d.amount, d.account FROM public.test_dms_live d WHERE d.jc = p_job_card_no
    UNION ALL SELECT NULL, NULL, t.total_invoice_amount, NULL FROM public.test_dms_invoices t WHERE t.job_card_no = p_job_card_no) x LIMIT 1 $$;
CREATE OR REPLACE FUNCTION public._bodyshop_dms_bill_to_is_insurer(p_account text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(p_account, '') ILIKE 'the oriental insurance%' $$;
CREATE OR REPLACE FUNCTION public._bodyshop_dms_bill_to_is_unmapped_insurer(p_account text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(p_account, '') ILIKE '%assurance%' $$;
CREATE OR REPLACE FUNCTION public._bodyshop_dms_bill_to_is_retail_selfpay(p_account text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(p_account, '') ILIKE '%cash%' $$;
CREATE OR REPLACE FUNCTION public.bodyshop_insurer_strip_co(p_text text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT split_part(lower(p_text), ' c/o ', 1) $$;
CREATE OR REPLACE FUNCTION public.t_reception_makes_card() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO public.bodyshop_repair_cards (reception_entry_id, job_card_no, reg_number, customer_name, customer_phone, branch, current_stage, current_stage_name, overall_status, received_at)
  VALUES (NEW.id, NEW.jc_number, NEW.reg_number, NEW.owner_name, NEW.owner_phone, NEW.branch, 1, 'Vehicle Receiving', 'active', NEW.created_at);
  RETURN NEW;
END $$;
-- as production: the invoice lands on the card, then the old stage jumps to 16
CREATE OR REPLACE FUNCTION public.t_card_gets_invoice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount, invoice_account, invoice_source)
  SELECT NEW.id, NEW.job_card_no, d.invoice_number, d.invoice_date, d.amount, d.account, 'psf_revenue_dms' FROM public.test_dms_live d WHERE d.jc = NEW.job_card_no;
  UPDATE public.bodyshop_repair_cards SET billed_amount = 1, current_stage = 16 WHERE id = NEW.id;
  RETURN NEW;
END $$;
