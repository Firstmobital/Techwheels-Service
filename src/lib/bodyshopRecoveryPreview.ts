import {
  accountsBodyshopOutstandingAmount,
  isBodyshopAccountsCustomerReceiptLine,
  type AccountsBodyshopPaymentLine,
} from './api/accounts'
import {
  insurerPayerMismatch,
  listBodyshopDoRecovery,
  type DoRecoveryRow,
} from './api/bodyshopRecovery'
import { postedDoComponentAmounts } from './api/bodyshopSettlement'
import { compareInvoiceToDms, type InvoiceDmsMatch } from './invoiceDmsMatch'
import { supabase } from './supabase'

const PAGE = 1000
const BODYSHOP_JC_OR =
  'job_card_number.ilike.JC-MBTPLT-JP1-%,job_card_number.ilike.JC-MBTPLT-JP2-%'
const BODYSHOP_JC_RE = /^JC-MBTPLT-JP[12]-[0-9]{4}-[0-9]{6}$/i

export type AgeingBucket = 'current' | '31-60' | '61-90' | '90+' | 'no_date'
export type InvoiceRowKind = 'matched' | 'dms_only' | 'settlement_only' | 'card_only'

export type InvoiceRecoveryPreviewRow = {
  row_key: string
  row_kind: InvoiceRowKind
  dms_id: number | null
  repair_card_id: number | null
  /** When true, settlement balances + ledger rollups for this repair_card_id attach here (no double-count). */
  settlement_primary: boolean
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  branch: string | null
  insurance_company: string | null
  overall_status: string | null
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  dms_invoice_amount: number | null
  dms_invoice_number: string | null
  dms_match: InvoiceDmsMatch['status']
  dms_diff: number | null
  do_amount: number | null
  do_released_amount: number | null
  insurance_due_amount: number | null
  do_payment_status: string | null
  customer_settlement_kind: string | null
  customer_diff_amount: number | null
  customer_posted_amount: number | null
  customer_remaining_amount: number | null
  customer_payment_status: string | null
  outstanding_amount: number | null
  derived_payment_status: string | null
  unallocated_liability: number
  missing_do: boolean
  main_posted: number | null
  gst_posted: number | null
  tds_posted: number | null
  waiver_posted: number
  customer_receipt_total: number
  customer_refund_total: number
  ledger_line_count: number
  reversal_count: number
  busy_voucher_count: number
  ageing_days: number | null
  ageing_bucket: AgeingBucket
  insurer_mismatch: boolean
  in_legacy_recovery_list: boolean
  legacy_insurance_due: number | null
  insurance_due_delta_vs_legacy: number | null
}

export type RecoveryPreviewReconciliation = {
  invoice_row_count: number
  dms_invoice_rows: number
  settlement_linked_rows: number
  matched_rows: number
  dms_only_rows: number
  settlement_only_rows: number
  total_dms_billed: number
  total_settlement_billed: number
  insurance_due_on_settlements: number
  customer_outstanding_on_settlements: number
  combined_outstanding_on_settlements: number
  unallocated_liability_total: number
  legacy_open_insurance_due: number
  legacy_open_count: number
  preview_open_insurance_due: number
  preview_open_count: number
  insurance_due_total_delta: number
  dms_mismatch_count: number
  insurer_mismatch_count: number
  missing_do_count: number
  invoiced_not_on_legacy_recovery: number
  legacy_row_count: number
  payment_lines_unique: number
  payment_insurance_posted_unique: number
  payment_customer_posted_unique: number
  ledger_rollups_match_lines: boolean
}

export type BodyshopRecoveryPreviewDataset = {
  rows: InvoiceRecoveryPreviewRow[]
  reconciliation: RecoveryPreviewReconciliation
  loaded_at: string
  sources: {
    dms_invoices: number
    settlements: number
    legacy_recovery: number
    payment_lines: number
  }
}

type DmsInvoiceRow = {
  id: number
  job_card_number: string
  invoice_number: string | null
  invoice_date: string | null
  total_invoice_amount: number
  invoice_status: string | null
  account: string | null
}

type SettlementRow = {
  repair_card_id: number
  job_card_no: string
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  invoice_account: string | null
  do_amount: number | null
  do_released_amount: number | null
  insurance_due_amount: number | null
  customer_remaining_amount: number | null
  customer_posted_amount: number | null
  customer_settlement_kind: string | null
  customer_diff_amount: number | null
  customer_payment_status: string | null
  do_payment_status: string | null
  outstanding_amount: number | null
  derived_payment_status: string | null
  do_status: string | null
  reg_number: string | null
  customer_name: string | null
  branch: string | null
  sa_name: string | null
  insurance_company: string | null
  overall_status: string | null
  billed_amount: number | null
}

