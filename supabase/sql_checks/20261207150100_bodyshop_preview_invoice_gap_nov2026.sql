WITH dms AS (
  SELECT upper(btrim(d.job_card_number)) AS jc,
         d.id AS dms_id,
         d.total_invoice_amount AS dms_amt,
         d.invoice_number AS dms_inv
    FROM public.psf_revenue_dms d
   WHERE lower(regexp_replace(btrim(COALESCE(d.sr_type, '')), '\s+', ' ', 'g')) = 'accident'
     AND COALESCE(d.invoice_status, '') <> 'Cancelled'
     AND d.total_invoice_amount IS NOT NULL
     AND d.invoice_date BETWEEN '2026-11-01' AND '2026-11-30'
),
rc AS (
  SELECT upper(btrim(c.job_card_no)) AS jc,
         c.id AS card_id,
         c.billed_amount AS rc_amt,
         s.invoice_number AS rc_inv
    FROM public.bodyshop_repair_cards c
    JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
     AND c.billed_amount IS NOT NULL AND c.billed_amount > 0
     AND s.invoice_date BETWEEN '2026-11-01' AND '2026-11-30'
)
SELECT round((SELECT sum(dms_amt) FROM dms) - (SELECT sum(rc_amt) FROM rc), 2) AS invoice_gap,
       (SELECT count(*) FROM dms) AS dms_count,
       (SELECT count(*) FROM rc) AS rc_count;

SELECT d.jc, d.dms_inv, d.dms_amt, 'dms_only' AS side
  FROM dms d LEFT JOIN rc r ON r.jc = d.jc WHERE r.jc IS NULL;

SELECT r.jc, r.rc_inv, r.rc_amt, 'rc_only' AS side
  FROM rc r LEFT JOIN dms d ON d.jc = r.jc WHERE d.jc IS NULL;

SELECT d.jc, d.dms_amt, r.rc_amt, round(d.dms_amt - r.rc_amt, 2) AS diff
  FROM dms d JOIN rc r ON r.jc = d.jc
 WHERE abs(d.dms_amt - r.rc_amt) > 0.5;