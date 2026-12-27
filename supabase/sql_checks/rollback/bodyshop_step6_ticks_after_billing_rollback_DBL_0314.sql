-- Rollback DBL-0314: clear the two step-6 fields on the 37 cards (no step change either way).
UPDATE public.bodyshop_repair_cards SET reinspection_parts_entry_done = false, reinspection_final_labour_amount = NULL
 WHERE id IN (713,1320,1367,1382,1376,1375,1387,1819,1615,1607,1417,1625,1640,1631,1627,1650,1694,1699,1703,1717,1736,1764,856,1095,1389,1402,1571,1458,1461,1596,1641,1658,1700,1705,1732,1816,1862);
