import type { DateRange } from '../components/DateRangeFilter'
import {
  insuranceReconAdvisedAmounts,
  insuranceReconFinancialDedupActive,
  type InsuranceReconGapRow,
} from './insuranceReconAudit'
import { compareInvoiceToDms } from './invoiceDmsMatch'
import type { InvoiceRecoveryPreviewRow, RecoveryPreviewPeriod } from './bodyshopRecoveryPreview'
import { invoiceInPeriod } from './bodyshopRecoveryPreview'

export type PreviewTab = 'recovery' | 'invoice_recon' | 'insurance_recon' | 'excess'

export type ArDrillFocus =
  | 'all'
  | 'dms_invoice'
  | 'rc_invoice'
  | 'invoice_difference'
  | 'ins_payable'
  | 'cust_payable'
  | 'payable_total'
  | 'unresolved_liability'
  | 'ins_received'
  | 'cust_received'
  | 'received_total'
  | 'ins_adjusted'
  | 'cust_adjusted'
  | 'adjusted_total'
  | 'ins_outstanding'
  | 'cust_outstanding'
  | 'outstanding_total'
  | 'ins_excess'
  | 'cust_excess'
  | 'excess_total'

export type RecoveryPreviewListFilters = {
  branch: string
  insurer: string
  sa: string
  search: string
  showHistorical: boolean
}

export type ArMatrixColumn = {
  insurance: number
  customer: number
  total: number
}

export type ArComponentTotals = {
  main: number
  gst: number
  tds: number
  total: number
}