type MutableRow = {
  row_key: string
  dms_id: number | null
  repair_card_id: number | null
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  branch: string | null
  insurance_company: string | null
  overall_status: string | null
  invoice_number: string | null
  invoice_date: string | null
  settlement_invoice_amount: number | null
  dms_invoice_amount: number | null
  dms_invoice_number: string | null
  invoice_account: string | null
  do_amount: number | null
  do_released_amount: number | null
  insurance_due_amount: number | null
  customer_remaining_amount: number | null
  customer_posted_amount: number | null
  customer_settlement_kind: string | null
  customer_diff_amount: number | null
  customer_payment_status: string | null
  do_payment_status: string | null
  outstanding_amount: number | null
  derived_payment_status: string | null
  has_dms: boolean
  has_settlement: boolean
}

async function pageAll<T>(
  label: string,
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(`${label}: ${error.message}`)
    const batch = Array.isArray(data) ? (data as T[]) : []
    out.push(...batch)
    if (batch.length < PAGE) break
  }
  return out
}

function normJc(jc: string) {
  return String(jc ?? '').trim().toUpperCase()
}

function normInv(inv: string | null | undefined) {
  return String(inv ?? '').trim().toUpperCase()
}

function isBodyshopJc(jc: string) {
  return BODYSHOP_JC_RE.test(normJc(jc))
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

function ageingBucket(days: number | null): AgeingBucket {
  if (days == null) return 'no_date'
  if (days <= 30) return 'current'
  if (days <= 60) return '31-60'
  if (days <= 90) return '61-90'
  return '90+'
}

function ageingDays(iso: string | null | undefined): number | null {
  if (!iso) return null
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00+05:30`)
  if (Number.isNaN(d.getTime())) return null
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000))
}

function openInsuranceDue(v: number | null | undefined) {
  return (Number(v) || 0) > 0
}

function invoiceMergeKey(jc: string, inv: string | null | undefined, dmsId: number | null) {
  const j = normJc(jc)
  const i = normInv(inv)
  if (i) return `${j}|${i}`
  if (dmsId != null) return `${j}|#dms:${dmsId}`
  return `${j}|#anon`
}

function settlementOnlyKey(cardId: number) {
  return `card:${cardId}`
}

async function fetchAllBodyshopDmsInvoices(): Promise<DmsInvoiceRow[]> {
  const raw = await pageAll<Record<string, unknown>>('psf_revenue_dms', (from, to) =>
    supabase
      .from('psf_revenue_dms')
      .select('id, job_card_number, invoice_number, invoice_date, total_invoice_amount, invoice_status, account')
      .or(BODYSHOP_JC_OR)
      .order('id')
      .range(from, to),
  )
  const out: DmsInvoiceRow[] = []
  for (const row of raw) {
    const jc = String(row.job_card_number ?? '').trim()
    if (!isBodyshopJc(jc)) continue
    if (String(row.invoice_status ?? '').trim() === 'Cancelled') continue
    const amt = row.total_invoice_amount == null ? NaN : Number(row.total_invoice_amount)
    if (!Number.isFinite(amt)) continue
    out.push({
      id: Number(row.id),
      job_card_number: jc,
      invoice_number: row.invoice_number == null ? null : String(row.invoice_number).trim(),
      invoice_date: row.invoice_date == null ? null : String(row.invoice_date).slice(0, 10),
      total_invoice_amount: amt,
      invoice_status: row.invoice_status == null ? null : String(row.invoice_status),
      account: row.account == null ? null : String(row.account),
    })
  }
  return out
}

async function fetchAllBodyshopSettlementLines(): Promise<AccountsBodyshopPaymentLine[]> {
  let columns =
    'id, repair_card_id, party, line_type, component, amount, payment_mode, txn_date, reference, voucher_no, is_reversed'
  const out: AccountsBodyshopPaymentLine[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('bodyshop_settlement_lines')
      .select(columns)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) {
      const msg = error.message || ''
      if (columns.includes('voucher_no') && /voucher_no/i.test(msg)) {
        columns =
          'id, repair_card_id, party, line_type, component, amount, payment_mode, txn_date, reference, is_reversed'
        from -= PAGE
        continue
      }
      throw new Error(`bodyshop_settlement_lines: ${msg}`)
    }
    const batch = Array.isArray(data) ? (data as AccountsBodyshopPaymentLine[]) : []
    out.push(...batch)
    if (batch.length < PAGE) break
  }
  return out
}

