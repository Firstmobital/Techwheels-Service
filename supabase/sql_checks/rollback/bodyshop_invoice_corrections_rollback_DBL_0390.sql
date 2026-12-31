-- Rollback for DBL-0390. Puts the old invoice back only where the card still has what the correction wrote.
BEGIN;
SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true), set_config('bodyshop.insurance_recon_defer', '1', true),
       set_config('bodyshop.stage_reconcile_active', '1', true);
DO $do$
DECLARE x record; o public.bodyshop_settlements;
BEGIN
  FOR x IN SELECT k.id, k.why, k.before_values, s.id AS sid FROM public.bodyshop_invoice_corrections k JOIN public.bodyshop_settlements s USING (repair_card_id)
            WHERE k.undone_at IS NULL AND (s.invoice_number, s.invoice_date, s.invoice_amount) IS NOT DISTINCT FROM (k.invoice_number, k.invoice_date, k.invoice_amount)
            ORDER BY k.id DESC LOOP
    o := jsonb_populate_record(NULL::public.bodyshop_settlements, x.before_values);
    UPDATE public.bodyshop_settlements
       SET invoice_number = o.invoice_number, invoice_date = o.invoice_date, invoice_amount = o.invoice_amount, invoice_account = o.invoice_account,
           do_amount = CASE WHEN x.why LIKE 'DO %' THEN o.do_amount ELSE do_amount END,  -- one row also corrected the DO
           invoice_source = o.invoice_source, invoice_dms_amount_at_save = o.invoice_dms_amount_at_save,
           needs_accounts_review = o.needs_accounts_review, invoice_amount_variance_reason = o.invoice_amount_variance_reason, updated_at = now()
     WHERE id = x.sid;
    PERFORM public.recalc_bodyshop_settlement(x.sid);
    UPDATE public.bodyshop_invoice_corrections SET undone_at = now() WHERE id = x.id;
  END LOOP;
END $do$;
COMMIT;
