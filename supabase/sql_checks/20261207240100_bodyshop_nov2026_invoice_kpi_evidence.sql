-- November 2026 Accident invoice KPI evidence (run as one script; CTEs per statement).

\pset footer off

WITH dms AS (
  SELECT upper(btrim(d.job_card_number)) AS jc,
         d.id AS dms_id,
         d.invoice_number AS dms_inv,
         d.invoice_date AS dms_date,
         d.total_invoice_amount::numeric AS dms_amt
    FROM public.psf_revenue_dms d
   WHERE lower(regexp_replace(btrim(COALESCE(d.sr_type, '')), '\s+', ' ', 'g')) = 'accident'
     AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
     AND d.total_invoice_amount IS NOT NULL
     AND NULLIF(btrim(d.invoice_number), '') IS NOT NULL
     AND d.invoice_date >= '2026-11-01'
     AND d.invoice_date <= '2026-11-30'
),
dms_live_latest AS (
  SELECT DISTINCT ON (jc) jc, dms_id, dms_inv, dms_date, dms_amt
  FROM dms
  ORDER BY jc, dms_date DESC NULLS LAST, dms_id DESC
),
rc AS (
  SELECT upper(btrim(c.job_card_no)) AS jc,
         c.id AS card_id,
         c.billed_amount::numeric AS rc_amt,
         s.invoice_number AS rc_inv,
         s.invoice_date AS rc_date,
         s.invoice_source,
         s.needs_accounts_review
    FROM public.bodyshop_repair_cards c
    JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
     AND c.billed_amount IS NOT NULL AND c.billed_amount > 0
     AND s.invoice_date >= '2026-11-01'
     AND s.invoice_date <= '2026-11-30'
)
SELECT 'KPI_TOTALS' AS section,
       (SELECT count(*) FROM dms_live_latest) AS dms_invoice_count,
       round(coalesce((SELECT sum(dms_amt) FROM dms_live_latest), 0), 2) AS dms_invoice_total,
       (SELECT count(*) FROM rc) AS repair_card_invoice_count,
       round(coalesce((SELECT sum(rc_amt) FROM rc), 0), 2) AS repair_card_invoice_total,
       round(
         coalesce((SELECT sum(dms_amt) FROM dms_live_latest), 0)
         - coalesce((SELECT sum(rc_amt) FROM rc), 0),
         2
       ) AS invoice_difference;

WITH dms AS (
  SELECT upper(btrim(d.job_card_number)) AS jc,
         d.id AS dms_id,
         d.invoice_number AS dms_inv,
         d.invoice_date AS dms_date,
         d.total_invoice_amount::numeric AS dms_amt
    FROM public.psf_revenue_dms d
   WHERE lower(regexp_replace(btrim(COALESCE(d.sr_type, '')), '\s+', ' ', 'g')) = 'accident'
     AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
     AND d.total_invoice_amount IS NOT NULL
     AND NULLIF(btrim(d.invoice_number), '') IS NOT NULL
     AND d.invoice_date >= '2026-11-01'
     AND d.invoice_date <= '2026-11-30'
),
dms_live_latest AS (
  SELECT DISTINCT ON (jc) jc, dms_id, dms_inv, dms_date, dms_amt
  FROM dms
  ORDER BY jc, dms_date DESC NULLS LAST, dms_id DESC
),
rc AS (
  SELECT upper(btrim(c.job_card_no)) AS jc,
         c.billed_amount::numeric AS rc_amt,
         s.invoice_number AS rc_inv,
         s.invoice_date AS rc_date,
         s.invoice_source,
         s.needs_accounts_review
    FROM public.bodyshop_repair_cards c
    JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
     AND c.billed_amount IS NOT NULL AND c.billed_amount > 0
     AND s.invoice_date >= '2026-11-01'
     AND s.invoice_date <= '2026-11-30'
)
SELECT 'DMS_ONLY_NO_CARD' AS reason, d.jc, d.dms_inv, d.dms_date, d.dms_amt
  FROM dms_live_latest d
 WHERE NOT EXISTS (SELECT 1 FROM rc r WHERE r.jc = d.jc)
 ORDER BY d.jc;