async function fetchAllSettlements(): Promise<SettlementRow[]> {
  const raw = await pageAll<Record<string, unknown>>('bodyshop_settlements', (from, to) =>
    supabase
      .from('bodyshop_settlements')
      .select(
        `repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount, invoice_account,
        do_amount, do_released_amount, insurance_due_amount, customer_remaining_amount, customer_posted_amount,
        customer_settlement_kind, customer_diff_amount, customer_payment_status, do_payment_status,
        outstanding_amount, derived_payment_status, do_status,
        bodyshop_repair_cards!inner(reg_number, customer_name, branch, sa_name, insurance_company, overall_status, billed_amount)`,
      )
      .order('repair_card_id')
      .range(from, to),
  )
  const out: SettlementRow[] = []
  for (const row of raw) {
    const card = (row.bodyshop_repair_cards ?? {}) as Record<string, unknown>
    const status = String(card.overall_status ?? 'active').toLowerCase()
    if (status === 'cancelled') continue
    const jc = String(row.job_card_no ?? '').trim()
    if (!jc) continue
    out.push({
      repair_card_id: Number(row.repair_card_id),
      job_card_no: jc,
      invoice_number: row.invoice_number == null ? null : String(row.invoice_number).trim(),
      invoice_date: row.invoice_date == null ? null : String(row.invoice_date).slice(0, 10),
      invoice_amount: row.invoice_amount == null ? null : Number(row.invoice_amount),
      invoice_account: row.invoice_account == null ? null : String(row.invoice_account),
      do_amount: row.do_amount == null ? null : Number(row.do_amount),
      do_released_amount: row.do_released_amount == null ? null : Number(row.do_released_amount),
      insurance_due_amount: row.insurance_due_amount == null ? null : Number(row.insurance_due_amount),
      customer_remaining_amount:
        row.customer_remaining_amount == null ? null : Number(row.customer_remaining_amount),
      customer_posted_amount: row.customer_posted_amount == null ? null : Number(row.customer_posted_amount),
      customer_settlement_kind:
        row.customer_settlement_kind == null ? null : String(row.customer_settlement_kind),
      customer_diff_amount: row.customer_diff_amount == null ? null : Number(row.customer_diff_amount),
      customer_payment_status: row.customer_payment_status == null ? null : String(row.customer_payment_status),
      do_payment_status: row.do_payment_status == null ? null : String(row.do_payment_status),
      outstanding_amount: row.outstanding_amount == null ? null : Number(row.outstanding_amount),
      derived_payment_status: row.derived_payment_status == null ? null : String(row.derived_payment_status),
      do_status: row.do_status == null ? null : String(row.do_status),
      reg_number: card.reg_number == null ? null : String(card.reg_number),
      customer_name: card.customer_name == null ? null : String(card.customer_name),
      branch: card.branch == null ? null : String(card.branch),
      sa_name: card.sa_name == null ? null : String(card.sa_name),
      insurance_company: card.insurance_company == null ? null : String(card.insurance_company),
      overall_status: card.overall_status == null ? null : String(card.overall_status),
      billed_amount: card.billed_amount == null ? null : Number(card.billed_amount),
    })
  }
  return out
}

type LedgerRollup = {
  main: number | null
  gst: number | null
  tds: number | null
  waiver: number
  customerReceipt: number
  customerRefund: number
  lineCount: number
  reversalCount: number
  busyVouchers: number
  insurancePostedTotal: number
}

