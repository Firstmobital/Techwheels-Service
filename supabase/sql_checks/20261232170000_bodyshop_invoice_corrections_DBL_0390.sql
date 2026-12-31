-- Checks for DBL-0390 (read only). Every row must say true.
SELECT 'every corrected invoice is on its card' AS check_name, NOT EXISTS (
  SELECT 1 FROM public.bodyshop_invoice_corrections k JOIN public.bodyshop_settlements s USING (repair_card_id)
   WHERE k.undone_at IS NULL AND (s.invoice_number, s.invoice_date, s.invoice_amount) IS DISTINCT FROM (k.invoice_number, k.invoice_date, k.invoice_amount)) AS ok
UNION ALL SELECT 'no invoice no. on two open files', NOT EXISTS (
  SELECT 1 FROM public.bodyshop_settlements s JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE c.overall_status <> 'cancelled' AND nullif(btrim(s.invoice_number), '') IS NOT NULL
   GROUP BY upper(btrim(s.invoice_number)) HAVING count(*) > 1)
UNION ALL SELECT 'no app access', NOT has_table_privilege('authenticated', 'public.bodyshop_invoice_corrections', 'SELECT');
