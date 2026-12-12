/**
 * Cash Book (DBL-0198) RPC wrappers. Every write goes through a SECURITY DEFINER RPC that
 * checks permissions, locks the branch, checks cash in hand, numbers the voucher and writes audit_logs.
 */
import { supabase } from '../supabase'
import { settlementRpcError } from './bodyshopSettlement'
import type { RecoveryInstalment, TallyImportRow } from '../cashBook/core'

export type VoucherType = 'RCPT' | 'PYMT' | 'CNTR'
export type EntryKind = 'auto' | 'manual' | 'import'
export type StaffPaymentType = 'advance' | 'salary' | 'advance_return' | 'allowance'

export interface CashBookVoucherSeries {
  voucher_type: VoucherType
  prefix: string
  next_no: number
  pad_width: number
  next_voucher: string
  max_used: number
}

export interface CashBookBranch {
  branch: string
  opening_balance: number
  opening_date: string
  auto_post_from: string
  holding_limit: number
  default_bank_account: string
  is_active: boolean
  cash_in_hand: number
  can_post: boolean
  /** Cash book entries + Tally import batches. A branch can be deleted only while this is 0 (DBL-0200). */
  entry_count: number
  voucher_series: CashBookVoucherSeries[] | null
}

export interface CashBookHead {
  id: number
  name: string
  kind: 'expense' | 'vendor' | 'salary'
  is_vehicle_related: boolean
  is_active: boolean
  sort_order: number
}

export interface CashReceiptSource {
  id: number
  name: string
  needs_vehicle: boolean
  needs_staff: boolean
  is_active: boolean
  sort_order: number
}

export interface CashBookContext {
  today: string
  is_admin: boolean
  can_view: boolean
  branches: CashBookBranch[]
  heads: CashBookHead[]
  sources: CashReceiptSource[]
}

export interface CashBookEntry {
  id: number
  branch: string
  entry_date: string
  voucher_type: VoucherType
  voucher_no: string | null
  entry_kind: EntryKind
  head_id: number | null
  account_name: string
  party_name: string | null
  party_mobile: string | null
  vehicle_reg_no: string | null
  vehicle_in_master: boolean
  employee_code: string | null
  staff_payment_type: StaffPaymentType | null
  salary_month: string | null
  advance_recovered: number
  payroll_advance_id: number | null
  receipt_source_id: number | null
  source_table: string | null
  source_id: number | null
  jc_number: string | null
  invoice_number: string | null
  bank_account: string | null
  cash_in: number
  cash_out: number
  narration: string | null
  reference: string | null
  status: 'posted' | 'reversed'
  reverses_entry_id: number | null
  reversal_reason: string | null
  import_batch_id: number | null
  created_by: string | null
  created_at: string
  head_name?: string | null
  head_kind?: string | null
  receipt_source_name?: string | null
  employee_name?: string | null
  balance?: number
  cash_in_hand?: number
}

export interface CashBookSummary {
  branch: string
  from: string
  to: string
  opening: number
  receipts: number
  auto_receipts: number
  auto_receipt_count: number
  payments: number
  deposits: number
  closing: number
  cash_in_hand: number
  holding_limit: number
  opening_balance: number
  opening_date: string
  voucher_count: number
}

export interface CashBookDay {
  day: string
  opening: number
  receipts: number
  payments: number
  deposits: number
  closing: number
  vouchers: number
}

export interface LedgerFilters {
  from?: string | null
  to?: string | null
  voucherType?: VoucherType | null
  autoOnly?: boolean
  search?: string | null
  vehicle?: string | null
  employeeCode?: string | null
  headId?: number | null
  limit?: number
  offset?: number
}

export interface LedgerResult {
  total: number
  total_in: number
  total_out: number
  rows: CashBookEntry[]
}

export interface HeadTotal {
  head_id: number | null
  head_name: string
  kind: string | null
  is_vehicle_related: boolean
  entries: number
  amount: number
}

export interface VehicleTotal {
  vehicle_reg_no: string
  in_master: boolean
  payments: number
  spent: number
  receipts: number
  heads: string | null
  last_paid: string | null
}

export interface VehicleHistory {
  reg: string
  valid: boolean
  vehicle: { reg_number: string; model: string | null; owner_name: string | null } | null
  entries: Array<Pick<CashBookEntry, 'id' | 'entry_date' | 'voucher_no' | 'voucher_type' | 'account_name' | 'narration' | 'cash_in' | 'cash_out' | 'status' | 'reverses_entry_id'>>
}

