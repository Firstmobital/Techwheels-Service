-- Paired read-only checks for DBL-0382 (claim corrections and Universal Sompo payment matching).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.

-- 1. RLS is on and the app roles cannot read the table. Expected: true, false, false.
SELECT c.relrowsecurity AS rls,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_can_read,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_can_read
  FROM pg_class c WHERE c.oid = 'public.bodyshop_card_claim_corrections'::regclass;

-- 2. Corrected cards still hold the corrected values. Expected right after apply: 132 rows, 132 the same.
--    Fewer "same" later means that someone edited a card since.
SELECT count(*) AS rows,
       count(*) FILTER (WHERE c.claim_intimation_no IS NOT DISTINCT FROM k.new_claim_no
                          AND c.insurance_policy_no IS NOT DISTINCT FROM k.new_policy_no
                          AND c.insurance_company IS NOT DISTINCT FROM k.new_insurance_company) AS same
  FROM public.bodyshop_card_claim_corrections k JOIN public.bodyshop_repair_cards c ON c.id = k.repair_card_id
 WHERE k.batch = 'DBL-0382';

-- 3. No Universal Sompo claim keeps its /0000n for matching. Expected: 0.
SELECT count(*) AS sompo_with_suffix FROM public._payment_inbox_cards() WHERE claim_norm ~ '^CL\d{8}[^0-9A-Za-z]*0000\d$';

-- 4. Insurer payments by state.
SELECT state, is_batch, count(*) AS payments, sum(net_amount) AS amount
  FROM public._payment_inbox_disbursement_rows() GROUP BY 1, 2 ORDER BY 1, 2;
