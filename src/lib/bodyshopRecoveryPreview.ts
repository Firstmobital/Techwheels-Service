import { accountsBodyshopOutstandingAmount } from './api/accounts'
import { deriveBodyshopArPosition, type BodyshopSettlementKind } from './bodyshopArPosition'

export { isDoLiabilityEstablished } from './bodyshopArPosition'
import { loadBodyshopInsurerIdentityMap, loadBodyshopSettlementInsurerIdentityMaps } from './bodyshopInsurerIdentity'
import {
  insurerPayerMismatch,
  listBodyshopDoRecovery,
  type DoRecoveryRow,
} from './api/bodyshopRecovery'
import { postedDoComponentAmounts, type BodyshopSettlementLine } from './api/bodyshopSettlement'
import { compareInvoiceToDms, type InvoiceDmsMatch } from './invoiceDmsMatch'
import {
  insuranceReconSinceForScope,
  listInsuranceReconManagedExceptionsOpen,
  loadInsuranceReconGapRows,
  type InsuranceReconManagedExceptionRow,
  type InsuranceReconGapRow,
} from './insuranceReconAudit'
import { isCancelledInvoiceStatus } from './busy/eligibility'
import { hasBillingAmountOnCard } from './bodyshopBillingStage'
import { isAccidentSrType } from './payroll/earningsFormulas'
import { supabase } from './supabase'

const PAGE = 1000

/** First date bodyshop settlement ledger / Accounts desk reliably covers invoiced work (DBL-0053). */
export const BODYSHOP_RECOVERY_PREVIEW_SETTLEMENT_COVERAGE_FROM = '2026-09-11'

export type RecoveryPreviewPeriod = {
  invoice_date_from: string
  invoice_date_to: string
}

export type AgeingBucket = 'current' | '31-60' | '61-90' | '90+' | 'no_date'
export type InvoiceRowKind = 'matched' | 'dms_only' | 'settlement_only' | 'card_only'
export type RecoveryPreviewScope = 'in_coverage' | 'historical_dms' | 'settlement_only'
export type RecoveryPreviewStatus =
  | 'open'
  | 'received'
  | 'partial'
  | 'not_received'
  | 'recon_exception'
  | 'historical'
  | 'no_settlement'

export type PreviewKpiFocus =
  | 'all'
  | 'invoiced'
  | 'recovered'
  | 'outstanding'
  | 'insurance_due'
  | 'customer_due'
  | 'adjustments'
  | 'exceptions'

export type PreviewSettlementLine = Pick<
  BodyshopSettlementLine,
  'party' | 'line_type' | 'component' | 'amount' | 'is_reversed'
> & {
  id: number
  repair_card_id: number
  payment_mode: string | null
  txn_date: string
  reference: string | null
  voucher_no?: string | null
}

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
  sa_name: string | null
  insurance_company: string | null
  /** Repair Tracker customer type (`cash` / `foc` excluded from insurance advisory KPIs). */
  customer_type: string | null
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
  invoice_account: string | null
  business_company_id?: number | null
  business_display_name?: string | null
  invoice_business_company_id?: number | null
  invoice_business_display_name?: string | null
  in_legacy_recovery_list: boolean
  legacy_insurance_due: number | null
  insurance_due_delta_vs_legacy: number | null
  scope: RecoveryPreviewScope
  recovery_status: RecoveryPreviewStatus
  /** DO waivers and residual write-offs (non-cash insurance adjustments). */
  adjustment_amount: number
  /** Insurance + customer components minus authoritative outstanding (when present). */
  component_gap_amount: number
  in_period: boolean
  /** One row per repair card for Repair Card Invoice KPI (billed_amount authority). */
  repair_card_primary: boolean
  repair_card_invoice_amount: number | null
  /** Card billing authority (`bodyshop_repair_cards.billed_amount`). */
  billed_amount: number | null
  /** Per-card financial waterfall (settlement-primary rows only). */
  card_fin: CardFinancialSnapshot | null
  /** Settlement flagged because DMS invoice disagrees with locked billing. */
  invoice_dms_recon_flag: boolean
}

export type CardFinancialSnapshot = {
  insurance_payable: number
  customer_payable: number
  /** Same as unallocated_due when DO not established (legacy alias). */
  unresolved_liability: number
  /** Gross insurance recorded (MAIN+GST+TDS). */
  insurance_received: number
  /** Gross customer net recorded (receipts − refunds). */
  customer_received: number
  insurance_adjusted: number
  customer_adjusted: number
  insurance_due: number
  customer_due: number
  unallocated_due: number
  insurance_excess: number
  customer_excess: number
  total_outstanding: number
  applied_settlement: number
  settlement_recorded_gross: number
  insurance_applied: number
  customer_applied: number
  insurance_cash_applied: number
  tds_recognized: number
  operational_net_outstanding: number | null
  identity_gap: number
}

export function computeCardFinancialSnapshot(input: {
  invoice_amount: number | null
  do_amount: number | null
  do_status: string | null
  customer_settlement_kind?: BodyshopSettlementKind
  customer_diff_amount?: number | null
  customer_payment_status?: string | null
  insurance_due_amount: number | null
  customer_remaining_amount: number | null
  outstanding_amount: number | null
  main_posted: number | null
  gst_posted: number | null
  tds_posted: number | null
  waiver_posted: number
  customer_receipt_total: number
  customer_refund_total: number
}): CardFinancialSnapshot {
  const pos = deriveBodyshopArPosition({
    invoice_amount: input.invoice_amount,
    do_amount: input.do_amount,
    do_status: input.do_status,
    customer_settlement_kind: input.customer_settlement_kind,
    customer_diff_amount: input.customer_diff_amount,
    customer_payment_status: input.customer_payment_status,
    main_posted: input.main_posted,
    gst_posted: input.gst_posted,
    tds_posted: input.tds_posted,
    waiver_posted: input.waiver_posted,
    customer_receipt_total: input.customer_receipt_total,
    customer_refund_total: input.customer_refund_total,
    operational_outstanding_amount: input.outstanding_amount,
  })
  return {
    insurance_payable: pos.insurance_payable,
    customer_payable: pos.customer_payable,
    unresolved_liability: pos.unallocated_due,
    insurance_received: pos.insurance_recorded,
    customer_received: pos.customer_recorded_net,
    insurance_adjusted: pos.approved_waiver,
    customer_adjusted: 0,
    insurance_due: pos.insurance_due,
    customer_due: pos.customer_due,
    unallocated_due: pos.unallocated_due,
    insurance_excess: pos.insurance_excess,
    customer_excess: pos.customer_excess,
    total_outstanding: pos.total_outstanding,
    applied_settlement: pos.applied_settlement,
    settlement_recorded_gross: pos.settlement_recorded_gross,
    insurance_applied: pos.insurance_applied,
    customer_applied: pos.customer_applied,
    insurance_cash_applied: pos.insurance_cash_applied,
    tds_recognized: pos.tds_recognized,
    operational_net_outstanding: pos.operational_net_outstanding,
    identity_gap: pos.identity_gap,
  }
}

