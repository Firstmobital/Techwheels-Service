-- Checks for DBL-0387 (read only). Every row must say true.
WITH f AS (
  SELECT f.*, s.invoice_number AS sn, s.invoice_date AS sd, s.invoice_amount AS sa, s.customer_remaining_amount AS cr, s.outstanding_amount AS o,
         s.insurance_due_amount AS due, c.job_card_no
    FROM public.bodyshop_invoice_fill f
    JOIN public.bodyshop_settlements s USING (repair_card_id)
    JOIN public.bodyshop_repair_cards c ON c.id = f.repair_card_id)
SELECT 'every invoice is on its card' AS check_name, NOT EXISTS (SELECT 1 FROM f WHERE filled_at IS NULL OR (sn, sd, sa) IS DISTINCT FROM (invoice_number, invoice_date, invoice_amount)) AS ok
UNION ALL SELECT 'no customer due on old jobs', NOT EXISTS (SELECT 1 FROM f WHERE coalesce(cr, 0) <> 0 OR coalesce(o, 0) <> coalesce(due, 0))
UNION ALL SELECT 'no invoice no. on two cards', NOT EXISTS (SELECT 1 FROM f JOIN public.bodyshop_settlements x ON upper(btrim(x.invoice_number)) = f.invoice_number AND x.repair_card_id <> f.repair_card_id)
UNION ALL SELECT 'no old job with insurance due and no invoice date', NOT EXISTS (
  SELECT 1 FROM public.bodyshop_old_job_files j JOIN public.bodyshop_settlements s USING (repair_card_id)
   WHERE j.undone_at IS NULL AND s.insurance_due_amount > 1 AND s.invoice_date IS NULL)
UNION ALL SELECT 'no app access', NOT has_table_privilege('authenticated', 'public.bodyshop_invoice_fill', 'SELECT')
  AND NOT has_function_privilege('authenticated', 'public._bodyshop_fill_missing_invoices()', 'EXECUTE');