WITH dms AS (
  SELECT upper(btrim(d.job_card_number)) AS jc
    FROM public.psf_revenue_dms d
   WHERE lower(regexp_replace(btrim(COALESCE(d.sr_type, '')), '\s+', ' ', 'g')) = 'accident'
     AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
     AND d.total_invoice_amount IS NOT NULL
     AND NULLIF(btrim(d.invoice_number), '') IS NOT NULL
     AND d.invoice_date >= '2026-11-01'
     AND d.invoice_date <= '2026-11-30'
),
dms_live_latest AS (
  SELECT DISTINCT ON (upper(btrim(d.job_card_number)))
    upper(btrim(d.job_card_number)) AS jc
  FROM public.psf_revenue_dms d
  WHERE lower(regexp_replace(btrim(COALESCE(d.sr_type, '')), '\s+', ' ', 'g')) = 'accident'
     AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
     AND d.total_invoice_amount IS NOT NULL
     AND d.invoice_date BETWEEN '2026-11-01' AND '2026-11-30'
  ORDER BY upper(btrim(d.job_card_number)), d.invoice_date DESC NULLS LAST, d.id DESC
),
rc AS (
  SELECT upper(btrim(c.job_card_no)) AS jc,
         c.billed_amount::numeric AS rc_amt,
         s.invoice_number AS rc_inv,
         s.invoice_date AS rc_date,
         s.invoice_source,
         s.needs_accounts_review
    FROM public.bodyshop_repair_cards c
    JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
     AND c.billed_amount > 0
     AND s.invoice_date BETWEEN '2026-11-01' AND '2026-11-30'
)
SELECT 'CARD_ONLY_NO_DMS' AS reason, r.jc, r.rc_inv, r.rc_date, r.rc_amt, r.invoice_source, r.needs_accounts_review
  FROM rc r
 WHERE NOT EXISTS (SELECT 1 FROM dms_live_latest d WHERE d.jc = r.jc)
 ORDER BY r.jc;

WITH dms AS (
  SELECT upper(btrim(d.job_card_number)) AS jc,
         d.id AS dms_id,
         d.invoice_number AS dms_inv,
         d.invoice_date AS dms_date,
         d.total_invoice_amount::numeric AS dms_amt
    FROM public.psf_revenue_dms d
   WHERE lower(regexp_replace(btrim(COALESCE(d.sr_type, '')), '\s+', ' ', 'g')) = 'accident'
     AND NOT public._bodyshop_dms_invoice_is_cancelled(d.invoice_status)
     AND d.total_invoice_amount IS NOT NULL
     AND NULLIF(btrim(d.invoice_number), '') IS NOT NULL
     AND d.invoice_date >= '2026-11-01'
     AND d.invoice_date <= '2026-11-30'
),
dms_live_latest AS (
  SELECT DISTINCT ON (jc) jc, dms_inv, dms_amt
  FROM dms
  ORDER BY jc, dms_date DESC NULLS LAST, dms_id DESC
),
rc AS (
  SELECT upper(btrim(c.job_card_no)) AS jc,
         c.billed_amount::numeric AS rc_amt,
         s.invoice_number AS rc_inv,
         s.invoice_source,
         s.needs_accounts_review
    FROM public.bodyshop_repair_cards c
    JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
     AND c.billed_amount > 0
     AND s.invoice_date BETWEEN '2026-11-01' AND '2026-11-30'
)
SELECT 'MISMATCH' AS reason,
       d.jc,
       d.dms_inv,
       r.rc_inv,
       d.dms_amt,
       r.rc_amt,
       round(d.dms_amt - r.rc_amt, 2) AS diff,
       r.invoice_source,
       r.needs_accounts_review
  FROM dms_live_latest d
  JOIN rc r ON r.jc = d.jc
 WHERE abs(d.dms_amt - r.rc_amt) > 0.5
    OR upper(btrim(coalesce(d.dms_inv, ''))) IS DISTINCT FROM upper(btrim(coalesce(r.rc_inv, '')))
 ORDER BY abs(d.dms_amt - r.rc_amt) DESC NULLS LAST;