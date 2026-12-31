-- DBL-0387: invoice no., date and amount for repair files that have none, from the DMS accident invoice export.
--
-- 1. bodyshop_invoice_fill          : one row per repair card, what the export says. Customer data, so the rows are NOT in this file
--                                     (the repository is public).
-- 2. recalc_bodyshop_settlement     : the share of the customer of an old job (DBL-0383/0385) counts as settled. The car left before the
--                                     app and its receipts are not in the app, so bill minus DO must not come up as a customer due.
-- 3. _bodyshop_fill_missing_invoices: writes the rows, only where the card has no invoice no., date and amount.

CREATE TABLE IF NOT EXISTS public.bodyshop_invoice_fill (
  repair_card_id integer PRIMARY KEY REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  invoice_number text NOT NULL UNIQUE,
  invoice_date   date NOT NULL,
  invoice_amount numeric(14,2) NOT NULL CHECK (invoice_amount > 0),
  source         text NOT NULL,
  filled_at      timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.bodyshop_invoice_fill ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_invoice_fill FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.bodyshop_invoice_fill IS 'DBL-0387: invoices of a DMS export for cards that had none. filled_at = written to bodyshop_settlements.';

DO $do$
DECLARE d text; a text := '    WHEN v_pay_type = ''foc'' AND v_h.invoice_amount IS NOT NULL THEN 0' || chr(10);
BEGIN
  d := pg_get_functiondef('public.recalc_bodyshop_settlement(bigint)'::regprocedure);
  IF d !~ 'bodyshop_old_job_files' THEN
    IF length(d) - length(replace(d, a, '')) <> length(a) THEN RAISE EXCEPTION 'DBL-0387: recalc_bodyshop_settlement has changed'; END IF;
    EXECUTE replace(d, a, a
      || '    -- DBL-0387: old job from before the app, its customer receipts are not here' || chr(10)
      || '    WHEN v_h.invoice_amount IS NOT NULL AND EXISTS (SELECT 1 FROM public.bodyshop_old_job_files o' || chr(10)
      || '                                                     WHERE o.repair_card_id = v_h.repair_card_id AND o.undone_at IS NULL) THEN 0' || chr(10));
  END IF;
END $do$;
CREATE INDEX IF NOT EXISTS ix_bodyshop_old_job_files_card ON public.bodyshop_old_job_files (repair_card_id);

CREATE OR REPLACE FUNCTION public._bodyshop_fill_missing_invoices()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE x record; v_set bigint; n integer := 0;
BEGIN
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
  PERFORM set_config('bodyshop.stage_reconcile_active', '1', true);
  FOR x IN SELECT f.* FROM public.bodyshop_invoice_fill f WHERE f.filled_at IS NULL ORDER BY f.repair_card_id LOOP
    UPDATE public.bodyshop_settlements s
       SET invoice_number = x.invoice_number, invoice_date = x.invoice_date, invoice_amount = x.invoice_amount,
           invoice_source = 'psf_revenue_dms', invoice_dms_amount_at_save = x.invoice_amount,
           updated_by = 'dms-invoice-file@system', updated_at = now()
     WHERE s.repair_card_id = x.repair_card_id
       AND nullif(btrim(s.invoice_number), '') IS NULL AND s.invoice_date IS NULL AND s.invoice_amount IS NULL
    RETURNING s.id INTO v_set;
    CONTINUE WHEN NOT FOUND;
    PERFORM public.recalc_bodyshop_settlement(v_set);
    UPDATE public.bodyshop_invoice_fill SET filled_at = now() WHERE repair_card_id = x.repair_card_id;
    n := n + 1;
  END LOOP;
  PERFORM set_config('bodyshop.stage_reconcile_active', '0', true);
  PERFORM set_config('bodyshop.insurance_recon_defer', '0', true);
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '0', true);
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public._bodyshop_fill_missing_invoices() FROM PUBLIC, anon, authenticated;