/** DMS-only / no-settlement invoice row AR (no ledger lines). */
export function computeDmsOnlyArSnapshot(invoiceAmount: number | null): CardFinancialSnapshot {
  return computeCardFinancialSnapshot({
    invoice_amount: invoiceAmount,
    do_amount: null,
    do_status: null,
    insurance_due_amount: null,
    customer_remaining_amount: null,
    outstanding_amount: null,
    main_posted: 0,
    gst_posted: 0,
    tds_posted: 0,
    waiver_posted: 0,
    customer_receipt_total: 0,
    customer_refund_total: 0,
  })
}

export type RecoveryPreviewDashboard = {
  total_invoiced: number
  total_recovered: number
  total_outstanding: number
  insurance_due: number
  customer_due: number
  adjustments: number
  primary_card_count: number
  open_card_count: number
  exception_row_count: number
  historical_dms_row_count: number
  unallocated_in_coverage: number
}

export type RecoveryPreviewReconciliation = RecoveryPreviewDashboard & {
  invoice_row_count: number
  dms_invoice_rows: number
  settlement_linked_rows: number
  matched_rows: number
  dms_only_rows: number
  settlement_only_rows: number
  dms_only_in_coverage_rows: number
  total_dms_billed: number
  total_settlement_billed: number
  /** Sum of insurance_due + customer_remaining on primary rows (may exceed outstanding when waivers apply). */
  component_due_total: number
  component_vs_outstanding_delta: number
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
  period: RecoveryPreviewPeriod
}

export type BodyshopAutoApplyEventRow = {
  repair_card_id: number
  apply_category: 'do' | 'invoice' | 'advice'
  amount_inr: number | null
  applied_at: string
  first_applied_at: string | null
  last_activity_at: string | null
  source_system: string
  detail: string | null
  evidence: Record<string, unknown>
}

export type RecoveryPreviewMailboxLoadState = {
  status: 'ok' | 'empty' | 'failed'
  error_message: string | null
  row_count: number
}

export type BodyshopRecoveryPreviewDataset = {
  managed_exceptions_open: InsuranceReconManagedExceptionRow[]
  rows: InvoiceRecoveryPreviewRow[]
  reconciliation: RecoveryPreviewReconciliation
  loaded_at: string
  payment_lines: PreviewSettlementLine[]
  legacy_recovery: DoRecoveryRow[]
  mailbox_recon: InsuranceReconGapRow[]
  mailbox_load: RecoveryPreviewMailboxLoadState
  /** Claim intimation on billed repair cards (for unlinked-mailbox detection in Recovery Preview). */
  claim_intimation_by_card_id: Record<number, string | null>
  auto_apply_events: BodyshopAutoApplyEventRow[]
  sources: {
    dms_invoices: number
    billed_repair_cards: number
    settlements: number
    legacy_recovery: number
    payment_lines: number
    mailbox_recon: number
    auto_apply_events: number
    managed_exceptions_open: number
  }
}