export interface StaffOption {
  employee_code: string
  employee_name: string
  location: string | null
  department: string | null
  role: string | null
  outstanding: number
  same_branch: boolean
}

export interface StaffAdvanceLite {
  id: number
  issue_date: string
  original_amount: number
  recovered_amount: number
  status: string
  outstanding: number
  notes: string | null
}

export interface StaffContext {
  employee_code: string
  employee_name: string
  location: string | null
  outstanding: number
  advances: StaffAdvanceLite[]
  salary_month: string
  month_finalized: boolean
  payroll_entry: { net_payable: number; advance_deduction: number; gross_payout: number; computed_at: string | null } | null
  scheduled_this_month: number
  salary_cash_paid_this_month: number
  recovered_this_month: number
}

export interface StaffAdvanceRow {
  employee_code: string
  employee_name: string
  location: string | null
  advance_given: number
  recovered_from_salary: number
  returned_in_cash: number
  outstanding: number
  salary_paid_cash: number
  allowance_paid: number
  cash_book_advances: number
  last_activity: string | null
}

export interface StaffDetail {
  employee: { employee_code: string; employee_name: string; location: string | null; department: string | null } | null
  outstanding: number
  advances: Array<{
    id: number
    issue_date: string
    original_amount: number
    recovered_amount: number
    status: string
    deduction_type: string
    notes: string | null
    cash_returns: number
    schedules: Array<{ payroll_month: string; scheduled_amount: number; applied_amount: number; status: string; by_cash_book: boolean }>
  }>
  entries: CashBookEntry[]
}

export interface BackfillResult {
  branch: string
  from: string
  dry_run: boolean
  mechanical_count: number
  mechanical_amount: number
  bodyshop_count: number
  bodyshop_amount: number
  total_count: number
  total_amount: number
  already_posted_count: number
  to_post_count: number
  to_post_amount: number
  actions?: Record<string, number>
}

export interface TallyImportSummary {
  branch: string
  dry_run: boolean
  rows: number
  valid_rows: number
  already_imported: number
  from: string | null
  to: string | null
  receipts: number
  payments: number
  deposits: number
  opening_before: number | null
  closing_after: number | null
  expected_closing: number | null
  closing_matches: boolean | null
  errors: Array<{ row: number; voucher_no: string | null; error: string }>
  unmatched_payment_accounts: Array<{ account: string; count: number; amount: number }>
  imported?: number
  batch_id?: number
}

function num<T extends object>(o: T, keys: Array<keyof T>): T {
  const out = { ...o }
  for (const k of keys) {
    const v = out[k] as unknown
    if (v != null && v !== '') (out as Record<keyof T, unknown>)[k] = Number(v)
  }
  return out
}

const ENTRY_NUMS: Array<keyof CashBookEntry> = ['cash_in', 'cash_out', 'advance_recovered', 'balance', 'cash_in_hand']

function entry(e: CashBookEntry): CashBookEntry {
  return num(e, ENTRY_NUMS)
}

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args ?? {})
  if (error) throw new Error(settlementRpcError(error))
  return data as T
}

export async function fetchCashBookContext(): Promise<CashBookContext> {
  const ctx = await call<CashBookContext>('cash_book_context')
  return {
    ...ctx,
    branches: (ctx.branches ?? []).map((b) => ({
      ...num(b, ['opening_balance', 'holding_limit', 'cash_in_hand', 'entry_count']),
      voucher_series: (b.voucher_series ?? []).map((s) => num(s, ['next_no', 'pad_width', 'max_used'])),
    })),
    heads: ctx.heads ?? [],
    sources: ctx.sources ?? [],
  }
}

export async function fetchCashBookSummary(branch: string, from: string | null, to: string | null): Promise<CashBookSummary> {
  const s = await call<CashBookSummary>('cash_book_summary', { p_branch: branch, p_from: from, p_to: to })
  return num(s, ['opening', 'receipts', 'auto_receipts', 'payments', 'deposits', 'closing', 'cash_in_hand', 'holding_limit', 'opening_balance'])
}

