-- Accounts desk v2 — Phase 4 clean-up report, PRE-APPLY version.
--
-- Read-only SELECT for the production database as it is today, before the accounts desk v2
-- migrations. It gives the same categories as public.accounts_cleanup_report() (migration
-- 20261216100000) by mapping the old data the way the Phase 2 backfill will:
--   reference "DISCOUNT"            → round-off line (not counted as received)
--   payment_mode "other" (the rest) → legacy line
--   gate_pass_issued                → gatepass already out
--   valid Keep on Credit            → approved credit
--   every billed ₹0                 → no No-charge reason yet (the column doesn't exist yet)
--
-- Run it in the Supabase SQL editor and use "Download CSV". After the migrations are applied, use
-- the "Clean-up report (CSV)" button on the Accounts → Audit log tab instead (same columns, plus
-- desk status and gatepass date).
WITH lines AS (
  SELECT l.*,
         lower(btrim(COALESCE(l.reference, ''))) = 'discount' AS is_ro
    FROM public.accounts_mechanical_payment_lines l
), lt AS (
  SELECT reception_entry_id AS rid,
         COALESCE(sum(amount) FILTER (WHERE NOT is_ro), 0)::numeric(12,2) AS recv,
         COALESCE(sum(amount) FILTER (WHERE is_ro), 0)::numeric(12,2) AS ro
    FROM lines GROUP BY 1
), base AS (
  SELECT e.id AS rid, e.jc_number AS jc, e.reg_number AS vrn,
         COALESCE(NULLIF(btrim(e.sa_display_name), ''), NULLIF(btrim(e.sa_name), '')) AS sa,
         (e.invoice_done_at AT TIME ZONE 'Asia/Kolkata')::date AS done_on,
         NULLIF(btrim(inv.invoice_number), '') AS inv_no, inv.invoice_date AS inv_date,
         inv.billed_amount AS bill,
         COALESCE(lt.recv, 0)::numeric(12,2) AS recv, COALESCE(lt.ro, 0)::numeric(12,2) AS ro,
         (inv.billed_amount - COALESCE(lt.recv, 0))::numeric(12,2) AS gap,
         round(LEAST(inv.billed_amount * 0.02, 500), 2) AS lim,
         CASE WHEN COALESCE(e.gate_pass_issued, false) THEN COALESCE(NULLIF(btrim(e.gate_pass_number), ''), 'issued') END AS gp_no,
         public.accounts_mechanical_keep_on_credit_valid(inv.keep_on_credit, inv.keep_on_credit_reason,
           inv.keep_on_credit_approved_by, inv.keep_on_credit_approved_at) AS on_credit
    FROM public.accounts_mechanical_invoices inv
    JOIN public.service_reception_entries e ON e.id = inv.reception_entry_id
    LEFT JOIN lt ON lt.rid = inv.reception_entry_id
), jc_rows AS (
  SELECT 'received_over_billed'::text AS cat, b.*,
         format('Received ₹%s against a bill of ₹%s (₹%s over).', b.recv, b.bill, b.recv - b.bill) AS why
    FROM base b WHERE b.bill IS NOT NULL AND b.recv - b.bill >= 1
  UNION ALL
  SELECT 'received_over_billed_paisa', b.*,
         format('Received ₹%s against ₹%s: ₹%s over, rounding.', b.recv, b.bill, b.recv - b.bill)
    FROM base b WHERE b.bill IS NOT NULL AND b.recv > b.bill AND b.recv - b.bill < 1
  UNION ALL
  SELECT 'money_no_invoice_number', b.*, format('₹%s received, no invoice number.', b.recv)
    FROM base b WHERE b.recv > 0 AND b.inv_no IS NULL
  UNION ALL
  SELECT 'zero_bill_no_reason', b.*, 'Billed ₹0 and no No-charge reason.'
    FROM base b WHERE b.bill = 0
  UNION ALL
  SELECT 'gatepass_gap_over_limit', b.*,
         format('Gap ₹%s is above the new limit ₹%s%s.', b.gap, b.lim,
                CASE WHEN b.gp_no IS NOT NULL THEN ', gatepass ' || b.gp_no || ' already issued'
                     ELSE ', the old 2% rule allowed a gatepass' END
                || CASE WHEN b.ro > 0 THEN format(' (discount / round-off line ₹%s, counted as paid before)', b.ro) ELSE '' END)
    FROM base b
   WHERE b.bill > 0 AND b.gap > b.lim AND NOT b.on_credit
     AND (b.gp_no IS NOT NULL OR b.bill - b.recv - b.ro <= round(b.bill * 0.02, 2))
  UNION ALL
  SELECT 'round_off_not_booked', b.*,
         format('Gap ₹%s is within the limit ₹%s, round-off booked ₹%s.', b.gap, b.lim, b.ro)
    FROM base b WHERE b.bill > 0 AND b.gap > 0 AND b.gap <= b.lim AND b.ro < b.gap
), line_rows AS (
  SELECT CASE WHEN l.payment_mode = 'other' THEN 'legacy_payment_line' ELSE 'missing_reference' END AS cat,
         b.*, l.id AS lid,
         COALESCE(l.payment_received_date, (l.posted_at AT TIME ZONE 'Asia/Kolkata')::date) AS ldate,
         CASE WHEN l.payment_mode = 'other' THEN 'legacy' WHEN l.payment_mode = 'bank' THEN 'neft' ELSE l.payment_mode END AS lmode,
         l.payment_mode AS lorig, l.amount AS lamt, NULLIF(btrim(l.reference), '') AS lref, l.posted_by AS lby
    FROM lines l
    JOIN base b ON b.rid = l.reception_entry_id
   WHERE NOT l.is_ro
     AND (l.payment_mode = 'other'
          OR (l.payment_mode IN ('upi', 'card', 'bank', 'cheque') AND NULLIF(btrim(l.reference), '') IS NULL))
), all_rows AS (
  SELECT j.cat, j.rid, j.jc, j.vrn, j.sa, j.done_on, j.inv_no, j.inv_date, j.bill, j.recv, j.ro, j.gap, j.lim, j.gp_no,
         NULL::bigint AS lid, NULL::date AS ldate, NULL::text AS lmode, NULL::text AS lorig, NULL::numeric AS lamt,
         NULL::text AS lref, NULL::text AS lby, j.why
    FROM jc_rows j
  UNION ALL
  SELECT x.cat, x.rid, x.jc, x.vrn, x.sa, x.done_on, x.inv_no, x.inv_date, x.bill, x.recv, x.ro, x.gap, x.lim, x.gp_no,
         x.lid, x.ldate, x.lmode, x.lorig, x.lamt, x.lref, x.lby,
         CASE WHEN x.cat = 'legacy_payment_line'
              THEN format('₹%s line saved as "other"%s.', x.lamt, COALESCE(', reference "' || x.lref || '"', ', no reference'))
              ELSE format('₹%s %s line has no reference.', x.lamt, upper(x.lmode)) END
    FROM line_rows x
)
SELECT a.cat AS category,
       CASE a.cat
         WHEN 'received_over_billed' THEN 'Received more than billed'
         WHEN 'received_over_billed_paisa' THEN 'Received more than billed (under ₹1)'
         WHEN 'money_no_invoice_number' THEN 'Money received, no invoice number'
         WHEN 'zero_bill_no_reason' THEN 'Billed ₹0, no No-charge reason'
         WHEN 'gatepass_gap_over_limit' THEN 'Gap above new round-off limit'
         WHEN 'round_off_not_booked' THEN 'Round-off not booked'
         WHEN 'legacy_payment_line' THEN 'Legacy payment line (mode "other")'
         WHEN 'missing_reference' THEN 'Non-cash line without reference'
       END AS category_label,
       CASE a.cat
         WHEN 'received_over_billed' THEN 'Check the bill and the receipts. Void the wrong line and capture the right amount, or correct the billed amount (Fetch from DMS).'
         WHEN 'received_over_billed_paisa' THEN 'Usually paisa rounding. Correct the billed amount to the DMS figure, or leave it and note it.'
         WHEN 'money_no_invoice_number' THEN 'Enter the DMS invoice number in Capture → Invoice details. The gatepass stays blocked until it is there.'
         WHEN 'zero_bill_no_reason' THEN 'SA picks a No-charge reason in Service Advisor, or enters the real bill if ₹0 is wrong.'
         WHEN 'gatepass_gap_over_limit' THEN 'If a discount was agreed, correct the bill in DMS and re-fetch it; otherwise collect the balance or raise Request credit.'
         WHEN 'round_off_not_booked' THEN 'Open Capture and Save with no new line: the round-off is booked automatically.'
         WHEN 'legacy_payment_line' THEN 'Find the real mode. Void the line and capture it again with the right mode and reference.'
         WHEN 'missing_reference' THEN 'Find the transaction ID / UTR / cheque number. Void the line and capture it again with the reference.'
       END AS suggested_action,
       a.rid AS reception_entry_id, a.jc AS jc_number, a.vrn AS reg_number, a.sa AS sa_name, a.done_on AS mark_done_on,
       a.inv_no AS invoice_number, a.inv_date AS invoice_date, a.bill AS billed, a.recv AS received, a.ro AS round_off,
       a.gap, a.lim AS round_off_limit, a.gp_no AS gp_number,
       a.lid AS line_id, a.ldate AS line_date, a.lmode AS line_mode, a.lorig AS line_original_mode,
       a.lamt AS line_amount, a.lref AS line_reference, a.lby AS line_posted_by, a.why AS detail
  FROM all_rows a
 ORDER BY array_position(ARRAY['received_over_billed', 'money_no_invoice_number', 'gatepass_gap_over_limit',
                               'zero_bill_no_reason', 'missing_reference', 'legacy_payment_line',
                               'round_off_not_booked', 'received_over_billed_paisa'], a.cat),
          a.done_on DESC NULLS LAST, a.jc, a.lid;
