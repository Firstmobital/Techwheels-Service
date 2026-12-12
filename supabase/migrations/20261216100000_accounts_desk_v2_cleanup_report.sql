-- Accounts desk v2 — Phase 4: clean-up report.
--
-- Read-only. Lists the existing mechanical job cards and payment lines that do not fit the v2 rules,
-- so Accounts can fix them one by one through the normal screens (void + recapture, invoice number,
-- No-charge reason, credit request). Nothing is changed by this function.
--
-- Apply after 20261214100000 / 20261214110000 (it reads round_off / legacy lines, voided_at,
-- no_charge_reason, desk_status and accounts_gatepasses).
--
-- Categories (one row per job card, except the two line categories, which are one row per line):
--   received_over_billed        received (excl. round-off, voided) > billed by ₹1 or more
--   received_over_billed_paisa  received > billed by less than ₹1 (rounding)
--   money_no_invoice_number     money received but no invoice number
--   zero_bill_no_reason         billed ₹0 with no No-charge reason
--   gatepass_gap_over_limit     the old 2% rule allowed a gatepass (or one is already out),
--                               but the gap is above the new limit and there is no approved credit
--   round_off_not_booked        gap within the new limit but no round-off line yet
--   legacy_payment_line         a line whose old mode ("other") could not be mapped
--   missing_reference           a UPI / card / NEFT / cheque line with no reference