export async function fetchCashBookDaily(branch: string, from: string | null, to: string | null): Promise<CashBookDay[]> {
  const rows = await call<CashBookDay[]>('cash_book_daily', { p_branch: branch, p_from: from, p_to: to })
  return (rows ?? []).map((r) => num(r, ['opening', 'receipts', 'payments', 'deposits', 'closing']))
}

export async function fetchCashBookLedger(branch: string, f: LedgerFilters): Promise<LedgerResult> {
  const r = await call<LedgerResult>('cash_book_ledger', {
    p_branch: branch,
    p_from: f.from || null,
    p_to: f.to || null,
    p_voucher_type: f.voucherType || null,
    p_auto_only: f.autoOnly ?? false,
    p_search: f.search?.trim() || null,
    p_vehicle: f.vehicle?.trim() || null,
    p_employee_code: f.employeeCode || null,
    p_head_id: f.headId ?? null,
    p_limit: f.limit ?? 50,
    p_offset: f.offset ?? 0,
  })
  return { total: Number(r.total), total_in: Number(r.total_in), total_out: Number(r.total_out), rows: (r.rows ?? []).map(entry) }
}

export async function fetchHeadTotals(branch: string, from: string | null, to: string | null): Promise<HeadTotal[]> {
  const rows = await call<HeadTotal[]>('cash_book_head_totals', { p_branch: branch, p_from: from, p_to: to })
  return (rows ?? []).map((r) => num(r, ['amount', 'entries']))
}

export async function fetchVehicleTotals(branch: string, from: string | null, to: string | null, search: string | null): Promise<VehicleTotal[]> {
  const rows = await call<VehicleTotal[]>('cash_book_vehicle_totals', { p_branch: branch, p_from: from, p_to: to, p_search: search || null })
  return (rows ?? []).map((r) => num(r, ['spent', 'receipts', 'payments']))
}

export async function fetchVehicleHistory(branch: string, reg: string): Promise<VehicleHistory> {
  const r = await call<VehicleHistory>('cash_book_vehicle_history', { p_branch: branch, p_reg: reg })
  return { ...r, entries: (r.entries ?? []).map((e) => num(e, ['cash_in', 'cash_out'])) }
}

export async function fetchStaffOptions(branch: string): Promise<StaffOption[]> {
  const rows = await call<StaffOption[]>('cash_book_list_staff', { p_branch: branch })
  return (rows ?? []).map((r) => num(r, ['outstanding']))
}

export async function fetchStaffContext(branch: string, employeeCode: string, salaryMonth: string | null): Promise<StaffContext> {
  const r = await call<StaffContext>('cash_book_staff_context', {
    p_branch: branch, p_employee_code: employeeCode, p_salary_month: salaryMonth,
  })
  return {
    ...num(r, ['outstanding', 'scheduled_this_month', 'salary_cash_paid_this_month', 'recovered_this_month']),
    advances: (r.advances ?? []).map((a) => num(a, ['original_amount', 'recovered_amount', 'outstanding'])),
    payroll_entry: r.payroll_entry ? num(r.payroll_entry, ['net_payable', 'advance_deduction', 'gross_payout']) : null,
  }
}

export async function fetchStaffAdvances(branch: string, from: string | null, to: string | null): Promise<StaffAdvanceRow[]> {
  const rows = await call<StaffAdvanceRow[]>('cash_book_staff_advances', { p_branch: branch, p_from: from, p_to: to })
  return (rows ?? []).map((r) =>
    num(r, ['advance_given', 'recovered_from_salary', 'returned_in_cash', 'outstanding', 'salary_paid_cash', 'allowance_paid', 'cash_book_advances']))
}

