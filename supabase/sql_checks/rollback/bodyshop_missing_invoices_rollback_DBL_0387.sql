-- Rollback for DBL-0387. Takes the invoice off a card only where it is still what this change wrote. The list stays, so it can be filled again.
BEGIN;
SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true), set_config('bodyshop.insurance_recon_defer', '1', true),
       set_config('bodyshop.stage_reconcile_active', '1', true);
DO $do$
DECLARE x record; d text;
BEGIN
  FOR x IN SELECT s.id, f.repair_card_id FROM public.bodyshop_invoice_fill f JOIN public.bodyshop_settlements s USING (repair_card_id)
            WHERE f.filled_at IS NOT NULL AND (s.invoice_number, s.invoice_date, s.invoice_amount) IS NOT DISTINCT FROM (f.invoice_number, f.invoice_date, f.invoice_amount) LOOP
    UPDATE public.bodyshop_settlements
       SET invoice_number = NULL, invoice_date = NULL, invoice_amount = NULL, invoice_source = NULL, invoice_dms_amount_at_save = NULL,
           customer_diff_amount = NULL, updated_at = now()
     WHERE id = x.id;
    PERFORM public.recalc_bodyshop_settlement(x.id);
    UPDATE public.bodyshop_invoice_fill SET filled_at = NULL WHERE repair_card_id = x.repair_card_id;
  END LOOP;
  d := pg_get_functiondef('public.recalc_bodyshop_settlement(bigint)'::regprocedure);
  EXECUTE regexp_replace(d, '    -- DBL-0387: old job[^\n]*\n[^\n]*\n[^\n]*THEN 0\n', '');
END $do$;
DROP FUNCTION IF EXISTS public._bodyshop_fill_missing_invoices();
COMMIT;