export function applyRecoveryPreviewPeriod(
  rows: InvoiceRecoveryPreviewRow[],
  period: RecoveryPreviewPeriod,
  legacyRecovery: DoRecoveryRow[],
  paymentLines: PreviewSettlementLine[],
): { rows: InvoiceRecoveryPreviewRow[]; reconciliation: RecoveryPreviewReconciliation } {
  const next = rows.map((r) => {
    const in_period = invoiceInPeriod(r.invoice_date, period)
    const nextRow = { ...r, in_period }
    nextRow.recovery_status = deriveRecoveryStatus(nextRow)
    return nextRow
  })
  return {
    rows: next,
    reconciliation: reconcileRecoveryPreview(next, legacyRecovery, paymentLines, period),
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
  sr_type: string | null
}

type BilledRepairCardRow = {
  repair_card_id: number
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  branch: string | null
  sa_name: string | null
  insurance_company: string | null
  customer_type: string | null
  overall_status: string | null
  billed_amount: number
  received_at: string | null
  claim_intimation_no: string | null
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
  needs_accounts_review: boolean
}

type MutableRow = {
  row_key: string
  dms_id: number | null
  repair_card_id: number | null
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  branch: string | null
  sa_name: string | null
  insurance_company: string | null
  customer_type: string | null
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
  do_status: string | null
  has_dms: boolean
  has_settlement: boolean
  billed_amount: number | null
  received_at: string | null
  needs_accounts_review: boolean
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

function todayIsoDate() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

export function defaultRecoveryPreviewPeriod(): RecoveryPreviewPeriod {
  return {
    invoice_date_from: BODYSHOP_RECOVERY_PREVIEW_SETTLEMENT_COVERAGE_FROM,
    invoice_date_to: todayIsoDate(),
  }
}

export function invoiceInPeriod(
  iso: string | null | undefined,
  period: RecoveryPreviewPeriod,
): boolean {
  if (!iso) return false
  const d = String(iso).slice(0, 10)
  const from = (period.invoice_date_from ?? '').trim()
  const to = (period.invoice_date_to ?? '').trim()
  if (!from && !to) return true
  if (from && d < from) return false
  if (to && d > to) return false
  return true
}

function isParty(v: unknown): v is BodyshopSettlementLine['party'] {
  return v === 'insurance' || v === 'customer'
}

function isLineType(v: unknown): v is BodyshopSettlementLine['line_type'] {
  return (
    v === 'do_component' ||
    v === 'receipt' ||
    v === 'refund' ||
    v === 'waiver' ||
    v === 'reversal'
  )
}

function parseSettlementLine(row: Record<string, unknown>): PreviewSettlementLine | null {
  if (!isParty(row.party) || !isLineType(row.line_type)) return null
  const id = Number(row.id)
  const repairCardId = Number(row.repair_card_id)
  const amount = Number(row.amount)
  if (!Number.isFinite(id) || !Number.isFinite(repairCardId) || !Number.isFinite(amount)) return null
  const txnDate = row.txn_date == null ? '' : String(row.txn_date).slice(0, 10)
  if (!txnDate) return null
  const component = String(row.component ?? '')
  if (!component) return null
  const line: PreviewSettlementLine = {
    id,
    repair_card_id: repairCardId,
    party: row.party,
    line_type: row.line_type,
    component: component as BodyshopSettlementLine['component'],
    amount,
    payment_mode: row.payment_mode == null ? null : String(row.payment_mode),
    txn_date: txnDate,
    reference: row.reference == null ? null : String(row.reference),
    is_reversed: Boolean(row.is_reversed),
  }
  if (row.voucher_no != null && String(row.voucher_no).trim()) {
    line.voucher_no = String(row.voucher_no).trim()
  }
  return line
}

function rowScope(
  kind: InvoiceRowKind,
  invoiceDate: string | null,
): RecoveryPreviewScope {
  if (kind === 'settlement_only') return 'settlement_only'
  if (kind === 'dms_only') {
    const d = invoiceDate?.slice(0, 10) ?? ''
    if (d && d < BODYSHOP_RECOVERY_PREVIEW_SETTLEMENT_COVERAGE_FROM) return 'historical_dms'
    return 'in_coverage'
  }
  return 'in_coverage'
}

function deriveRecoveryStatus(
  row: Pick<
    InvoiceRecoveryPreviewRow,
    | 'row_kind'
    | 'scope'
    | 'settlement_primary'
    | 'outstanding_amount'
    | 'derived_payment_status'
    | 'do_payment_status'
    | 'dms_match'
    | 'missing_do'
    | 'unallocated_liability'
  >,
): RecoveryPreviewStatus {
  if (row.scope === 'historical_dms') return 'historical'
  if (row.row_kind === 'dms_only' && row.scope === 'in_coverage') return 'recon_exception'
  if (!row.settlement_primary) return 'no_settlement'
  if (row.dms_match === 'differs' || row.missing_do) return 'recon_exception'
  const out = Number(row.outstanding_amount) || 0
  if (out <= 0) {
    const derived = String(row.derived_payment_status ?? '').toLowerCase()
    if (derived === 'received') return 'received'
    return 'received'
  }
  const doSt = String(row.do_payment_status ?? 'pending').toLowerCase()
  if (doSt === 'not_received') return 'not_received'
  if (doSt === 'partial' || derivedPaymentPartial(row.derived_payment_status)) return 'partial'
  return 'open'
}

function derivedPaymentPartial(status: string | null | undefined) {
  return String(status ?? '').toLowerCase() === 'partial'
}

function customerReceiptWithBusyVoucher(line: PreviewSettlementLine) {
  return (
    line.party === 'customer' &&
    line.line_type === 'receipt' &&
    line.component === 'CUSTOMER' &&
    !line.is_reversed &&
    String(line.voucher_no ?? '').trim().length > 0
  )
}

async function fetchAllBodyshopDmsInvoices(): Promise<DmsInvoiceRow[]> {
  const raw = await pageAll<Record<string, unknown>>('psf_revenue_dms', (from, to) =>
    supabase
      .from('psf_revenue_dms')
      .select(
        'id, job_card_number, invoice_number, invoice_date, total_invoice_amount, invoice_status, account, sr_type',
      )
      .ilike('sr_type', '%accident%')
      .order('id')
      .range(from, to),
  )
  const out: DmsInvoiceRow[] = []
  for (const row of raw) {
    const srType = row.sr_type == null ? null : String(row.sr_type)
    if (!isAccidentSrType(srType)) continue
    if (isCancelledInvoiceStatus(row.invoice_status)) continue
    const jc = String(row.job_card_number ?? '').trim()
    if (!jc) continue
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
      sr_type: srType,
    })
  }
  return out
}

async function fetchAllBilledRepairCards(): Promise<BilledRepairCardRow[]> {
  const raw = await pageAll<Record<string, unknown>>('bodyshop_repair_cards', (from, to) =>
    supabase
      .from('bodyshop_repair_cards')
      .select(
        'id, job_card_no, reg_number, customer_name, branch, sa_name, insurance_company, customer_type, overall_status, billed_amount, received_at, claim_intimation_no',
      )
      .order('id')
      .range(from, to),
  )
  const out: BilledRepairCardRow[] = []
  for (const row of raw) {
    const status = String(row.overall_status ?? 'active').toLowerCase()
    if (status === 'cancelled') continue
    const billed = row.billed_amount == null ? NaN : Number(row.billed_amount)
    if (!hasBillingAmountOnCard({ billed_amount: billed })) continue
    const jc = String(row.job_card_no ?? '').trim()
    if (!jc) continue
    out.push({
      repair_card_id: Number(row.id),
      job_card_no: jc,
      reg_number: row.reg_number == null ? null : String(row.reg_number),
      customer_name: row.customer_name == null ? null : String(row.customer_name),
      branch: row.branch == null ? null : String(row.branch),
      sa_name: row.sa_name == null ? null : String(row.sa_name),
      insurance_company: row.insurance_company == null ? null : String(row.insurance_company),
      customer_type: row.customer_type == null ? null : String(row.customer_type),
      overall_status: row.overall_status == null ? null : String(row.overall_status),
      billed_amount: billed,
      received_at: row.received_at == null ? null : String(row.received_at).slice(0, 10),
      claim_intimation_no:
        row.claim_intimation_no == null ? null : String(row.claim_intimation_no).trim() || null,
    })
  }
  return out
}

function latestDmsByJobCard(dmsInvoices: DmsInvoiceRow[]): Map<string, DmsInvoiceRow> {
  const map = new Map<string, DmsInvoiceRow>()
  for (const d of dmsInvoices) {
    const jc = normJc(d.job_card_number)
    const prev = map.get(jc)
    if (!prev || String(d.invoice_date ?? '') > String(prev.invoice_date ?? '')) map.set(jc, d)
  }
  return map
}

function resolveCardInvoiceDate(
  invoiceDate: string | null | undefined,
  jobCardNo: string,
  receivedAt: string | null | undefined,
  dmsByJc: Map<string, DmsInvoiceRow>,
): string | null {
  if (invoiceDate) return String(invoiceDate).slice(0, 10)
  const dms = dmsByJc.get(normJc(jobCardNo))
  if (dms?.invoice_date) return dms.invoice_date
  if (receivedAt) return String(receivedAt).slice(0, 10)
  return null
}