export async function fetchStaffDetail(branch: string, employeeCode: string): Promise<StaffDetail> {
  const r = await call<StaffDetail>('cash_book_staff_detail', { p_branch: branch, p_employee_code: employeeCode })
  return {
    ...r,
    outstanding: Number(r.outstanding ?? 0),
    advances: (r.advances ?? []).map((a) => ({
      ...num(a, ['original_amount', 'recovered_amount', 'cash_returns']),
      schedules: (a.schedules ?? []).map((s) => num(s, ['scheduled_amount', 'applied_amount'])),
    })),
    entries: (r.entries ?? []).map(entry),
  }
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export async function postCashReceipt(input: {
  branch: string
  sourceId: number
  receivedFrom: string
  mobile: string
  purpose: string
  amount: number
  entryDate: string
  vehicleReg?: string | null
  employeeCode?: string | null
  reference?: string | null
}): Promise<CashBookEntry> {
  return entry(await call<CashBookEntry>('cash_book_post_receipt', {
    p_branch: input.branch,
    p_source_id: input.sourceId,
    p_received_from: input.receivedFrom,
    p_mobile: input.mobile,
    p_purpose: input.purpose,
    p_amount: input.amount,
    p_entry_date: input.entryDate,
    p_vehicle_reg: input.vehicleReg || null,
    p_employee_code: input.employeeCode || null,
    p_reference: input.reference || null,
  }))
}

export async function postCashPayment(input: {
  branch: string
  headId: number
  paidTo: string
  narration: string
  amount: number
  forVehicle: boolean
  vehicleReg?: string | null
  reference?: string | null
}): Promise<CashBookEntry> {
  return entry(await call<CashBookEntry>('cash_book_post_payment', {
    p_branch: input.branch,
    p_head_id: input.headId,
    p_paid_to: input.paidTo,
    p_narration: input.narration,
    p_amount: input.amount,
    p_for_vehicle: input.forVehicle,
    p_vehicle_reg: input.vehicleReg || null,
    p_reference: input.reference || null,
  }))
}

export async function postStaffPayment(input: {
  branch: string
  employeeCode: string
  type: 'advance' | 'salary' | 'allowance'
  amount: number
  narration?: string | null
  salaryMonth?: string | null
  recoverAmount?: number
  schedule?: RecoveryInstalment[] | null
}): Promise<CashBookEntry & { advance_outstanding?: number }> {
  const r = await call<CashBookEntry & { advance_outstanding?: number }>('cash_book_post_staff_payment', {
    p_branch: input.branch,
    p_employee_code: input.employeeCode,
    p_payment_type: input.type,
    p_amount: input.amount,
    p_narration: input.narration || null,
    p_salary_month: input.salaryMonth || null,
    p_recover_amount: input.recoverAmount ?? 0,
    p_schedule: input.schedule && input.schedule.length > 0 ? input.schedule : null,
  })
  return { ...entry(r), advance_outstanding: r.advance_outstanding != null ? Number(r.advance_outstanding) : undefined }
}

export async function postHeadOfficeTransfer(input: {
  branch: string
  amount: number
  handedTo: string
  reference?: string | null
  note?: string | null
}): Promise<CashBookEntry> {
  const note = input.note?.trim()
  return postBankDeposit({
    branch: input.branch,
    amount: input.amount,
    bankAccount: HEAD_OFFICE_ACCOUNT,
    reference: input.reference,
    narration: `Cash transferred to head office · handed to ${input.handedTo.trim()}${note ? ` · ${note}` : ''}`,
  })
}

export async function postBankDeposit(input: {
  branch: string
  amount: number
  bankAccount?: string | null
  reference?: string | null
  narration?: string | null
}): Promise<CashBookEntry> {
  return entry(await call<CashBookEntry>('cash_book_post_deposit', {
    p_branch: input.branch,
    p_amount: input.amount,
    p_bank_account: input.bankAccount || null,
    p_reference: input.reference || null,
    p_narration: input.narration || null,
  }))
}

export async function reverseCashBookEntry(entryId: number, reason: string): Promise<CashBookEntry> {
  return entry(await call<CashBookEntry>('cash_book_reverse_entry', { p_entry_id: entryId, p_reason: reason }))
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export async function saveCashBookHead(h: { id: number | null; name: string; kind: string; isVehicleRelated: boolean; isActive: boolean; sortOrder?: number | null }): Promise<CashBookHead> {
  return call<CashBookHead>('cash_book_save_head', {
    p_id: h.id, p_name: h.name, p_kind: h.kind, p_is_vehicle_related: h.isVehicleRelated,
    p_is_active: h.isActive, p_sort_order: h.sortOrder ?? null,
  })
}

export async function saveReceiptSource(s: { id: number | null; name: string; needsVehicle: boolean; needsStaff: boolean; isActive: boolean; sortOrder?: number | null }): Promise<CashReceiptSource> {
  return call<CashReceiptSource>('cash_book_save_source', {
    p_id: s.id, p_name: s.name, p_needs_vehicle: s.needsVehicle, p_needs_staff: s.needsStaff,
    p_is_active: s.isActive, p_sort_order: s.sortOrder ?? null,
  })
}

export async function saveCashBookBranch(b: {
  branch: string
  openingBalance: number
  openingDate: string
  autoPostFrom: string
  holdingLimit: number
  defaultBankAccount: string
  isActive: boolean
}): Promise<void> {
  await call('cash_book_save_branch', {
    p_branch: b.branch,
    p_opening_balance: b.openingBalance,
    p_opening_date: b.openingDate,
    p_auto_post_from: b.autoPostFrom,
    p_holding_limit: b.holdingLimit,
    p_default_bank_account: b.defaultBankAccount,
    p_is_active: b.isActive,
  })
}

export interface NewVoucherSeries {
  voucher_type: VoucherType
  prefix: string
  next_no: number
  pad_width: number
}

/** Admin: add a branch together with its RCPT / PYMT / CNTR series, in one transaction (DBL-0200). */
export async function createCashBookBranch(b: {
  branch: string
  openingBalance: number
  openingDate: string
  autoPostFrom: string
  holdingLimit: number
  defaultBankAccount: string
  series: NewVoucherSeries[]
}): Promise<void> {
  await call('cash_book_create_branch', {
    p_branch: b.branch,
    p_opening_balance: b.openingBalance,
    p_opening_date: b.openingDate,
    p_auto_post_from: b.autoPostFrom,
    p_holding_limit: b.holdingLimit,
    p_default_bank_account: b.defaultBankAccount,
    p_series: b.series,
  })
}

/** Admin: delete a branch that has no entries yet. A branch with history is deactivated instead (DBL-0200). */
export async function deleteCashBookBranch(branch: string, reason: string): Promise<void> {
  await call('cash_book_delete_branch', { p_branch: branch, p_reason: reason })
}

export async function saveVoucherSeries(s: { branch: string; voucherType: VoucherType; prefix: string; nextNo: number; padWidth: number }): Promise<CashBookVoucherSeries> {
  return call<CashBookVoucherSeries>('cash_book_save_voucher_series', {
    p_branch: s.branch, p_voucher_type: s.voucherType, p_prefix: s.prefix, p_next_no: s.nextNo, p_pad_width: s.padWidth,
  })
}

export async function runAutoReceiptBackfill(branch: string, from: string | null, dryRun: boolean): Promise<BackfillResult> {
  const r = await call<BackfillResult>('cash_book_backfill_auto_receipts', { p_branch: branch, p_from: from, p_dry_run: dryRun })
  return num(r, ['mechanical_amount', 'bodyshop_amount', 'total_amount', 'to_post_amount'])
}

export async function importTallyLedger(input: {
  branch: string
  fileName: string
  rows: TallyImportRow[]
  expectedClosing: number | null
  dryRun: boolean
}): Promise<TallyImportSummary> {
  const rows = input.rows.map((r) => ({
    date: r.date, type: r.type, voucher_no: r.voucher_no, account: r.account,
    debit: r.debit, credit: r.credit, narration: r.narration,
  }))
  const s = await call<TallyImportSummary>('cash_book_import_tally', {
    p_branch: input.branch,
    p_file_name: input.fileName,
    p_rows: rows,
    p_expected_closing: input.expectedClosing,
    p_dry_run: input.dryRun,
  })
  return num(s, ['receipts', 'payments', 'deposits', 'opening_before', 'closing_after', 'expected_closing'])
}

export const VOUCHER_TYPE_LABEL: Record<VoucherType, string> = {
  RCPT: 'Receipt',
  PYMT: 'Payment',
  CNTR: 'Bank / head office',
}

/** Contra account used when cash is handed to head office (e.g. when the bank is closed). */
export const HEAD_OFFICE_ACCOUNT = 'HEAD OFFICE'

/** Row label: tells bank deposits and head-office transfers apart (both are CNTR vouchers). */
export function entryTypeLabel(e: Pick<CashBookEntry, 'voucher_type' | 'bank_account'>): string {
  if (e.voucher_type !== 'CNTR') return VOUCHER_TYPE_LABEL[e.voucher_type]
  return (e.bank_account ?? '').trim().toUpperCase() === HEAD_OFFICE_ACCOUNT ? 'To head office' : 'Bank deposit'
}
