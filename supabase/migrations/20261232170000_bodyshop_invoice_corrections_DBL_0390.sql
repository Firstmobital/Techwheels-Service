-- DBL-0390: list of wrong invoices on repair files that were corrected to the DMS invoice, with the old values.
-- The rows hold customer data, so they are only in the database (the repository is public).
CREATE TABLE IF NOT EXISTS public.bodyshop_invoice_corrections (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  invoice_number text NOT NULL,
  invoice_date   date NOT NULL,
  invoice_amount numeric(14,2) NOT NULL,
  before_values  jsonb NOT NULL,
  why            text NOT NULL,
  corrected_at   timestamptz NOT NULL DEFAULT now(),
  undone_at      timestamptz
);
CREATE INDEX IF NOT EXISTS ix_bodyshop_invoice_corrections_card ON public.bodyshop_invoice_corrections (repair_card_id);
ALTER TABLE public.bodyshop_invoice_corrections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_invoice_corrections FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.bodyshop_invoice_corrections IS 'DBL-0390: invoices corrected to the DMS invoice. before_values = the settlement row before the change.';