function rollupLines(lines: AccountsBodyshopPaymentLine[]): LedgerRollup {
  const active = lines.filter((l) => !l.is_reversed && l.line_type !== 'reversal')
  const posted = postedDoComponentAmounts(active)
  let waiver = 0
  let customerReceipt = 0
  let customerRefund = 0
  let reversalCount = 0
  let busyVouchers = 0
  let insurancePostedTotal = 0
  for (const line of lines) {
    if (line.line_type === 'reversal' || line.is_reversed) reversalCount += 1
    if (line.is_reversed) continue
    if (line.party === 'insurance' && line.line_type === 'do_component') {
      insurancePostedTotal += Number(line.amount) || 0
    }
    if (line.party === 'insurance' && line.line_type === 'waiver') {
      waiver += Number(line.amount) || 0
    }
    if (line.party === 'customer' && line.line_type === 'receipt' && line.component === 'CUSTOMER') {
      customerReceipt += Number(line.amount) || 0
    }
    if (line.party === 'customer' && line.line_type === 'refund' && line.component === 'CUSTOMER_REFUND') {
      customerRefund += Number(line.amount) || 0
    }
    if (isBodyshopAccountsCustomerReceiptLine(line) && String(line.voucher_no ?? '').trim()) {
      busyVouchers += 1
    }
  }
  return {
    main: posted.basicAmount,
    gst: posted.gstAmount,
    tds: posted.tdsAmount,
    waiver,
    customerReceipt,
    customerRefund,
    lineCount: lines.length,
    reversalCount,
    busyVouchers,
    insurancePostedTotal: round2(insurancePostedTotal),
  }
}

function classifyRow(m: MutableRow): InvoiceRowKind {
  if (m.has_dms && m.has_settlement) return 'matched'
  if (m.has_dms) return 'dms_only'
  if (m.has_settlement) return 'settlement_only'
  return 'card_only'
}

function computeUnallocated(m: MutableRow, dmsMatch: InvoiceDmsMatch): number {
  const kind = classifyRow(m)
  if (kind === 'dms_only') return round2(Number(m.dms_invoice_amount) || 0)
  if (kind === 'settlement_only') {
    const amt = m.settlement_invoice_amount ?? 0
    return round2(Math.max(0, amt))
  }
  if (kind === 'matched' && dmsMatch.status === 'differs' && dmsMatch.diff != null) {
    return round2(Math.abs(dmsMatch.diff))
  }
  return 0
}