/** DMS rows may key invoices by VRN; prefer repair card `job_card_no` once linked. */
function applyRepairCardJobCardNo(
  index: Map<string, MutableRow>,
  billedCards: BilledRepairCardRow[],
): void {
  if (billedCards.length === 0) return
  const byRepairCardId = new Map(billedCards.map((c) => [c.repair_card_id, c.job_card_no]))
  for (const m of index.values()) {
    if (m.repair_card_id == null) continue
    const jc = byRepairCardId.get(m.repair_card_id)
    if (jc) m.job_card_no = jc
  }
}

function attachBilledRepairCards(
  index: Map<string, MutableRow>,
  billedCards: BilledRepairCardRow[],
  settlementCardIds: Set<number>,
  dmsByJc: Map<string, DmsInvoiceRow>,
) {
  for (const c of billedCards) {
    if (settlementCardIds.has(c.repair_card_id)) continue
    const jc = normJc(c.job_card_no)
    let attached = false
    for (const m of index.values()) {
      if (normJc(m.job_card_no) !== jc || m.repair_card_id != null) continue
      m.repair_card_id = c.repair_card_id
      m.billed_amount = c.billed_amount
      m.received_at = c.received_at
      m.reg_number = c.reg_number
      m.customer_name = c.customer_name
      m.branch = c.branch
      m.sa_name = c.sa_name
      m.insurance_company = c.insurance_company
      m.customer_type = c.customer_type
      m.overall_status = c.overall_status
      if (!m.invoice_date) {
        m.invoice_date = resolveCardInvoiceDate(null, c.job_card_no, c.received_at, dmsByJc)
      }
      attached = true
      break
    }
    if (attached) continue
    const dms = dmsByJc.get(jc)
    const rowKey = settlementOnlyKey(c.repair_card_id)
    index.set(rowKey, {
      row_key: rowKey,
      dms_id: dms?.id ?? null,
      repair_card_id: c.repair_card_id,
      job_card_no: c.job_card_no,
      reg_number: c.reg_number,
      customer_name: c.customer_name,
      branch: c.branch,
      sa_name: c.sa_name,
      insurance_company: c.insurance_company,
      customer_type: c.customer_type,
      overall_status: c.overall_status,
      invoice_number: dms?.invoice_number ?? null,
      invoice_date: resolveCardInvoiceDate(null, c.job_card_no, c.received_at, dmsByJc),
      settlement_invoice_amount: null,
      dms_invoice_amount: dms?.total_invoice_amount ?? null,
      dms_invoice_number: dms?.invoice_number ?? null,
      invoice_account: dms?.account ?? null,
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
      do_status: null,
      has_dms: Boolean(dms),
      has_settlement: false,
      billed_amount: c.billed_amount,
      received_at: c.received_at,
      needs_accounts_review: false,
    })
  }
}

function markRepairCardInvoicePrimaries(rows: InvoiceRecoveryPreviewRow[]) {
  const primaryKeyByCard = new Map<number, string>()
  for (const r of rows) {
    if (!r.repair_card_id) continue
    if (!hasBillingAmountOnCard({ billed_amount: r.billed_amount ?? r.repair_card_invoice_amount })) continue
    if (r.settlement_primary) {
      primaryKeyByCard.set(r.repair_card_id, r.row_key)
    }
  }
  for (const r of rows) {
    if (!r.repair_card_id || primaryKeyByCard.has(r.repair_card_id)) continue
    if (r.row_kind !== 'card_only' && r.row_kind !== 'matched' && r.row_kind !== 'dms_only') continue
    if (!hasBillingAmountOnCard({ billed_amount: r.billed_amount })) continue
    primaryKeyByCard.set(r.repair_card_id, r.row_key)
  }
  for (const r of rows) {
    const primary = r.repair_card_id != null && primaryKeyByCard.get(r.repair_card_id) === r.row_key
    r.repair_card_primary = Boolean(primary)
    r.repair_card_invoice_amount =
      primary && hasBillingAmountOnCard({ billed_amount: r.billed_amount })
        ? round2(Number(r.billed_amount) || 0)
        : null
  }
}

async function fetchBodyshopSettlementLinesForRepairCards(
  repairCardIds: number[],
): Promise<PreviewSettlementLine[]> {
  if (repairCardIds.length === 0) return []
  const columns =
    'id, repair_card_id, party, line_type, component, amount, payment_mode, txn_date, reference, is_reversed'
  const out: PreviewSettlementLine[] = []
  const idChunk = 250
  for (let c = 0; c < repairCardIds.length; c += idChunk) {
    const cardSlice = repairCardIds.slice(c, c + idChunk)
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('bodyshop_settlement_lines')
        .select(columns)
        .in('repair_card_id', cardSlice)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) {
        throw new Error(`bodyshop_settlement_lines: ${error.message || ''}`)
      }
      const raw = Array.isArray(data) ? data : []
      for (const row of raw) {
        if (typeof row !== 'object' || row == null) continue
        const parsed = parseSettlementLine(row as Record<string, unknown>)
        if (parsed) out.push(parsed)
      }
      if (raw.length < PAGE) break
    }
  }
  return out
}

function uniqueRepairCardIdsForPreviewLoad(input: {
  settlements: SettlementRow[]
  billedRepairCards: BilledRepairCardRow[]
  legacyRecovery: DoRecoveryRow[]
}): number[] {
  const ids = new Set<number>()
  for (const s of input.settlements) {
    if (s.repair_card_id != null) ids.add(s.repair_card_id)
  }
  for (const c of input.billedRepairCards) {
    if (c.repair_card_id != null) ids.add(c.repair_card_id)
  }
  for (const l of input.legacyRecovery) {
    if (l.repair_card_id != null) ids.add(l.repair_card_id)
  }
  return [...ids]
}