export type RecoveryPreviewArDashboard = {
  population_row_count: number
  invoicing: {
    dms_invoice: number
    dms_invoice_count: number
    repair_card_invoice: number
    repair_card_invoice_count: number
    invoice_difference: number
    unresolved_liability: number
  }
  matrix: {
    payable: ArMatrixColumn
    received: ArMatrixColumn
    adjusted: ArMatrixColumn
    outstanding: ArMatrixColumn
    excess: ArMatrixColumn
  }
  recovery_progress_pct: number | null
  insurance_recon: {
    ledger_posted: ArComponentTotals
    mailbox_validated: ArComponentTotals
    component_gap: ArComponentTotals
    validated_claim_rows: number
  }
  unverified_mail_balance: number
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

function col(ins: number, cust: number): ArMatrixColumn {
  return { insurance: round2(ins), customer: round2(cust), total: round2(ins + cust) }
}

export function periodFromDateRange(range: DateRange): RecoveryPreviewPeriod {
  return { invoice_date_from: range.from, invoice_date_to: range.to }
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
  const population = input.rows.filter((r) => r.in_period && matchesListFilters(r, input.filters))
  const primary = population.filter((r) => r.settlement_primary)
  const cardDates = cardInvoiceDateByPrimary(input.rows.filter((r) => r.in_period))

  const dmsIds = new Set<number>()
  let dmsTotal = 0
  for (const r of population) {
    if (r.dms_id == null || dmsIds.has(r.dms_id)) continue
    dmsIds.add(r.dms_id)
    dmsTotal += Number(r.dms_invoice_amount) || 0
  }

  let rcTotal = 0
  let rcCardCount = 0
  let unresolved = 0
  const cards = new Set<number>()
  const rcCards = new Set<number>()
  let payableIns = 0
  let payableCust = 0
  let recvIns = 0
  let recvCust = 0
  let adjIns = 0
  let adjCust = 0
  let outIns = 0
  let outCust = 0
  let excIns = 0
  let excCust = 0
  let outTotalAuth = 0

  let ledgerMain = 0
  let ledgerGst = 0
  let ledgerTds = 0

  for (const r of population) {
    if (!r.repair_card_primary || r.repair_card_id == null || rcCards.has(r.repair_card_id)) continue
    rcCards.add(r.repair_card_id)
    rcTotal += Number(r.repair_card_invoice_amount) || 0
  }
  rcCardCount = rcCards.size

  for (const r of primary) {
    if (r.repair_card_id == null || cards.has(r.repair_card_id)) continue
    cards.add(r.repair_card_id)
    const fin = r.card_fin
    if (!fin) continue
    payableIns += fin.insurance_payable
    payableCust += fin.customer_payable
    unresolved += fin.unresolved_liability
    recvIns += fin.insurance_received
    recvCust += fin.customer_received
    adjIns += fin.insurance_adjusted
    adjCust += fin.customer_adjusted
    outIns += fin.insurance_due
    outCust += fin.customer_due
    excIns += fin.insurance_excess
    excCust += fin.customer_excess
    outTotalAuth += fin.total_outstanding
    ledgerMain += Number(r.main_posted) || 0
    ledgerGst += Number(r.gst_posted) || 0
    ledgerTds += Number(r.tds_posted) || 0
  }

  const allocatedPayable = payableIns + payableCust
  const totalReceived = recvIns + recvCust
  const recoveryPct =
    allocatedPayable > 0 ? round2((totalReceived / allocatedPayable) * 100) : null

  const allowedCardIds = new Set(cards)
  const mailboxPop = input.mailboxRows.filter((m) => {
    if (!mailboxRowInInvoicePopulation(m, cardDates, input.period)) return false
    if (m.repair_card_id != null && !allowedCardIds.has(m.repair_card_id)) return false
    if (input.filters.insurer !== 'all') {
      const ins = String(m.insurer ?? '').trim()
      if (ins && ins !== input.filters.insurer) return false
    }
    return true
  })

  let adviceMain = 0
  let adviceGst = 0
  let adviceTds = 0
  let validatedClaims = 0
  let unverified = 0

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

  return {
    population_row_count: population.length,
    invoicing: {
      dms_invoice: round2(dmsTotal),
      dms_invoice_count: dmsIds.size,
      repair_card_invoice: round2(rcTotal),
      repair_card_invoice_count: rcCardCount,
      invoice_difference: round2(dmsTotal - rcTotal),
      unresolved_liability: round2(unresolved),
    },
    matrix: {
      payable: col(payableIns, payableCust),
      received: col(recvIns, recvCust),
      adjusted: col(adjIns, adjCust),
      outstanding: col(outIns, outCust),
      excess: col(excIns, excCust),
    },
    recovery_progress_pct: recoveryPct,
    insurance_recon: {
      ledger_posted: ledgerPosted,
      mailbox_validated: mailboxAdvice,
      component_gap: subtractComponents(mailboxAdvice, ledgerPosted),
      validated_claim_rows: validatedClaims,
    },
    unverified_mail_balance: round2(unverified),
  }
}

export function rowMatchesInvoiceDifferenceDrill(row: InvoiceRecoveryPreviewRow): boolean {
  if (row.invoice_dms_recon_flag) return true
  if (row.row_kind === 'dms_only' && row.scope === 'in_coverage') return true
  if (row.repair_card_primary && row.dms_id == null) return true
  const rc = Number(row.repair_card_invoice_amount)
  const dms = Number(row.dms_invoice_amount)
  if (row.repair_card_primary && Number.isFinite(rc) && rc > 0 && row.dms_id != null && Number.isFinite(dms)) {
    if (compareInvoiceToDms(rc, dms).status === 'differs') return true
  }
  return row.dms_match === 'differs'
}

export function rowMatchesArDrill(
  row: InvoiceRecoveryPreviewRow,
  focus: ArDrillFocus,
  tab: PreviewTab,
): boolean {
  if (focus === 'all') {
    if (tab === 'invoice_recon') {
      return (
        row.invoice_dms_recon_flag ||
        row.dms_match === 'differs' ||
        (row.row_kind === 'dms_only' && row.scope === 'in_coverage') ||
        row.row_kind === 'settlement_only'
      )
    }
    if (tab === 'insurance_recon') {
      return row.settlement_primary && (Number(row.main_posted) || 0) > 0
    }
    if (tab === 'excess') {
      const fin = row.card_fin
      return Boolean(fin && (fin.insurance_excess > 0 || fin.customer_excess > 0))
    }
    if (tab === 'recovery') {
      return (
        row.settlement_primary &&
        (Number(row.card_fin?.total_outstanding) || 0) > 0
      )
    }
    return true
  }

  const fin = row.card_fin
  switch (focus) {
    case 'dms_invoice':
      return row.dms_id != null && (Number(row.dms_invoice_amount) || 0) > 0
    case 'rc_invoice':
      return row.repair_card_primary && (Number(row.repair_card_invoice_amount) || 0) > 0
    case 'invoice_difference':
      return rowMatchesInvoiceDifferenceDrill(row)
    case 'ins_payable':
      return Boolean(fin && fin.insurance_payable > 0)
    case 'cust_payable':
      return Boolean(fin && fin.customer_payable > 0)
    case 'payable_total':
      return Boolean(fin && fin.insurance_payable + fin.customer_payable > 0)
    case 'unresolved_liability':
      return Boolean(fin && fin.unresolved_liability > 0) || (row.row_kind === 'dms_only' && !row.settlement_primary)
    case 'ins_received':
      return Boolean(fin && fin.insurance_received > 0)
    case 'cust_received':
      return Boolean(fin && fin.customer_received > 0)
    case 'received_total':
      return Boolean(fin && fin.insurance_received + fin.customer_received > 0)
    case 'ins_adjusted':
      return Boolean(fin && fin.insurance_adjusted > 0)
    case 'cust_adjusted':
      return Boolean(fin && fin.customer_adjusted > 0)
    case 'adjusted_total':
      return Boolean(fin && fin.insurance_adjusted + fin.customer_adjusted > 0)
    case 'ins_outstanding':
      return Boolean(fin && fin.insurance_due > 0)
    case 'cust_outstanding':
      return Boolean(fin && fin.customer_due > 0)
    case 'outstanding_total':
      return Boolean(fin && fin.total_outstanding > 0)
    case 'ins_excess':
      return Boolean(fin && fin.insurance_excess > 0)
    case 'cust_excess':
      return Boolean(fin && fin.customer_excess > 0)
    case 'excess_total':
      return Boolean(fin && fin.insurance_excess + fin.customer_excess > 0)
    default:
      return true
  }
}

export function indianFyMonthRange(fyStartYear: number, monthIndex: number): DateRange {
  const calMonth = ((monthIndex + 3) % 12) + 1
  const year = monthIndex < 9 ? fyStartYear : fyStartYear + 1
  const y = String(year)
  const m = String(calMonth).padStart(2, '0')
  const lastDay = new Date(year, calMonth, 0).getDate()
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(lastDay).padStart(2, '0')}` }
}

export function currentIndianFyStartYear(ref = new Date()): number {
  const ist = ref.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const y = Number(ist.slice(0, 4))
  const mo = Number(ist.slice(5, 7))
  return mo >= 4 ? y : y - 1
}

export function indianFyLabel(fyStartYear: number): string {
  const end = (fyStartYear + 1) % 100
  const start = fyStartYear % 100
  return `FY 20${String(start).padStart(2, '0')}–${String(end).padStart(2, '0')}`
}