export function buildRecoveryPreviewInvoiceIndex(input: {
  dmsInvoices: DmsInvoiceRow[]
  settlements: SettlementRow[]
  legacyRecovery: DoRecoveryRow[]
  linesByCard: Map<number, AccountsBodyshopPaymentLine[]>
}): InvoiceRecoveryPreviewRow[] {
  const index = new Map<string, MutableRow>()
  const legacyById = new Map(input.legacyRecovery.map((r) => [r.repair_card_id, r]))

  for (const d of input.dmsInvoices) {
    const key = invoiceMergeKey(d.job_card_number, d.invoice_number, d.id)
    const existing = index.get(key)
    if (existing) {
      existing.dms_id = d.id
      existing.dms_invoice_amount = d.total_invoice_amount
      existing.dms_invoice_number = d.invoice_number
      if (!existing.invoice_date && d.invoice_date) existing.invoice_date = d.invoice_date
      if (!existing.invoice_number && d.invoice_number) existing.invoice_number = d.invoice_number
      existing.has_dms = true
      if (!existing.invoice_account && d.account) existing.invoice_account = d.account
      continue
    }
    index.set(key, {
      row_key: key,
      dms_id: d.id,
      repair_card_id: null,
      job_card_no: d.job_card_number,
      reg_number: null,
      customer_name: null,
      branch: null,
      insurance_company: null,
      overall_status: null,
      invoice_number: d.invoice_number,
      invoice_date: d.invoice_date,
      settlement_invoice_amount: null,
      dms_invoice_amount: d.total_invoice_amount,
      dms_invoice_number: d.invoice_number,
      invoice_account: d.account,
      do_amount: null,
      do_released_amount: null,
      insurance_due_amount: null,
      customer_remaining_amount: null,
      customer_posted_amount: null,
      customer_settlement_kind: null,
      customer_diff_amount: null,
      customer_payment_status: null,
      do_payment_status: null,
      outstanding_amount: null,
      derived_payment_status: null,
      has_dms: true,
      has_settlement: false,
    })
  }

  const settlementPrimaryKeyByCard = new Map<number, string>()

  for (const s of input.settlements) {
    const inv = normInv(s.invoice_number)
    const key = inv
      ? invoiceMergeKey(s.job_card_no, s.invoice_number, null)
      : settlementOnlyKey(s.repair_card_id)
    const settledAmt = s.invoice_amount ?? s.billed_amount
    let m = index.get(key)
    if (!m && inv) {
      const altKey = invoiceMergeKey(s.job_card_no, s.invoice_number, null)
      m = index.get(altKey)
    }
    if (m) {
      m.repair_card_id = s.repair_card_id
      m.has_settlement = true
      m.settlement_invoice_amount = settledAmt
      m.do_amount = s.do_amount
      m.do_released_amount = s.do_released_amount
      m.insurance_due_amount = s.insurance_due_amount
      m.customer_remaining_amount = s.customer_remaining_amount
      m.customer_posted_amount = s.customer_posted_amount
      m.customer_settlement_kind = s.customer_settlement_kind
      m.customer_diff_amount = s.customer_diff_amount
      m.customer_payment_status = s.customer_payment_status
      m.do_payment_status = s.do_payment_status
      m.outstanding_amount = s.outstanding_amount
      m.derived_payment_status = s.derived_payment_status
      m.reg_number = s.reg_number
      m.customer_name = s.customer_name
      m.branch = s.branch
      m.insurance_company = s.insurance_company
      m.overall_status = s.overall_status
      if (!m.invoice_account) m.invoice_account = s.invoice_account
      if (!m.invoice_date) m.invoice_date = s.invoice_date
      if (!m.invoice_number) m.invoice_number = s.invoice_number
      settlementPrimaryKeyByCard.set(s.repair_card_id, m.row_key)
    } else {
      const rowKey = inv ? key : settlementOnlyKey(s.repair_card_id)
      index.set(rowKey, {
        row_key: rowKey,
        dms_id: null,
        repair_card_id: s.repair_card_id,
        job_card_no: s.job_card_no,
        reg_number: s.reg_number,
        customer_name: s.customer_name,
        branch: s.branch,
        insurance_company: s.insurance_company,
        overall_status: s.overall_status,
        invoice_number: s.invoice_number,
        invoice_date: s.invoice_date,
        settlement_invoice_amount: settledAmt,
        dms_invoice_amount: null,
        dms_invoice_number: null,
        invoice_account: s.invoice_account,
        do_amount: s.do_amount,
        do_released_amount: s.do_released_amount,
        insurance_due_amount: s.insurance_due_amount,
        customer_remaining_amount: s.customer_remaining_amount,
        customer_posted_amount: s.customer_posted_amount,
        customer_settlement_kind: s.customer_settlement_kind,
        customer_diff_amount: s.customer_diff_amount,
        customer_payment_status: s.customer_payment_status,
        do_payment_status: s.do_payment_status,
        outstanding_amount: s.outstanding_amount,
        derived_payment_status: s.derived_payment_status,
        has_dms: false,
        has_settlement: true,
      })
      settlementPrimaryKeyByCard.set(s.repair_card_id, rowKey)
    }
  }

  const rows: InvoiceRecoveryPreviewRow[] = []
  for (const m of index.values()) {
    const kind = classifyRow(m)
    const displayInvoice =
      m.settlement_invoice_amount != null
        ? Number(m.settlement_invoice_amount)
        : m.dms_invoice_amount != null
          ? Number(m.dms_invoice_amount)
          : null
    const dmsMatch = compareInvoiceToDms(m.settlement_invoice_amount, m.dms_invoice_amount)
    const primaryKey = m.repair_card_id == null ? null : settlementPrimaryKeyByCard.get(m.repair_card_id)
    const settlementPrimary = Boolean(m.repair_card_id && primaryKey === m.row_key)
    const rollup = settlementPrimary
      ? rollupLines(input.linesByCard.get(m.repair_card_id!) ?? [])
      : {
          main: null,
          gst: null,
          tds: null,
          waiver: 0,
          customerReceipt: 0,
          customerRefund: 0,
          lineCount: 0,
          reversalCount: 0,
          busyVouchers: 0,
          insurancePostedTotal: 0,
        }
    const legacy = m.repair_card_id ? legacyById.get(m.repair_card_id) : undefined
    const legacyDue = legacy == null ? null : Number(legacy.insurance_due_amount)
    const previewDue =
      settlementPrimary && m.insurance_due_amount != null ? Number(m.insurance_due_amount) : null
    let delta: number | null = null
    if (legacyDue != null && previewDue != null) delta = round2(previewDue - legacyDue)
    const age = ageingDays(m.invoice_date ?? null)
    const missingDo =
      Boolean(m.has_settlement) &&
      (m.do_amount == null || (Number(m.do_amount) || 0) <= 0) &&
      openInsuranceDue(m.insurance_due_amount)

    rows.push({
      row_key: m.row_key,
      row_kind: kind,
      dms_id: m.dms_id,
      repair_card_id: m.repair_card_id,
      settlement_primary: settlementPrimary,
      job_card_no: m.job_card_no,
      reg_number: m.reg_number,
      customer_name: m.customer_name,
      branch: m.branch,
      insurance_company: m.insurance_company,
      overall_status: m.overall_status,
      invoice_number: m.invoice_number,
      invoice_date: m.invoice_date,
      invoice_amount: displayInvoice,
      dms_invoice_amount: m.dms_invoice_amount,
      dms_invoice_number: m.dms_invoice_number,
      dms_match: dmsMatch.status,
      dms_diff: dmsMatch.diff,
      do_amount: settlementPrimary ? m.do_amount : null,
      do_released_amount: settlementPrimary ? m.do_released_amount : null,
      insurance_due_amount: settlementPrimary ? previewDue : null,
      do_payment_status: settlementPrimary ? m.do_payment_status : null,
      customer_settlement_kind: settlementPrimary ? m.customer_settlement_kind : null,
      customer_diff_amount: settlementPrimary ? m.customer_diff_amount : null,
      customer_posted_amount: settlementPrimary ? m.customer_posted_amount : null,
      customer_remaining_amount: settlementPrimary ? m.customer_remaining_amount : null,
      customer_payment_status: settlementPrimary ? m.customer_payment_status : null,
      outstanding_amount: settlementPrimary ? m.outstanding_amount : null,
      derived_payment_status: settlementPrimary ? m.derived_payment_status : null,
      unallocated_liability: computeUnallocated(m, dmsMatch),
      missing_do: missingDo,
      main_posted: rollup.main,
      gst_posted: rollup.gst,
      tds_posted: rollup.tds,
      waiver_posted: rollup.waiver,
      customer_receipt_total: rollup.customerReceipt,
      customer_refund_total: rollup.customerRefund,
      ledger_line_count: rollup.lineCount,
      reversal_count: rollup.reversalCount,
      busy_voucher_count: rollup.busyVouchers,
      ageing_days: age,
      ageing_bucket: ageingBucket(age),
      insurer_mismatch: insurerPayerMismatch(m.insurance_company, m.invoice_account),
      in_legacy_recovery_list: Boolean(legacy),
      legacy_insurance_due: legacyDue,
      insurance_due_delta_vs_legacy: delta,
    })
  }

  rows.sort((a, b) => {
    const ad = a.invoice_date ?? ''
    const bd = b.invoice_date ?? ''
    if (ad !== bd) return bd.localeCompare(ad)
    return a.job_card_no.localeCompare(b.job_card_no)
  })
  return rows
}

