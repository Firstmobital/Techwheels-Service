-- Execution: This file can be run in one go.
-- DBL-0272 verification: cash customer liability without insurance DO.

-- 1) Helper present
SELECT CASE WHEN EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_card_payment_type'
) THEN 'ok bodyshop_card_payment_type' ELSE 'missing bodyshop_card_payment_type' END AS check_1;

-- 2) No cash invoiced card should have null kind when invoice > 0 (active or delivered)
SELECT count(*) AS cash_invoiced_kind_null
  FROM public.bodyshop_settlements s
  JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
 WHERE public.bodyshop_card_payment_type(c.id) = 'cash'
   AND coalesce(c.overall_status, '') <> 'cancelled'
   AND s.invoice_amount IS NOT NULL AND s.invoice_amount > 0
   AND s.customer_settlement_kind IS NULL;

-- 3) Card 1846 (RJ23 CH 0490) — golden case when present
SELECT c.id, c.reg_number, c.payment_type,
       s.invoice_amount, s.do_amount,
       s.customer_diff_amount, s.customer_settlement_kind,
       s.customer_remaining_amount, s.customer_payment_status
  FROM public.bodyshop_repair_cards c
  LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
 WHERE c.id = 1846;

-- 4) Population still broken (should be 0 rows): cash due blocked — kind none with zero posted and positive invoice
SELECT c.id, c.job_card_no, s.invoice_amount, s.do_amount,
       s.customer_settlement_kind, s.customer_posted_amount
  FROM public.bodyshop_settlements s
  JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
 WHERE public.bodyshop_card_payment_type(c.id) = 'cash'
   AND coalesce(c.overall_status, '') <> 'cancelled'
   AND s.invoice_amount > 0
   AND coalesce(s.customer_posted_amount, 0) = 0
   AND coalesce(s.customer_settlement_kind, '') = 'none'
   AND abs(coalesce(s.do_amount, 0) - s.invoice_amount) <= 0.5;