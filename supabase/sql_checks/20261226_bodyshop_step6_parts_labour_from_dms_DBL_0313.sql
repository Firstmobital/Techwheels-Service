-- DBL-0313 (data, one-time): step 6 re-inspection — fill "Parts entry done" and "Final labour amount"
-- from DMS for cars whose re-inspection is already recorded AND whose DMS job card is already closed
-- (job_card_closed_data: a job card closes in DMS only after parts entry; final_labour_amount is the
-- DMS labour). Owner asked on 26 Dec to move step-6 cars forward where the work is already done.
-- Only these 12 cards; only the two step-6 fields; only while still on step 6 with the fields empty.
-- The step then follows the card's own stage (normal app behaviour, same as saving in the app),
-- including the usual customer WhatsApp for the step reached.
-- Rollback: supabase/sql_checks/rollback/bodyshop_step6_parts_labour_from_dms_rollback_DBL_0313.sql
UPDATE public.bodyshop_repair_cards c
   SET reinspection_parts_entry_done = true,
       reinspection_final_labour_amount = k.final_labour_amount::numeric
  FROM (SELECT DISTINCT ON (job_card_number) job_card_number, final_labour_amount
          FROM public.job_card_closed_data ORDER BY job_card_number, created_at DESC) k
 WHERE k.job_card_number = c.job_card_no
   AND c.id IN (1594, 1644, 1646, 1825, 1856, 1222, 1848, 1834, 1708, 1841, 1833, 1859)
   AND c.step = 6 AND c.overall_status = 'active'
   AND lower(coalesce(c.reinspection_status, '')) = 'completed'
   AND NOT coalesce(c.reinspection_parts_entry_done, false)
   AND c.reinspection_final_labour_amount IS NULL
   AND k.final_labour_amount IS NOT NULL;