export function reconcileRecoveryPreview(
  rows: InvoiceRecoveryPreviewRow[],
  legacyRecovery: DoRecoveryRow[],
  paymentLines: AccountsBodyshopPaymentLine[],
): RecoveryPreviewReconciliation {
  const legacyOpen = legacyRecovery.filter((r) => openInsuranceDue(r.insurance_due_amount))
  const legacyOpenDue = legacyOpen.reduce((s, r) => s + (Number(r.insurance_due_amount) || 0), 0)

  const primaryRows = rows.filter((r) => r.settlement_primary)
  const previewOpenDue = primaryRows.reduce(
    (s, r) => s + Math.max(0, Number(r.insurance_due_amount) || 0),
    0,
  )
  const previewOpenCount = primaryRows.filter((r) => openInsuranceDue(r.insurance_due_amount)).length

  const dmsIds = new Set<number>()
  let totalDmsBilled = 0
  for (const r of rows) {
    if (r.dms_id == null) continue
    if (dmsIds.has(r.dms_id)) continue
    dmsIds.add(r.dms_id)
    totalDmsBilled += Number(r.dms_invoice_amount) || 0
  }

  const settlementCards = new Set<number>()
  let totalSettlementBilled = 0
  let insuranceDue = 0
  let customerOut = 0
  let combinedOut = 0
  for (const r of primaryRows) {
    if (r.repair_card_id == null || settlementCards.has(r.repair_card_id)) continue
    settlementCards.add(r.repair_card_id)
    totalSettlementBilled += Number(r.invoice_amount) || 0
    insuranceDue += Math.max(0, Number(r.insurance_due_amount) || 0)
    customerOut += Math.max(0, Number(r.customer_remaining_amount) || 0)
    combinedOut += accountsBodyshopOutstandingAmount(r)
  }

  const activeLines = paymentLines.filter((l) => !l.is_reversed && l.line_type !== 'reversal')
  let insurancePosted = 0
  let customerPosted = 0
  for (const line of activeLines) {
    const amt = Number(line.amount) || 0
    if (line.party === 'insurance' && line.line_type === 'do_component') insurancePosted += amt
    if (line.party === 'customer' && (line.line_type === 'receipt' || line.line_type === 'refund')) {
      customerPosted += amt
    }
  }

  const primaryRollupInsurance = primaryRows.reduce((s, r) => {
    const parts = (Number(r.main_posted) || 0) + (Number(r.gst_posted) || 0) + (Number(r.tds_posted) || 0)
    return s + parts
  }, 0)

  return {
    invoice_row_count: rows.length,
    dms_invoice_rows: dmsIds.size,
    settlement_linked_rows: settlementCards.size,
    matched_rows: rows.filter((r) => r.row_kind === 'matched').length,
    dms_only_rows: rows.filter((r) => r.row_kind === 'dms_only').length,
    settlement_only_rows: rows.filter((r) => r.row_kind === 'settlement_only').length,
    total_dms_billed: round2(totalDmsBilled),
    total_settlement_billed: round2(totalSettlementBilled),
    insurance_due_on_settlements: round2(insuranceDue),
    customer_outstanding_on_settlements: round2(customerOut),
    combined_outstanding_on_settlements: round2(combinedOut),
    unallocated_liability_total: round2(rows.reduce((s, r) => s + (Number(r.unallocated_liability) || 0), 0)),
    legacy_open_insurance_due: round2(legacyOpenDue),
    legacy_open_count: legacyOpen.length,
    preview_open_insurance_due: round2(previewOpenDue),
    preview_open_count: previewOpenCount,
    insurance_due_total_delta: round2(previewOpenDue - legacyOpenDue),
    dms_mismatch_count: rows.filter((r) => r.dms_match === 'differs').length,
    insurer_mismatch_count: rows.filter((r) => r.insurer_mismatch).length,
    missing_do_count: rows.filter((r) => r.missing_do).length,
    invoiced_not_on_legacy_recovery: primaryRows.filter(
      (r) => openInsuranceDue(r.insurance_due_amount) && !r.in_legacy_recovery_list,
    ).length,
    legacy_row_count: legacyRecovery.length,
    payment_lines_unique: paymentLines.length,
    payment_insurance_posted_unique: round2(insurancePosted),
    payment_customer_posted_unique: round2(customerPosted),
    ledger_rollups_match_lines: Math.abs(primaryRollupInsurance - insurancePosted) < 0.02,
  }
}

