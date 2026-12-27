-- DBL-0314 (data, one-time, owner request 27 Dec): cars already past step 6 with the invoice made
-- but "Parts entry done" / "Final labour amount" never ticked get both from the DMS closed job card
-- (job_card_closed_data.final_labour_amount). 37 cards. No step change, no customer message (dry run).
-- Step-6 cars were not touched: none of them has an invoice yet.
-- Rollback: supabase/sql_checks/rollback/bodyshop_step6_ticks_after_billing_rollback_DBL_0314.sql
UPDATE public.bodyshop_repair_cards c
   SET reinspection_parts_entry_done = true,
       reinspection_final_labour_amount = round(k.final_labour_amount::numeric, 2)
  FROM (SELECT DISTINCT ON (job_card_number) job_card_number, final_labour_amount
          FROM public.job_card_closed_data ORDER BY job_card_number, created_at DESC) k
  JOIN public.bodyshop_settlements s ON true
 WHERE k.job_card_number = c.job_card_no AND s.repair_card_id = c.id AND s.invoice_number IS NOT NULL
   AND c.overall_status = 'active' AND c.step > 6 AND public.bodyshop_step_applies(6, c.payment_type)
   AND (NOT coalesce(c.reinspection_parts_entry_done, false) OR c.reinspection_final_labour_amount IS NULL)
   AND k.final_labour_amount IS NOT NULL;
-- cards changed on production 2026-12-27: 713,1320,1367,1382,1376,1375,1387,1819,1615,1607,1417,1625,1640,1631,1627,1650,1694,1699,1703,1717,1736,1764,856,1095,1389,1402,1571,1458,1461,1596,1641,1658,1700,1705,1732,1816,1862
