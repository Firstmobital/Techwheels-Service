import type { DateRange } from '../components/DateRangeFilter'
import {
  insuranceReconAdvisedAmounts,
  insuranceReconFinancialDedupActive,
  type InsuranceReconGapRow,
} from './insuranceReconAudit'
import type { InvoiceRecoveryPreviewRow, RecoveryPreviewPeriod } from './bodyshopRecoveryPreview'
import { invoiceInPeriod } from './bodyshopRecoveryPreview'

export type ArKpiFocus =
  | 'all'
  | 'invoiced'
  | 'insurance_recovery'
  | 'total_recovery'
  | 'outstanding'
  | 'unverified'
  | 'adjustments'
  | 'exceptions'

export type RecoveryPreviewListFilters = {
  branch: string
  insurer: string
  sa: string
  search: string
  showHistorical: boolean
}

export type ArComponentTotals = {
  main: number
  gst: number
  tds: number
  total: number
}

export type RecoveryPreviewArDashboard = {
  population_row_count: number
  primary_card_count: number
  invoiced: {
    dms_total: number
    repair_card_total: number
    difference: number
    dms_invoice_count: number
  }
  insurance_recovery: {
    ledger_posted: ArComponentTotals
    mailbox_validated_advice: ArComponentTotals
    component_gap: ArComponentTotals
    validated_claim_rows: number
  }
  total_recovery: {
    insurance_settlement: number
    customer_receipts: number
    customer_refunds: number
    total: number
  }
  outstanding: {
    insurance_due: number
    customer_due: number
    total_outstanding: number
  }
  unverified_balance: number
  approved_adjustments: number
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

export function periodFromDateRange(range: DateRange): RecoveryPreviewPeriod {
  return {
    invoice_date_from: range.from,
    invoice_date_to: range.to,
  }
}

export function matchesListFilters(
  row: InvoiceRecoveryPreviewRow,
  filters: RecoveryPreviewListFilters,
): boolean {
  if (!filters.showHistorical && row.scope === 'historical_dms') return false
  if (filters.branch !== 'all' && (row.branch ?? '') !== filters.branch) return false
  if (filters.insurer !== 'all' && (row.insurance_company ?? '') !== filters.insurer) return false
  if (filters.sa !== 'all' && (row.sa_name ?? '') !== filters.sa) return false
  const q = filters.search.trim().toLowerCase()
  if (q) {
    const blob = [
      row.job_card_no,
      row.reg_number,
      row.customer_name,
      row.invoice_number,
      row.branch,
      row.insurance_company,
      row.sa_name,
    ]
      .map((v) => String(v ?? '').toLowerCase())
      .join(' ')
    if (!blob.includes(q)) return false
  }
  return true
}

function cardInvoiceDateByPrimary(rows: InvoiceRecoveryPreviewRow[]) {
  const map = new Map<number, string>()
  for (const r of rows) {
    if (!r.settlement_primary || r.repair_card_id == null || !r.invoice_date) continue
    map.set(r.repair_card_id, r.invoice_date.slice(0, 10))
  }
  return map
}

function mailboxRowInInvoicePopulation(
  row: InsuranceReconGapRow,
  cardDates: Map<number, string>,
  period: RecoveryPreviewPeriod,
): boolean {
  if (row.repair_card_id != null) {
    const d = cardDates.get(row.repair_card_id)
    if (d) return invoiceInPeriod(d, period)
  }
  if (row.mail_received_date_ist) return invoiceInPeriod(row.mail_received_date_ist, period)
  return false
}

function sumComponents(main: number, gst: number, tds: number): ArComponentTotals {
  return {
    main: round2(main),
    gst: round2(gst),
    tds: round2(tds),
    total: round2(main + gst + tds),
  }
}

function subtractComponents(a: ArComponentTotals, b: ArComponentTotals): ArComponentTotals {
  return sumComponents(a.main - b.main, a.gst - b.gst, a.tds - b.tds)
}

export function buildRecoveryPreviewArDashboard(input: {
  rows: InvoiceRecoveryPreviewRow[]
  period: RecoveryPreviewPeriod
  filters: RecoveryPreviewListFilters
  mailboxRows: InsuranceReconGapRow[]
}): RecoveryPreviewArDashboard {
  const population = input.rows.filter(
    (r) => r.in_period && matchesListFilters(r, input.filters),
  )
  const primary = population.filter((r) => r.settlement_primary)
  const cardDates = cardInvoiceDateByPrimary(input.rows.filter((r) => r.in_period))

  const dmsIds = new Set<number>()
  let dmsTotal = 0
  for (const r of population) {
    if (r.dms_id == null) continue
    if (dmsIds.has(r.dms_id)) continue
    dmsIds.add(r.dms_id)
    dmsTotal += Number(r.dms_invoice_amount) || 0
  }

  let repairCardTotal = 0
  const cards = new Set<number>()
  let insuranceDue = 0
  let customerDue = 0
  let totalOutstanding = 0
  let insuranceSettlement = 0
  let customerReceipts = 0
  let customerRefunds = 0
  let approvedAdjustments = 0
  let ledgerMain = 0
  let ledgerGst = 0
  let ledgerTds = 0

  for (const r of primary) {
    if (r.repair_card_id == null || cards.has(r.repair_card_id)) continue
    cards.add(r.repair_card_id)
    repairCardTotal += Number(r.invoice_amount) || 0
    insuranceDue += Math.max(0, Number(r.insurance_due_amount) || 0)
    customerDue += Number(r.customer_remaining_amount) || 0
    totalOutstanding += Number(r.outstanding_amount) || 0
    insuranceSettlement +=
      (Number(r.main_posted) || 0) + (Number(r.gst_posted) || 0) + (Number(r.tds_posted) || 0)
    customerReceipts += Number(r.customer_receipt_total) || 0
    customerRefunds += Number(r.customer_refund_total) || 0
    approvedAdjustments +=
      (Number(r.adjustment_amount) || 0) + Math.max(0, Number(r.component_gap_amount) || 0)
    ledgerMain += Number(r.main_posted) || 0
    ledgerGst += Number(r.gst_posted) || 0
    ledgerTds += Number(r.tds_posted) || 0
  }

  let adviceMain = 0
  let adviceGst = 0
  let adviceTds = 0
  let validatedClaims = 0
  let unverified = 0

  const allowedCardIds = new Set<number>()
  for (const r of primary) {
    if (r.repair_card_id != null) allowedCardIds.add(r.repair_card_id)
  }

  const mailboxPop = input.mailboxRows.filter((m) => {
    if (!mailboxRowInInvoicePopulation(m, cardDates, input.period)) return false
    if (m.repair_card_id != null && !allowedCardIds.has(m.repair_card_id)) return false
    if (input.filters.insurer !== 'all') {
      const ins = String(m.insurer ?? '').trim()
      if (ins && ins !== input.filters.insurer) return false
    }
    return true
  })

  for (const m of mailboxPop) {
    if (!insuranceReconFinancialDedupActive(m.integrity_flags)) continue
    if (m.evidence_excluded) continue
    validatedClaims += 1
    const advised = insuranceReconAdvisedAmounts(m)
    const main = Number(advised.main ?? m.suggested_main ?? 0)
    const gst = Number(advised.gst ?? m.suggested_gst ?? 0)
    const tds = Number(advised.tds ?? m.suggested_tds ?? 0)
    adviceMain += main
    adviceGst += gst
    adviceTds += tds
    const postedTotal =
      (Number(m.posted_main) || 0) + (Number(m.posted_gst) || 0) + (Number(m.posted_tds) || 0)
    const advisedTotal = main + gst + tds
    if (advisedTotal > postedTotal + 0.01) unverified += advisedTotal - postedTotal
  }

  const ledgerPosted = sumComponents(ledgerMain, ledgerGst, ledgerTds)
  const mailboxAdvice = sumComponents(adviceMain, adviceGst, adviceTds)
  const componentGap = subtractComponents(mailboxAdvice, ledgerPosted)

  return {
    population_row_count: population.length,
    primary_card_count: cards.size,
    invoiced: {
      dms_total: round2(dmsTotal),
      repair_card_total: round2(repairCardTotal),
      difference: round2(dmsTotal - repairCardTotal),
      dms_invoice_count: dmsIds.size,
    },
    insurance_recovery: {
      ledger_posted: ledgerPosted,
      mailbox_validated_advice: mailboxAdvice,
      component_gap: componentGap,
      validated_claim_rows: validatedClaims,
    },
    total_recovery: {
      insurance_settlement: round2(insuranceSettlement),
      customer_receipts: round2(customerReceipts),
      customer_refunds: round2(customerRefunds),
      total: round2(insuranceSettlement + customerReceipts - customerRefunds),
    },
    outstanding: {
      insurance_due: round2(insuranceDue),
      customer_due: round2(customerDue),
      total_outstanding: round2(totalOutstanding),
    },
    unverified_balance: round2(unverified),
    approved_adjustments: round2(approvedAdjustments),
  }
}

export function rowMatchesArKpiFocus(row: InvoiceRecoveryPreviewRow, focus: ArKpiFocus): boolean {
  if (focus === 'all') return true
  if (focus === 'invoiced') {
    return (
      (row.dms_id != null && (Number(row.dms_invoice_amount) || 0) > 0) ||
      (row.settlement_primary && (Number(row.invoice_amount) || 0) > 0)
    )
  }
  if (focus === 'insurance_recovery') {
    return (
      row.settlement_primary &&
      ((Number(row.main_posted) || 0) +
        (Number(row.gst_posted) || 0) +
        (Number(row.tds_posted) || 0)) >
        0
    )
  }
  if (focus === 'total_recovery') {
    if (!row.settlement_primary) return false
    const ins =
      (Number(row.main_posted) || 0) + (Number(row.gst_posted) || 0) + (Number(row.tds_posted) || 0)
    const cust =
      (Number(row.customer_receipt_total) || 0) - (Number(row.customer_refund_total) || 0)
    return ins + cust > 0
  }
  if (focus === 'outstanding') {
    return row.settlement_primary && (Number(row.outstanding_amount) || 0) > 0
  }
  if (focus === 'unverified') {
    return row.recovery_status === 'recon_exception' || row.row_kind === 'dms_only'
  }
  if (focus === 'adjustments') {
    return (
      row.settlement_primary &&
      (Number(row.adjustment_amount) || 0) + (Number(row.component_gap_amount) || 0) > 0
    )
  }
  if (focus === 'exceptions') {
    return (
      row.recovery_status === 'recon_exception' ||
      row.insurer_mismatch ||
      row.dms_match === 'differs' ||
      (row.row_kind === 'dms_only' && row.scope === 'in_coverage')
    )
  }
  return true
}