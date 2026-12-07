-- Informational: November 2026 Accident DMS invoice population (Preview DMS KPI scope).

WITH accident_dms AS (
  SELECT d.id,
         d.total_invoice_amount::numeric AS amt,
         lower(regexp_replace(btrim(COALESCE(d.sr_type, '')), '\s+', ' ', 'g')) AS sr_norm
    FROM public.psf_revenue_dms d
   WHERE COALESCE(d.invoice_status, '') <> 'Cancelled'
     AND d.total_invoice_amount IS NOT NULL
     AND d.invoice_date >= '2026-11-01'
     AND d.invoice_date <= '2026-11-30'
)
SELECT count(*)::int AS dms_invoice_count,
       round(sum(amt)::numeric, 2) AS dms_invoice_total
  FROM accident_dms
 WHERE sr_norm = 'accident';

-- Billed repair cards with settlement invoice dated Nov 2026 (card billed_amount authority).
SELECT count(*)::int AS billed_cards_nov_invoice,
       round(sum(c.billed_amount)::numeric, 2) AS billed_total
  FROM public.bodyshop_repair_cards c
  JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
 WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
   AND c.billed_amount IS NOT NULL AND c.billed_amount > 0
   AND s.invoice_date >= '2026-11-01'
   AND s.invoice_date <= '2026-11-30';