async function fetchAllSettlements(): Promise<SettlementRow[]> {
  const raw = await pageAll<Record<string, unknown>>('bodyshop_settlements', (from, to) =>
    supabase
      .from('bodyshop_settlements')
      .select(
        `repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount, invoice_account,
        do_amount, do_released_amount, insurance_due_amount, customer_remaining_amount, customer_posted_amount,
        customer_settlement_kind, customer_diff_amount, customer_payment_status, do_payment_status,
        outstanding_amount, derived_payment_status,         do_status, needs_accounts_review,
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
      needs_accounts_review: Boolean(row.needs_accounts_review),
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

function rollupLines(lines: PreviewSettlementLine[]): LedgerRollup {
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
    if (customerReceiptWithBusyVoucher(line)) busyVouchers += 1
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

function computeUnallocated(
  m: MutableRow,
  dmsMatch: InvoiceDmsMatch,
  scope: RecoveryPreviewScope,
): number {
  const kind = classifyRow(m)
  if (kind === 'dms_only') {
    if (scope === 'historical_dms') return 0
    return round2(Number(m.dms_invoice_amount) || 0)
  }
  if (kind === 'settlement_only') {
    const amt = m.settlement_invoice_amount ?? 0
    return round2(Math.max(0, amt))
  }
  if (kind === 'matched' && dmsMatch.status === 'differs' && dmsMatch.diff != null) {
    return round2(Math.abs(dmsMatch.diff))
  }
  return 0
}

/** DMS amount when linked; otherwise settlement invoice (e.g. settlement-only awaiting DMS). */
export function recoveryAuthoritativeInvoiceAmount(input: {
  dms_id: number | null
  dms_invoice_amount: number | null
  settlement_invoice_amount?: number | null
}): number | null {
  const dms = input.dms_invoice_amount == null ? NaN : Number(input.dms_invoice_amount)
  if (input.dms_id != null && Number.isFinite(dms) && dms > 0) return dms
  const settled =
    input.settlement_invoice_amount == null ? NaN : Number(input.settlement_invoice_amount)
  if (Number.isFinite(settled) && settled > 0) return settled
  return null
}

export function authoritativeInvoiceAmountOnRow(
  r: Pick<
    InvoiceRecoveryPreviewRow,
    'dms_id' | 'dms_invoice_amount' | 'invoice_amount' | 'settlement_primary' | 'row_kind'
  >,
): number {
  const fromFields = recoveryAuthoritativeInvoiceAmount({
    dms_id: r.dms_id,
    dms_invoice_amount: r.dms_invoice_amount,
    settlement_invoice_amount: r.invoice_amount,
  })
  return fromFields != null && fromFields > 0 ? fromFields : Number(r.invoice_amount) || 0
}

function invoicedAmountForRow(
  r: Pick<
    InvoiceRecoveryPreviewRow,
    'settlement_primary' | 'row_kind' | 'invoice_amount' | 'dms_invoice_amount' | 'dms_id'
  >,
  seenDms: Set<number>,
): number {
  const amt = recoveryAuthoritativeInvoiceAmount({
    dms_id: r.dms_id,
    dms_invoice_amount: r.dms_invoice_amount,
    settlement_invoice_amount: r.invoice_amount,
  })
  if (r.settlement_primary && amt != null && amt > 0) return amt
  if (r.row_kind === 'dms_only' && r.dms_id != null) {
    if (seenDms.has(r.dms_id)) return 0
    seenDms.add(r.dms_id)
    return Number(r.dms_invoice_amount) || 0
  }
  return 0
}

function recoveredAmountForPrimary(
  r: Pick<InvoiceRecoveryPreviewRow, 'card_fin' | 'main_posted' | 'gst_posted' | 'tds_posted' | 'customer_receipt_total' | 'customer_refund_total'>,
): number {
  if (r.card_fin) return r.card_fin.applied_settlement
  return (
    (Number(r.main_posted) || 0) +
    (Number(r.gst_posted) || 0) +
    (Number(r.tds_posted) || 0) +
    (Number(r.customer_receipt_total) || 0) -
    (Number(r.customer_refund_total) || 0)
  )
}

export type UniqueInvoiceArTotals = {
  invoice_count: number
  total_invoice: number
  settlement_recorded_gross: number
  applied_settlement: number
  approved_waiver: number
  total_outstanding: number
  insurance_due: number
  customer_due: number
  unallocated_due: number
  insurance_excess: number
  customer_excess: number
  identity_gap_sum: number
  identity_gap_rows: number
}

/** Unique valid invoices: settlement-primary per card + DMS-only in coverage not double-counted. */
export function summarizeUniqueInvoiceAr(
  rows: InvoiceRecoveryPreviewRow[],
): UniqueInvoiceArTotals {
  const settlementCards = new Set<number>()
  const dmsIds = new Set<number>()
  const out: UniqueInvoiceArTotals = {
    invoice_count: 0,
    total_invoice: 0,
    settlement_recorded_gross: 0,
    applied_settlement: 0,
    approved_waiver: 0,
    total_outstanding: 0,
    insurance_due: 0,
    customer_due: 0,
    unallocated_due: 0,
    insurance_excess: 0,
    customer_excess: 0,
    identity_gap_sum: 0,
    identity_gap_rows: 0,
  }

  const addFin = (fin: CardFinancialSnapshot, invoiceAmount: number) => {
    out.invoice_count += 1
    out.total_invoice += invoiceAmount
    out.settlement_recorded_gross += fin.settlement_recorded_gross
    out.applied_settlement += fin.applied_settlement
    out.approved_waiver += fin.insurance_adjusted
    out.total_outstanding += fin.total_outstanding
    out.insurance_due += fin.insurance_due
    out.customer_due += fin.customer_due
    out.unallocated_due += fin.unallocated_due
    out.insurance_excess += fin.insurance_excess
    out.customer_excess += fin.customer_excess
    if (Math.abs(fin.identity_gap) > 0.01) out.identity_gap_rows += 1
    out.identity_gap_sum += fin.identity_gap
  }

  for (const r of rows) {
    if (!r.settlement_primary || r.repair_card_id == null) continue
    if (settlementCards.has(r.repair_card_id)) continue
    settlementCards.add(r.repair_card_id)
    if (r.dms_id != null) dmsIds.add(r.dms_id)
    const fin = r.card_fin
    if (!fin) continue
    const inv = authoritativeInvoiceAmountOnRow(r)
    if (inv <= 0) continue
    addFin(fin, inv)
  }

  for (const r of rows) {
    if (r.row_kind !== 'dms_only' || r.scope !== 'in_coverage' || r.dms_id == null) continue
    if (dmsIds.has(r.dms_id)) continue
    dmsIds.add(r.dms_id)
    const fin = r.card_fin ?? computeDmsOnlyArSnapshot(r.dms_invoice_amount)
    const inv = Number(r.dms_invoice_amount) || 0
    if (inv <= 0) continue
    addFin(fin, inv)
  }

  for (const k of Object.keys(out) as (keyof UniqueInvoiceArTotals)[]) {
    if (k === 'invoice_count' || k === 'identity_gap_rows') continue
    ;(out as Record<string, number>)[k] = round2((out as Record<string, number>)[k])
  }
  return out
}

export function buildRecoveryPreviewInvoiceIndex(input: {
  dmsInvoices: DmsInvoiceRow[]
  settlements: SettlementRow[]
  billedRepairCards: BilledRepairCardRow[]
  legacyRecovery: DoRecoveryRow[]
  linesByCard: Map<number, PreviewSettlementLine[]>
  period?: RecoveryPreviewPeriod
}): InvoiceRecoveryPreviewRow[] {
  const period = input.period ?? defaultRecoveryPreviewPeriod()
  const index = new Map<string, MutableRow>()
  const legacyById = new Map(input.legacyRecovery.map((r) => [r.repair_card_id, r]))
  const dmsByJc = latestDmsByJobCard(input.dmsInvoices)
  const settlementCardIds = new Set(input.settlements.map((s) => s.repair_card_id))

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
      sa_name: null,
      insurance_company: null,
      customer_type: null,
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
      do_status: null,
      has_dms: true,
      has_settlement: false,
      billed_amount: null,
      received_at: null,
      needs_accounts_review: false,
    })
  }

  attachBilledRepairCards(index, input.billedRepairCards, settlementCardIds, dmsByJc)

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
      m.do_status = s.do_status
      m.reg_number = s.reg_number
      m.customer_name = s.customer_name
      m.branch = s.branch
      m.sa_name = s.sa_name
      m.insurance_company = s.insurance_company
      if (!m.customer_type) {
        const cardMeta = input.billedRepairCards.find((c) => c.repair_card_id === s.repair_card_id)
        m.customer_type = cardMeta?.customer_type ?? null
      }
      m.overall_status = s.overall_status
      m.billed_amount = s.billed_amount
      m.needs_accounts_review = s.needs_accounts_review
      if (!m.invoice_account) m.invoice_account = s.invoice_account
      if (!m.invoice_date) {
        m.invoice_date = resolveCardInvoiceDate(s.invoice_date, s.job_card_no, m.received_at, dmsByJc)
      }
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
        sa_name: s.sa_name,
        insurance_company: s.insurance_company,
        customer_type:
          input.billedRepairCards.find((c) => c.repair_card_id === s.repair_card_id)?.customer_type ?? null,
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
        do_status: s.do_status,
        has_dms: false,
        has_settlement: true,
        billed_amount: s.billed_amount,
        received_at: null,
        needs_accounts_review: s.needs_accounts_review,
      })
      settlementPrimaryKeyByCard.set(s.repair_card_id, rowKey)
    }
  }

  applyRepairCardJobCardNo(index, input.billedRepairCards)

  const rows: InvoiceRecoveryPreviewRow[] = []
  for (const m of index.values()) {
    const kind = classifyRow(m)
    const displayInvoice = recoveryAuthoritativeInvoiceAmount({
      dms_id: m.dms_id,
      dms_invoice_amount: m.dms_invoice_amount,
      settlement_invoice_amount: m.settlement_invoice_amount,
    })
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

    const scope = rowScope(kind, m.invoice_date ?? null)
    const unallocated = computeUnallocated(m, dmsMatch, scope)
    const adjustmentAmount = settlementPrimary ? rollup.waiver : 0
    const insDueComponent = settlementPrimary ? Number(m.insurance_due_amount) || 0 : 0
    const custDueComponent = settlementPrimary ? Number(m.customer_remaining_amount) || 0 : 0
    const outAmt = settlementPrimary ? Number(m.outstanding_amount) : NaN
    const componentGap =
      settlementPrimary && Number.isFinite(outAmt)
        ? round2(insDueComponent + custDueComponent - outAmt)
        : 0
    const draft: InvoiceRecoveryPreviewRow = {
      row_key: m.row_key,
      row_kind: kind,
      dms_id: m.dms_id,
      repair_card_id: m.repair_card_id,
      settlement_primary: settlementPrimary,
      job_card_no: m.job_card_no,
      reg_number: m.reg_number,
      customer_name: m.customer_name,
      branch: m.branch,
      sa_name: m.sa_name,
      insurance_company: m.insurance_company,
      customer_type: m.customer_type,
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
      unallocated_liability: unallocated,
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
      invoice_account: m.invoice_account,
      in_legacy_recovery_list: Boolean(legacy),
      legacy_insurance_due: legacyDue,
      insurance_due_delta_vs_legacy: delta,
      scope,
      recovery_status: 'no_settlement',
      adjustment_amount: round2(adjustmentAmount),
      component_gap_amount: componentGap,
      in_period: invoiceInPeriod(m.invoice_date, period),
      repair_card_primary: false,
      repair_card_invoice_amount: null,
      billed_amount: m.billed_amount,
      invoice_dms_recon_flag: settlementPrimary && m.needs_accounts_review,
      card_fin: settlementPrimary
        ? computeCardFinancialSnapshot({
            invoice_amount: displayInvoice,
            do_amount: m.do_amount,
            do_status: m.do_status,
            customer_settlement_kind: m.customer_settlement_kind as import('./bodyshopArPosition').BodyshopSettlementKind,
            customer_diff_amount: m.customer_diff_amount,
            customer_payment_status: m.customer_payment_status,
            insurance_due_amount: m.insurance_due_amount,
            customer_remaining_amount: m.customer_remaining_amount,
            outstanding_amount: m.outstanding_amount,
            main_posted: rollup.main,
            gst_posted: rollup.gst,
            tds_posted: rollup.tds,
            waiver_posted: rollup.waiver,
            customer_receipt_total: rollup.customerReceipt,
            customer_refund_total: rollup.customerRefund,
          })
        : null,
    }
    draft.recovery_status = deriveRecoveryStatus(draft)
    rows.push(draft)
  }

  markRepairCardInvoicePrimaries(rows)

  for (const r of rows) {
    if (r.card_fin != null) continue
    if (
      r.row_kind === 'dms_only' &&
      r.scope === 'in_coverage' &&
      (Number(r.dms_invoice_amount) || 0) > 0
    ) {
      r.card_fin = computeDmsOnlyArSnapshot(r.dms_invoice_amount)
    }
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
  paymentLines: PreviewSettlementLine[],
  period: RecoveryPreviewPeriod = defaultRecoveryPreviewPeriod(),
): RecoveryPreviewReconciliation {
  const periodRows = rows.filter((r) => r.in_period)
  const primaryRows = periodRows.filter((r) => r.settlement_primary)
  const legacyOpen = legacyRecovery.filter(
    (r) => openInsuranceDue(r.insurance_due_amount) && invoiceInPeriod(r.invoice_date, period),
  )
  const legacyOpenDue = legacyOpen.reduce((s, r) => s + (Number(r.insurance_due_amount) || 0), 0)

  const previewOpenDue = primaryRows.reduce(
    (s, r) => s + Math.max(0, Number(r.insurance_due_amount) || 0),
    0,
  )
  const previewOpenCount = primaryRows.filter((r) => openInsuranceDue(r.insurance_due_amount)).length

  const dmsIds = new Set<number>()
  let totalDmsBilled = 0
  for (const r of periodRows) {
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
  let waiverTotal = 0
  let totalInvoiced = 0
  let totalRecovered = 0
  const invoicedDms = new Set<number>()
  for (const r of primaryRows) {
    if (r.repair_card_id == null || settlementCards.has(r.repair_card_id)) continue
    settlementCards.add(r.repair_card_id)
    totalSettlementBilled += Number(r.invoice_amount) || 0
    insuranceDue += Math.max(0, Number(r.insurance_due_amount) || 0)
    customerOut += Math.max(0, Number(r.customer_remaining_amount) || 0)
    combinedOut += accountsBodyshopOutstandingAmount(r)
    waiverTotal += Number(r.adjustment_amount) || 0
    totalInvoiced += Number(r.invoice_amount) || 0
    totalRecovered += recoveredAmountForPrimary(r)
  }
  for (const r of periodRows) {
    if (r.row_kind !== 'dms_only' || r.scope !== 'in_coverage') continue
    totalInvoiced += invoicedAmountForRow(r, invoicedDms)
  }

  const periodCardIds = new Set(
    primaryRows.map((r) => r.repair_card_id).filter((id): id is number => id != null),
  )
  const scopedLines = paymentLines.filter((l) => periodCardIds.has(l.repair_card_id))
  const activeLines = scopedLines.filter((l) => !l.is_reversed && l.line_type !== 'reversal')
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

  const uniqueAr = summarizeUniqueInvoiceAr(periodRows)
  const componentDue = round2(uniqueAr.insurance_due + uniqueAr.customer_due + uniqueAr.unallocated_due)
  const adjustments = round2(waiverTotal)
  const dmsOnlyInCoverage = periodRows.filter(
    (r) => r.row_kind === 'dms_only' && r.scope === 'in_coverage',
  ).length
  const exceptionRows = periodRows.filter(
    (r) => r.recovery_status === 'recon_exception' || r.insurer_mismatch,
  ).length
  const historicalCount = periodRows.filter((r) => r.scope === 'historical_dms').length

  return {
    total_invoiced: uniqueAr.total_invoice,
    total_recovered: uniqueAr.applied_settlement,
    total_outstanding: uniqueAr.total_outstanding,
    insurance_due: uniqueAr.insurance_due,
    customer_due: uniqueAr.customer_due,
    adjustments,
    primary_card_count: settlementCards.size,
    open_card_count: primaryRows.filter((r) => (Number(r.outstanding_amount) || 0) > 0).length,
    exception_row_count: exceptionRows,
    historical_dms_row_count: historicalCount,
    unallocated_in_coverage: round2(
      periodRows.reduce((s, r) => s + (Number(r.unallocated_liability) || 0), 0),
    ),
    invoice_row_count: periodRows.length,
    dms_invoice_rows: dmsIds.size,
    settlement_linked_rows: settlementCards.size,
    matched_rows: periodRows.filter((r) => r.row_kind === 'matched').length,
    dms_only_rows: periodRows.filter((r) => r.row_kind === 'dms_only').length,
    settlement_only_rows: periodRows.filter((r) => r.row_kind === 'settlement_only').length,
    dms_only_in_coverage_rows: dmsOnlyInCoverage,
    total_dms_billed: round2(totalDmsBilled),
    total_settlement_billed: round2(totalSettlementBilled),
    component_due_total: componentDue,
    component_vs_outstanding_delta: round2(componentDue - uniqueAr.total_outstanding),
    legacy_open_insurance_due: round2(legacyOpenDue),
    legacy_open_count: legacyOpen.length,
    preview_open_insurance_due: round2(previewOpenDue),
    preview_open_count: previewOpenCount,
    insurance_due_total_delta: round2(previewOpenDue - legacyOpenDue),
    dms_mismatch_count: periodRows.filter((r) => r.dms_match === 'differs').length,
    insurer_mismatch_count: periodRows.filter((r) => r.insurer_mismatch).length,
    missing_do_count: periodRows.filter((r) => r.missing_do).length,
    invoiced_not_on_legacy_recovery: primaryRows.filter(
      (r) => openInsuranceDue(r.insurance_due_amount) && !r.in_legacy_recovery_list,
    ).length,
    legacy_row_count: legacyRecovery.length,
    payment_lines_unique: scopedLines.length,
    payment_insurance_posted_unique: round2(insurancePosted),
    payment_customer_posted_unique: round2(customerPosted),
    ledger_rollups_match_lines: Math.abs(primaryRollupInsurance - insurancePosted) < 0.02,
    period,
  }
}

export function rowMatchesPreviewKpiFocus(row: InvoiceRecoveryPreviewRow, focus: PreviewKpiFocus): boolean {
  if (focus === 'all') return true
  if (focus === 'invoiced') {
    if (row.settlement_primary && (Number(row.invoice_amount) || 0) > 0) return true
    return row.row_kind === 'dms_only' && row.scope === 'in_coverage' && (Number(row.dms_invoice_amount) || 0) > 0
  }
  if (focus === 'recovered') {
    return row.settlement_primary && recoveredAmountForPrimary(row) > 0
  }
  if (focus === 'outstanding') {
    return row.settlement_primary && (Number(row.outstanding_amount) || 0) > 0
  }
  if (focus === 'insurance_due') {
    return row.settlement_primary && (Number(row.insurance_due_amount) || 0) > 0
  }
  if (focus === 'customer_due') {
    return row.settlement_primary && (Number(row.customer_remaining_amount) || 0) > 0
  }
  if (focus === 'adjustments') {
    return row.settlement_primary && (Number(row.adjustment_amount) || 0) + (Number(row.component_gap_amount) || 0) > 0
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

export type BodyshopRecoveryPreviewLoadOptions = {
  /** When omitted, loads via `list_bodyshop_do_recovery` (requires bodyshop_recovery module / admin). */
  legacyRecovery?: DoRecoveryRow[]
  period?: RecoveryPreviewPeriod
}

/** Read-only invoice-level union (every DMS bodyshop invoice row + settlements + ledger + legacy Recovery). */
export async function loadBodyshopRecoveryPreviewDataset(
  options?: BodyshopRecoveryPreviewLoadOptions,
): Promise<BodyshopRecoveryPreviewDataset> {
  const [dmsInvoices, settlements, billedRepairCards, legacyRecovery, autoApplyEvents, managedExceptionsOpen] =
    await Promise.all([
      fetchAllBodyshopDmsInvoices(),
      fetchAllSettlements(),
      fetchAllBilledRepairCards(),
      options?.legacyRecovery != null
        ? Promise.resolve(options.legacyRecovery)
        : listBodyshopDoRecovery(),
      fetchBodyshopAutoApplyEvents().catch(() => [] as BodyshopAutoApplyEventRow[]),
      listInsuranceReconManagedExceptionsOpen().catch(() => [] as InsuranceReconManagedExceptionRow[]),
    ])

  const repairCardIds = uniqueRepairCardIdsForPreviewLoad({
    settlements,
    billedRepairCards,
    legacyRecovery,
  })
  const paymentLines = await fetchBodyshopSettlementLinesForRepairCards(repairCardIds)

  let mailboxRecon: InsuranceReconGapRow[] = []
  let mailbox_load: RecoveryPreviewMailboxLoadState = {
    status: 'empty',
    error_message: null,
    row_count: 0,
  }
  try {
    mailboxRecon = await loadInsuranceReconGapRows({
      /** Full mailbox queue (≤5000 rows per RPC cap) — not invoice-period scoped. */
      since: insuranceReconSinceForScope('all_loaded'),
    })
    mailbox_load = {
      status: mailboxRecon.length > 0 ? 'ok' : 'empty',
      error_message: null,
      row_count: mailboxRecon.length,
    }
  } catch (e) {
    const errMsg =
      e instanceof Error
        ? e.message
        : typeof e === 'object' && e != null && 'message' in e
          ? String((e as { message: unknown }).message)
          : String(e)
    mailbox_load = {
      status: 'failed',
      error_message: errMsg,
      row_count: 0,
    }
    mailboxRecon = []
  }
  const linesByCard = new Map<number, PreviewSettlementLine[]>()
  for (const line of paymentLines) {
    const cur = linesByCard.get(line.repair_card_id) ?? []
    cur.push(line)
    linesByCard.set(line.repair_card_id, cur)
  }
  const period = options?.period ?? defaultRecoveryPreviewPeriod()
  const claimIntimationByCardId: Record<number, string | null> = {}
  for (const c of billedRepairCards) {
    claimIntimationByCardId[c.repair_card_id] = c.claim_intimation_no
  }
  const builtRows = buildRecoveryPreviewInvoiceIndex({
    dmsInvoices,
    settlements,
    billedRepairCards,
    legacyRecovery,
    linesByCard,
    period,
  })
  const identityMap = await loadBodyshopInsurerIdentityMap().catch(() => new Map())
  const settlementMaps = await loadBodyshopSettlementInsurerIdentityMaps().catch(() => ({
    bySettlementId: new Map(),
    byRepairCardAccount: new Map(),
  }))
  const rows = builtRows.map((row) => {
    if (row.repair_card_id == null) return row
    const ident = identityMap.get(row.repair_card_id)
    const invoiceIdent = settlementMaps.byRepairCardAccount.get(
      `${row.repair_card_id}:${String(row.invoice_account ?? '')
        .trim()
        .toLowerCase()}`,
    )
    const patch: Partial<InvoiceRecoveryPreviewRow> = {}
    if (ident) {
      patch.business_company_id = ident.business_company_id
      patch.business_display_name = ident.business_display_name
    }
    if (invoiceIdent) {
      patch.invoice_business_company_id = invoiceIdent.business_company_id
      patch.invoice_business_display_name = invoiceIdent.business_display_name
    }
    if (Object.keys(patch).length === 0) return row
    return { ...row, ...patch }
  })
  return {
    rows,
    reconciliation: reconcileRecoveryPreview(rows, legacyRecovery, paymentLines, period),
    loaded_at: new Date().toISOString(),
    payment_lines: paymentLines,
    legacy_recovery: legacyRecovery,
    mailbox_recon: mailboxRecon,
    mailbox_load,
    claim_intimation_by_card_id: claimIntimationByCardId,
    auto_apply_events: autoApplyEvents,
    managed_exceptions_open: managedExceptionsOpen,
    sources: {
      dms_invoices: dmsInvoices.length,
      billed_repair_cards: billedRepairCards.length,
      settlements: settlements.length,
      legacy_recovery: legacyRecovery.length,
      payment_lines: paymentLines.length,
      mailbox_recon: mailboxRecon.length,
      auto_apply_events: autoApplyEvents.length,
      managed_exceptions_open: managedExceptionsOpen.length,
    },
  }
}

async function fetchBodyshopAutoApplyEvents(): Promise<BodyshopAutoApplyEventRow[]> {
  const { data, error } = await supabase.rpc('list_bodyshop_auto_apply_events')
  if (error) throw error
  return (data ?? []).map((row: Record<string, unknown>) => ({
    repair_card_id: Number(row.repair_card_id),
    apply_category: String(row.apply_category) as BodyshopAutoApplyEventRow['apply_category'],
    amount_inr: row.amount_inr != null ? Number(row.amount_inr) : null,
    applied_at: String(row.applied_at),
    first_applied_at: row.first_applied_at != null ? String(row.first_applied_at) : null,
    last_activity_at: row.last_activity_at != null ? String(row.last_activity_at) : null,
    source_system: String(row.source_system ?? ''),
    detail: row.detail != null ? String(row.detail) : null,
    evidence:
      row.evidence && typeof row.evidence === 'object' && !Array.isArray(row.evidence)
        ? (row.evidence as Record<string, unknown>)
        : {},
  }))
}