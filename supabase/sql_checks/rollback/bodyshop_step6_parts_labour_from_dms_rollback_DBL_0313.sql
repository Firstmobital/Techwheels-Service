-- Rollback DBL-0313: clear the two step-6 fields again on the 12 cards (the step is not moved back
-- automatically; use the tracker's "send back" if a car must return to step 6).
UPDATE public.bodyshop_repair_cards
   SET reinspection_parts_entry_done = false, reinspection_final_labour_amount = NULL
 WHERE id IN (1594, 1644, 1646, 1825, 1856, 1222, 1848, 1834, 1708, 1841, 1833, 1859);