CREATE OR REPLACE FUNCTION public.accounts_cleanup_report()
RETURNS TABLE (
  category text,
  category_label text,
  suggested_action text,
  reception_entry_id bigint,
  jc_number text,
  reg_number text,
  sa_name text,
  mark_done_on date,
  invoice_number text,
  invoice_date date,
  billed numeric,
  received numeric,
  round_off numeric,
  gap numeric,
  round_off_limit numeric,
  desk_status text,
  gp_number text,
  gatepass_issued_on date,
  line_id bigint,
  line_date date,
  line_mode text,
  line_original_mode text,
  line_amount numeric,
  line_reference text,
  line_posted_by text,
  detail text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH s AS (
    SELECT st.round_off_pct, st.round_off_cap FROM public.accounts_settings st LIMIT 1
  ), lt AS (
    SELECT l.reception_entry_id AS rid,
           COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode <> 'round_off'), 0)::numeric(12,2) AS recv,
           COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode = 'round_off'), 0)::numeric(12,2) AS ro
      FROM public.accounts_mechanical_payment_lines l
     WHERE l.voided_at IS NULL
     GROUP BY l.reception_entry_id
  ), base AS (
    SELECT e.id AS rid, e.jc_number AS jc, e.reg_number AS vrn,
           COALESCE(NULLIF(btrim(e.sa_display_name), ''), NULLIF(btrim(e.sa_name), '')) AS sa,
           (e.invoice_done_at AT TIME ZONE 'Asia/Kolkata')::date AS done_on,
           NULLIF(btrim(inv.invoice_number), '') AS inv_no, inv.invoice_date AS inv_date,
           inv.billed_amount AS bill,
           COALESCE(lt.recv, 0)::numeric(12,2) AS recv, COALESCE(lt.ro, 0)::numeric(12,2) AS ro,
           (inv.billed_amount - COALESCE(lt.recv, 0))::numeric(12,2) AS gap,
           round(LEAST(inv.billed_amount * s.round_off_pct / 100, s.round_off_cap), 2) AS lim,
           inv.no_charge_reason AS nc,
           COALESCE(inv.desk_status::text, 'awaiting_payment') AS dstat,
           gp.gp_number AS gp_no, (gp.issued_at AT TIME ZONE 'Asia/Kolkata')::date AS gp_on,
           EXISTS (SELECT 1 FROM public.accounts_credit_requests r
                    WHERE r.reception_entry_id = e.id AND r.status = 'approved') AS on_credit
      FROM public.accounts_mechanical_invoices inv
      JOIN public.service_reception_entries e ON e.id = inv.reception_entry_id
      CROSS JOIN s
      LEFT JOIN lt ON lt.rid = inv.reception_entry_id
      LEFT JOIN LATERAL (
        SELECT g.gp_number, g.issued_at FROM public.accounts_gatepasses g
         WHERE g.reception_entry_id = e.id AND g.cancelled_at IS NULL
         ORDER BY g.issued_at DESC LIMIT 1
      ) gp ON true
  ), jc_rows AS (
    SELECT 'received_over_billed'::text AS cat, b.*,
           format('Received ₹%s against a bill of ₹%s (₹%s over).', b.recv, b.bill, b.recv - b.bill) AS why
      FROM base b WHERE b.bill IS NOT NULL AND b.recv - b.bill >= 1
    UNION ALL
    SELECT 'received_over_billed_paisa', b.*,
           format('Received ₹%s against ₹%s: ₹%s over, rounding.', b.recv, b.bill, b.recv - b.bill)
      FROM base b WHERE b.bill IS NOT NULL AND b.recv > b.bill AND b.recv - b.bill < 1
    UNION ALL
    SELECT 'money_no_invoice_number', b.*,
           format('₹%s received, no invoice number.', b.recv)
      FROM base b WHERE b.recv > 0 AND b.inv_no IS NULL
    UNION ALL
    SELECT 'zero_bill_no_reason', b.*,
           'Billed ₹0 and no No-charge reason.'
      FROM base b WHERE b.bill = 0 AND b.nc IS NULL
    UNION ALL
    SELECT 'gatepass_gap_over_limit', b.*,
           format('Gap ₹%s is above the new limit ₹%s%s.', b.gap, b.lim,
                  CASE WHEN b.gp_no IS NOT NULL THEN ', gatepass ' || b.gp_no || ' already issued'
                       ELSE ', the old 2% rule allowed a gatepass' END
                || CASE WHEN b.ro > 0 THEN format(' (discount / round-off line ₹%s, counted as paid before)', b.ro) ELSE '' END)
      FROM base b
     WHERE b.bill > 0 AND b.gap > b.lim AND NOT b.on_credit
       AND (b.gp_no IS NOT NULL
            OR b.bill - b.recv - b.ro <= round(b.bill * 0.02, 2))  -- old rule: paid (round-off counted) or short by ≤ 2%
    UNION ALL
    SELECT 'round_off_not_booked', b.*,
           format('Gap ₹%s is within the limit ₹%s, round-off booked ₹%s.', b.gap, b.lim, b.ro)
      FROM base b WHERE b.bill > 0 AND b.gap > 0 AND b.gap <= b.lim AND b.ro < b.gap
  ), line_rows AS (
    SELECT CASE WHEN l.payment_mode = 'legacy' THEN 'legacy_payment_line' ELSE 'missing_reference' END AS cat,
           b.*, l.id AS lid,
           public.accounts_mechanical_line_receipt_date(l.payment_received_date, l.posted_at) AS ldate,
           l.payment_mode AS lmode, l.legacy_mode AS lorig, l.amount AS lamt,
           NULLIF(btrim(l.reference), '') AS lref, l.posted_by AS lby
      FROM public.accounts_mechanical_payment_lines l
      JOIN base b ON b.rid = l.reception_entry_id
     WHERE l.voided_at IS NULL
       AND (l.payment_mode = 'legacy'
            OR (l.payment_mode IN ('upi', 'card', 'neft', 'cheque') AND NULLIF(btrim(l.reference), '') IS NULL))
  ), all_rows AS (
    SELECT j.cat, j.rid, j.jc, j.vrn, j.sa, j.done_on, j.inv_no, j.inv_date, j.bill, j.recv, j.ro, j.gap, j.lim,
           j.dstat, j.gp_no, j.gp_on, NULL::bigint AS lid, NULL::date AS ldate, NULL::text AS lmode, NULL::text AS lorig,
           NULL::numeric AS lamt, NULL::text AS lref, NULL::text AS lby, j.why
      FROM jc_rows j
    UNION ALL
    SELECT x.cat, x.rid, x.jc, x.vrn, x.sa, x.done_on, x.inv_no, x.inv_date, x.bill, x.recv, x.ro, x.gap, x.lim,
           x.dstat, x.gp_no, x.gp_on, x.lid, x.ldate, x.lmode, x.lorig, x.lamt, x.lref, x.lby,
           CASE WHEN x.cat = 'legacy_payment_line'
                THEN format('₹%s line saved as "%s"%s.', x.lamt, COALESCE(x.lorig, 'other'),
                            COALESCE(', reference "' || x.lref || '"', ', no reference'))
                ELSE format('₹%s %s line has no reference.', x.lamt, upper(x.lmode)) END
      FROM line_rows x
  )
  SELECT a.cat,
         CASE a.cat
           WHEN 'received_over_billed' THEN 'Received more than billed'
           WHEN 'received_over_billed_paisa' THEN 'Received more than billed (under ₹1)'
           WHEN 'money_no_invoice_number' THEN 'Money received, no invoice number'
           WHEN 'zero_bill_no_reason' THEN 'Billed ₹0, no No-charge reason'
           WHEN 'gatepass_gap_over_limit' THEN 'Gap above new round-off limit'
           WHEN 'round_off_not_booked' THEN 'Round-off not booked'
           WHEN 'legacy_payment_line' THEN 'Legacy payment line (mode "other")'
           WHEN 'missing_reference' THEN 'Non-cash line without reference'
         END,
         CASE a.cat
           WHEN 'received_over_billed' THEN 'Check the bill and the receipts. Void the wrong line and capture the right amount, or correct the billed amount (Fetch from DMS).'
           WHEN 'received_over_billed_paisa' THEN 'Usually paisa rounding. Correct the billed amount to the DMS figure, or leave it and note it.'
           WHEN 'money_no_invoice_number' THEN 'Enter the DMS invoice number in Capture → Invoice details. The gatepass stays blocked until it is there.'
           WHEN 'zero_bill_no_reason' THEN 'SA picks a No-charge reason in Service Advisor, or enters the real bill if ₹0 is wrong.'
           WHEN 'gatepass_gap_over_limit' THEN 'If a discount was agreed, correct the bill in DMS and re-fetch it; otherwise collect the balance or raise Request credit.'
           WHEN 'round_off_not_booked' THEN 'Open Capture and Save with no new line: the round-off is booked automatically.'
           WHEN 'legacy_payment_line' THEN 'Find the real mode. Void the line and capture it again with the right mode and reference.'
           WHEN 'missing_reference' THEN 'Find the transaction ID / UTR / cheque number. Void the line and capture it again with the reference.'
         END,
         a.rid, a.jc, a.vrn, a.sa, a.done_on, a.inv_no, a.inv_date,
         a.bill, a.recv, a.ro, a.gap, a.lim, a.dstat, a.gp_no, a.gp_on,
         a.lid, a.ldate, a.lmode, a.lorig, a.lamt, a.lref, a.lby, a.why
    FROM all_rows a
   ORDER BY array_position(ARRAY['received_over_billed', 'money_no_invoice_number', 'gatepass_gap_over_limit',
                                 'zero_bill_no_reason', 'missing_reference', 'legacy_payment_line',
                                 'round_off_not_booked', 'received_over_billed_paisa'], a.cat),
            a.done_on DESC NULLS LAST, a.jc, a.lid;
END;
$$;

COMMENT ON FUNCTION public.accounts_cleanup_report() IS
  'Accounts desk v2 Phase 4: read-only list of job cards and payment lines that do not fit the v2 rules. Requires accounts view.';

REVOKE ALL ON FUNCTION public.accounts_cleanup_report() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounts_cleanup_report() TO authenticated, service_role;
