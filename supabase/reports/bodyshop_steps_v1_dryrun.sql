-- Bodyshop Repair Tracker 9 steps — DRY RUN (read-only; safe on production as it is today).
-- Shows what migrations 20261217100000 + 20261217110000 will do, without changing anything.
-- Logic is inlined (the new functions don't exist yet).

WITH c AS (
  SELECT b.*,
         CASE lower(btrim(coalesce(b.customer_type, '')))
           WHEN 'individual' THEN 'insurance' WHEN 'firm' THEN 'insurance'
           WHEN 'cash' THEN 'cash' WHEN 'foc' THEN 'foc' END AS new_payment_type,
         coalesce(b.operational_stage, b.current_stage) AS st
  FROM public.bodyshop_repair_cards b
),
s AS (
  SELECT c.*,
    CASE WHEN c.new_payment_type IN ('cash', 'foc') THEN
           CASE WHEN st <= 5 THEN 1 WHEN st <= 7 THEN 2 WHEN st <= 13 THEN 5 WHEN st <= 15 THEN 7 ELSE 9 END
         ELSE
           CASE WHEN st <= 5 THEN 1 WHEN st <= 7 THEN 2 WHEN st = 8 THEN 3 WHEN st = 9 THEN 4
                WHEN st <= 13 THEN 5 WHEN st = 14 THEN 6 WHEN st = 15 THEN 7 WHEN st = 16 THEN 8 ELSE 9 END
    END AS new_step,
    (c.overall_status = 'active' AND c.st >= 17 AND c.delivered_at IS NULL
      AND coalesce(c.received_at, c.created_at) < timestamptz '2026-11-01 00:00:00+05:30') AS will_close
  FROM c
)
SELECT 'A. active cards per step (after closing stale cards)' AS section, 'step ' || new_step AS item, count(*) AS cars
  FROM s WHERE overall_status = 'active' AND NOT will_close GROUP BY new_step
UNION ALL
SELECT 'B. stale cards closed as Delivered', 'old stage ' || st, count(*) FROM s WHERE will_close GROUP BY st
UNION ALL
SELECT 'C. payment type (all cards)', coalesce(new_payment_type, '(empty → Data problems)'), count(*) FROM s GROUP BY new_payment_type
UNION ALL
SELECT 'D. old stage 7 → step 2 (Data problems)', 'cards', count(*) FROM s WHERE overall_status = 'active' AND st = 7
UNION ALL
SELECT 'E. data problems (active, after closing)', 'wrong-looking job card no.', count(*)
  FROM s WHERE overall_status = 'active' AND NOT will_close
   AND upper(btrim(coalesce(job_card_no, ''))) !~ '^JC-MBTPLT-JP[12]-[0-9]{4}-[0-9]{6}$'
UNION ALL
SELECT 'E. data problems (active, after closing)', 'payment type missing', count(*)
  FROM s WHERE overall_status = 'active' AND NOT will_close AND new_payment_type IS NULL
UNION ALL
SELECT 'E. data problems (active, after closing)', 'same car on two active cards (reg numbers)', count(*) FROM (
  SELECT regexp_replace(upper(reg_number), '[^A-Z0-9]', '', 'g') FROM s
   WHERE overall_status = 'active' AND NOT will_close AND coalesce(reg_number, '') <> ''
   GROUP BY 1 HAVING count(*) > 1) d
ORDER BY 1, 2;