export type BodyshopRecoveryPreviewLoadOptions = {
  /** When omitted, loads via `list_bodyshop_do_recovery` (requires bodyshop_recovery module / admin). */
  legacyRecovery?: DoRecoveryRow[]
}

/** Read-only invoice-level union (every DMS bodyshop invoice row + settlements + ledger + legacy Recovery). */
export async function loadBodyshopRecoveryPreviewDataset(
  options?: BodyshopRecoveryPreviewLoadOptions,
): Promise<BodyshopRecoveryPreviewDataset> {
  const [dmsInvoices, settlements, paymentLines, legacyRecovery] = await Promise.all([
    fetchAllBodyshopDmsInvoices(),
    fetchAllSettlements(),
    fetchAllBodyshopSettlementLines(),
    options?.legacyRecovery != null
      ? Promise.resolve(options.legacyRecovery)
      : listBodyshopDoRecovery(),
  ])
  const linesByCard = new Map<number, AccountsBodyshopPaymentLine[]>()
  for (const line of paymentLines) {
    const cur = linesByCard.get(line.repair_card_id) ?? []
    cur.push(line)
    linesByCard.set(line.repair_card_id, cur)
  }
  const rows = buildRecoveryPreviewInvoiceIndex({
    dmsInvoices,
    settlements,
    legacyRecovery,
    linesByCard,
  })
  return {
    rows,
    reconciliation: reconcileRecoveryPreview(rows, legacyRecovery, paymentLines),
    loaded_at: new Date().toISOString(),
    sources: {
      dms_invoices: dmsInvoices.length,
      settlements: settlements.length,
      legacy_recovery: legacyRecovery.length,
      payment_lines: paymentLines.length,
    },
  }
}