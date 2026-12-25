/**
 * Accounts desk v2 — the payment / credit / gatepass process.
 * Every write goes through a SECURITY DEFINER RPC that checks permissions on the server.
 * The UI only uses the flags the server returns (can_capture, can_gatepass, …) to show buttons.
 */
import { supabase } from '../supabase'
import { escapeHtml, gatepassMoney, openHtmlGatepass } from './accounts'

// ── Types ───────────────────────────────────────────────────────────────────

export type DeskStatus =
  | 'awaiting_payment'
  | 'part_paid'
  | 'settled'
  | 'settled_round_off'
  | 'no_charge'
  | 'credit_requested'
  | 'on_credit'
  | 'credit_rejected'

export type PaymentMode = 'cash' | 'upi' | 'card' | 'neft' | 'cheque'
export type NoChargeReason = 'free_service' | 'warranty' | 'goodwill' | 'internal'
export type CreditReason = 'corporate_billing_cycle' | 'customer_pays_later' | 'insurance_claim' | 'other'
export type CreditStatus = 'requested' | 'approved' | 'rejected' | 'closed' | 'revoked'
export type CustomerType = 'individual' | 'corporate' | 'insurance'
export type AgeingBucket = '0_7' | '8_30' | '30_plus' | 'past_expected'

/** accounts_row_status(): status and button flags for one job card. */
export interface RowStatus {
  reception_entry_id: number
  status: DeskStatus
  billed: number | null
  received: number
  round_off: number
  customer_discount: number
  gap: number | null
  owed?: number | null
  round_off_limit: number | null
  invoice_number: string | null
  no_charge_reason: NoChargeReason | null
  gatepass_id: number | null
  gp_number: string | null
  credit_request_id: number | null
  credit_status: CreditStatus | null
  credit_amount: number | null
  credit_expected_date: string | null
  credit_needs_senior: boolean | null
  can_capture: boolean
  can_receipt: boolean
  can_gatepass: boolean
  can_reprint: boolean
  can_request_credit: boolean
}

export interface AccountsSettings {
  round_off_pct: number
  round_off_cap: number
  followup_every_days: number
  escalate_after_days: number
  updated_at: string | null
  updated_by: string | null
}

export interface AccountsPermissions {
  view: boolean
  modify: boolean
  admin: boolean
  override: boolean
  credit_approve: boolean
  credit_senior: boolean
  no_charge: boolean
  settings: AccountsSettings
}

export interface PaymentLine {
  id: number
  reception_entry_id: number
  amount: number
  payment_mode: string
  reference: string | null
  remark: string | null
  payment_received_date: string | null
  voucher_no: string | null
  posted_by: string | null
  posted_at: string
  override_reason: string | null
  legacy_mode: string | null
  voided_at: string | null
  voided_by_name: string | null
  void_reason: string | null
}

export interface CaptureLineInput {
  mode: PaymentMode
  amount: number
  reference: string | null
  received_date?: string | null
  remark?: string | null
}

export interface CreditCheck {
  customer_id: number | null
  customer_name: string | null
  customer_phone: string | null
  customer_type: CustomerType
  limit_amount: number | null
  max_days: number | null
  already_on_credit: number
  this_request: number
  after_request: number
  days_to_expected: number | null
  within_limit: boolean
  needs_senior: boolean
  senior_reasons: string[]
}

export interface CreditRequestRow {
  id: number
  reception_entry_id: number
  jc_number: string
  reg_number: string | null
  owner_name: string | null
  owner_phone: string | null
  sa_name: string | null
  invoice_number: string | null
  billed_amount: number | null
  received_amount: number | null
  gap: number | null
  amount: number
  reason_code: CreditReason
  note: string
  expected_date: string
  status: CreditStatus
  needs_senior: boolean
  customer_type: CustomerType | null
  is_legacy: boolean
  requested_at: string
  requested_by_name: string | null
  decided_at: string | null
  decided_by_name: string | null
  decision_note: string | null
  revoked_at: string | null
  revoked_by_name: string | null
  revoke_reason: string | null
  closed_at: string | null
  closed_reason: string | null
  limit_check_now: CreditCheck | null
  can_decide: boolean
  cannot_decide_reason: string | null
}

export interface CreditRequestList {
  rows: CreditRequestRow[]
  total: number
  counts: Record<CreditStatus, number>
  can_approve: boolean
  can_senior: boolean
}

export interface AgeingRow {
  id: number
  reception_entry_id: number
  jc_number: string
  reg_number: string | null
  owner_name: string | null
  owner_phone: string | null
  sa_name: string | null
  invoice_number: string | null
  billed_amount: number | null
  amount: number
  outstanding: number
  reason_code: CreditReason
  note: string
  customer_type: CustomerType | null
  expected_date: string
  past_expected: boolean
  approved_at: string | null
  approved_by: string | null
  gatepass_id: number | null
  gp_number: string | null
  gatepass_at: string | null
  age_days: number
  bucket: Exclude<AgeingBucket, 'past_expected'>
  is_legacy: boolean
  last_followup_at: string | null
  last_followup_by: string | null
  last_followup_note: string | null
  next_followup_date: string | null
  followup_due: boolean
}

export type BucketTotals = Record<'all' | AgeingBucket, { count: number; amount: number }>

export interface AgeingList {
  rows: AgeingRow[]
  total: number
  buckets: BucketTotals
  followup_every_days: number
  escalate_after_days: number
}

export interface AuditRow {
  id: number
  at: string
  actor: string | null
  actor_name: string | null
  entity: string
  entity_id: string | null
  action: string
  reception_entry_id: number | null
  jc_number: string | null
  reg_number: string | null
  old_value: Record<string, unknown> | null
  new_value: Record<string, unknown> | null
}

export interface GatepassPrint {
  gatepass_id: number
  gp_number: string
  reception_entry_id: number
  issued_reason: 'settled' | 'round_off' | 'no_charge' | 'on_credit'
  is_legacy: boolean
  jc_number: string
  reg_number: string | null
  model: string | null
  customer_name: string | null
  customer_phone: string | null
  branch: string | null
  sa_name: string | null
  invoice_number: string | null
  invoice_date: string | null
  billed_amount: number | null
  received_amount: number | null
  round_off_amount: number | null
  no_charge_reason: NoChargeReason | null
  credit_expected_date: string | null
  credit_approved_by: string | null
  issued_by: string | null
  issued_at: string
  print_count: number
  copy_no: number
  is_duplicate: boolean
  printed_by: string | null
  printed_at: string
}

export interface CreditLimit {
  customer_type: CustomerType
  limit_amount: number | null
  max_days: number | null
  updated_at: string | null
}

// ── Labels ──────────────────────────────────────────────────────────────────

export const DESK_STATUS_LABEL: Record<DeskStatus, string> = {
  awaiting_payment: 'Awaiting payment',
  part_paid: 'Part paid',
  settled: 'Settled',
  settled_round_off: 'Settled',
  no_charge: 'No charge',
  credit_requested: 'Credit requested',
  on_credit: 'On credit',
  credit_rejected: 'Credit rejected',
}

export const PAYMENT_MODE_OPTIONS: { value: PaymentMode; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
  { value: 'neft', label: 'NEFT / bank' },
  { value: 'cheque', label: 'Cheque' },
]

export const PAYMENT_MODE_LABEL: Record<string, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  neft: 'NEFT / bank',
  cheque: 'Cheque',
  round_off: 'Round-off',
  legacy: 'Legacy',
}

/** What the reference field means for each mode (cash has none). */
export const REFERENCE_HINT: Record<PaymentMode, string> = {
  cash: '',
  upi: 'UPI transaction ID',
  card: 'Card approval code',
  neft: 'UTR number',
  cheque: 'Cheque number',
}

export const NO_CHARGE_REASON_OPTIONS: { value: NoChargeReason; label: string }[] = [
  { value: 'free_service', label: 'Free service' },
  { value: 'warranty', label: 'Warranty' },
  { value: 'goodwill', label: 'Goodwill' },
  { value: 'internal', label: 'Internal vehicle' },
]

export const CREDIT_REASON_OPTIONS: { value: CreditReason; label: string }[] = [
  { value: 'corporate_billing_cycle', label: 'Corporate billing cycle' },
  { value: 'customer_pays_later', label: 'Customer will pay later' },
  { value: 'insurance_claim', label: 'Insurance claim pending' },
  { value: 'other', label: 'Other' },
]

export const CUSTOMER_TYPE_LABEL: Record<CustomerType, string> = {
  individual: 'Individual',
  corporate: 'Corporate',
  insurance: 'Insurance',
}

export const SENIOR_REASON_LABEL: Record<string, string> = {
  no_customer_phone: 'no customer phone on the job card',
  no_limit_set: 'no credit limit set for this customer type',
  over_limit: 'over the customer’s credit limit',
  beyond_max_days: 'expected date is beyond the allowed days',
}

/** Keyed by action, or by entity:action where the same action name is shared. */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  capture: 'Payment captured',
  capture_override: 'Payment captured (over bill, override)',
  auto_round_off: 'Round-off booked',
  void: 'Payment voided',
  void_round_off: 'Round-off voided',
  set_no_charge: 'No-charge reason set',
  clear_no_charge: 'No-charge reason cleared',
  request: 'Credit requested',
  approve: 'Credit approved',
  reject: 'Credit rejected',
  revoke: 'Credit revoked',
  auto_close: 'Credit closed (fully paid)',
  followup: 'Follow-up logged',
  issue: 'Gatepass issued',
  print: 'Gatepass printed',
  reprint: 'Gatepass reprinted (duplicate)',
  cancel: 'Gatepass cancelled',
  'credit_limit:update': 'Credit limit changed',
  'customer:create': 'Customer added',
  'customer:update': 'Customer updated',
  'settings:update': 'Settings changed',
  backfill_mode: 'Migrated: payment mode',
  backfill_keep_on_credit: 'Migrated: Keep on Credit',
  backfill_gatepass: 'Migrated: gatepass',
}

export function auditActionLabel(entity: string, action: string): string {
  return AUDIT_ACTION_LABEL[`${entity}:${action}`] ?? AUDIT_ACTION_LABEL[action] ?? action.replace(/_/g, ' ')
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function rpcError(error: { message?: string; code?: string } | null, fallback: string): Error {
  const err = new Error(error?.message || fallback) as Error & { code?: string }
  err.code = error?.code
  return err
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
}

function num(v: unknown): number {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

async function call<T>(fn: string, args: Record<string, unknown>, fallback: string): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw rpcError(error, fallback)
  return data as T
}

/** Today in Asia/Kolkata as YYYY-MM-DD (the server uses the same day for date checks). */
export function istToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

export function istAddDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00+05:30`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** What is still owed after receipts, round-off and customer discount (never below 0; null when not billed). */
export function owedAfterRoundOff(
  s: Pick<RowStatus, 'billed' | 'gap' | 'round_off' | 'customer_discount' | 'owed'> | null | undefined,
): number | null {
  if (!s || s.billed == null) return null
  if (s.owed != null && Number.isFinite(Number(s.owed))) return Math.max(Number(s.owed), 0)
  return Math.max(
    Math.round((Number(s.gap ?? 0) - Number(s.round_off ?? 0) - Number(s.customer_discount ?? 0)) * 100) / 100,
    0,
  )
}

/** Same as owedAfterRoundOff but keeps the sign: negative when more was received than billed. */
export function remainingAfterRoundOff(
  s: Pick<RowStatus, 'billed' | 'gap' | 'round_off' | 'customer_discount' | 'owed'> | null | undefined,
): number | null {
  if (!s || s.billed == null) return null
  if (s.owed != null && Number.isFinite(Number(s.owed))) {
    const gap = Number(s.gap ?? 0)
    const v = gap <= 0 ? gap : Number(s.owed)
    return Object.is(v, -0) ? 0 : v
  }
  const v = Math.round((Number(s.gap ?? 0) - Number(s.round_off ?? 0) - Number(s.customer_discount ?? 0)) * 100) / 100
  return Object.is(v, -0) ? 0 : v
}

/** Round-off limit for a bill, using the server's settings (for live totals in the capture form). */
export function roundOffLimit(billed: number | null | undefined, s: Pick<AccountsSettings, 'round_off_pct' | 'round_off_cap'>): number {
  if (billed == null || !(billed > 0)) return 0
  return Math.round(Math.min((billed * Number(s.round_off_pct)) / 100, Number(s.round_off_cap)) * 100) / 100
}

// ── Reads ───────────────────────────────────────────────────────────────────

export async function getMyAccountsPermissions(): Promise<AccountsPermissions> {
  const d = await call<AccountsPermissions>('accounts_my_permissions', {}, 'Failed to load permissions')
  return {
    ...d,
    settings: {
      ...d.settings,
      round_off_pct: num(d.settings?.round_off_pct),
      round_off_cap: num(d.settings?.round_off_cap),
      followup_every_days: num(d.settings?.followup_every_days) || 3,
      escalate_after_days: num(d.settings?.escalate_after_days) || 30,
    },
  }
}

export async function getRowStatus(receptionEntryId: number): Promise<RowStatus> {
  return call<RowStatus>('accounts_row_status', { p_reception_entry_id: receptionEntryId }, 'Failed to load status')
}

export async function listPaymentLines(receptionEntryId: number): Promise<PaymentLine[]> {
  const d = await call<unknown>('list_accounts_payment_lines', { p_reception_entry_id: receptionEntryId }, 'Failed to load payments')
  return arr<PaymentLine>(d)
}

export async function checkCredit(receptionEntryId: number, amount: number, expectedDate: string): Promise<CreditCheck> {
  return call<CreditCheck>(
    'accounts_credit_check',
    { p_reception_entry_id: receptionEntryId, p_amount: amount, p_expected_date: expectedDate },
    'Failed to check the credit limit',
  )
}

export async function listCreditRequests(status: CreditStatus | 'all', page = 0, pageSize = 50): Promise<CreditRequestList> {
  const d = await call<Record<string, unknown>>(
    'list_accounts_credit_requests',
    { p_status: status === 'all' ? null : status, p_limit: pageSize, p_offset: page * pageSize },
    'Failed to load credit requests',
  )
  const c = (d.counts ?? {}) as Record<string, unknown>
  return {
    rows: arr<CreditRequestRow>(d.rows),
    total: num(d.total),
    counts: {
      requested: num(c.requested),
      approved: num(c.approved),
      rejected: num(c.rejected),
      closed: num(c.closed),
      revoked: num(c.revoked),
    },
    can_approve: Boolean(d.can_approve),
    can_senior: Boolean(d.can_senior),
  }
}

export async function listCreditAgeing(
  bucket: AgeingBucket | null,
  overdueOnly: boolean,
  page = 0,
  pageSize = 50,
): Promise<AgeingList> {
  const d = await call<Record<string, unknown>>(
    'list_accounts_credit_ageing',
    { p_bucket: bucket, p_overdue_only: overdueOnly, p_limit: pageSize, p_offset: page * pageSize },
    'Failed to load credit ageing',
  )
  const b = (d.buckets ?? {}) as Record<string, { count?: unknown; amount?: unknown }>
  const one = (k: string) => ({ count: num(b[k]?.count), amount: num(b[k]?.amount) })
  return {
    rows: arr<AgeingRow>(d.rows),
    total: num(d.total),
    buckets: { all: one('all'), '0_7': one('0_7'), '8_30': one('8_30'), '30_plus': one('30_plus'), past_expected: one('past_expected') },
    followup_every_days: num(d.followup_every_days) || 3,
    escalate_after_days: num(d.escalate_after_days) || 30,
  }
}

export type AuditFilter = {
  receptionEntryId?: number | null
  entity?: string | null
  action?: string | null
  actor?: string | null
  from?: string | null
  to?: string | null
}

export async function listAuditLog(f: AuditFilter, page = 0, pageSize = 50): Promise<{ rows: AuditRow[]; total: number }> {
  const d = await call<Record<string, unknown>>(
    'list_accounts_audit_log',
    {
      p_reception_entry_id: f.receptionEntryId ?? null,
      p_entity: f.entity || null,
      p_action: f.action || null,
      p_actor: f.actor?.trim() || null,
      p_from: f.from || null,
      p_to: f.to || null,
      p_limit: pageSize,
      p_offset: page * pageSize,
    },
    'Failed to load the audit log',
  )
  return { rows: arr<AuditRow>(d.rows), total: num(d.total) }
}

/** Column order of accounts_cleanup_report() (Phase 4 clean-up CSV). */
export const CLEANUP_REPORT_COLUMNS = [
  'category', 'category_label', 'suggested_action', 'reception_entry_id', 'jc_number', 'reg_number', 'sa_name',
  'mark_done_on', 'invoice_number', 'invoice_date', 'billed', 'received', 'round_off', 'gap', 'round_off_limit',
  'desk_status', 'gp_number', 'gatepass_issued_on', 'line_id', 'line_date', 'line_mode', 'line_original_mode',
  'line_amount', 'line_reference', 'line_posted_by', 'detail',
] as const

/** Every row of the clean-up report (read in pages: PostgREST caps one response at 1000 rows). */
export async function fetchCleanupReport(): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = []
  const size = 1000
  for (let from = 0; ; from += size) {
    const { data, error } = await supabase.rpc('accounts_cleanup_report').range(from, from + size - 1)
    if (error) throw rpcError(error, 'Failed to build the clean-up report')
    const rows = (data ?? []) as Array<Record<string, unknown>>
    out.push(...rows)
    if (rows.length < size) return out
  }
}

export async function listCreditLimits(): Promise<CreditLimit[]> {
  const { data, error } = await supabase
    .from('accounts_credit_limits')
    .select('customer_type, limit_amount, max_days, updated_at')
    .order('customer_type')
  if (error) throw rpcError(error, 'Failed to load credit limits')
  return (data ?? []) as CreditLimit[]
}

// ── Writes ──────────────────────────────────────────────────────────────────

export async function capturePayment(
  receptionEntryId: number,
  lines: CaptureLineInput[],
  overrideReason?: string | null,
): Promise<{ line_ids: number[]; status: RowStatus }> {
  return call(
    'accounts_capture_payment',
    {
      p_reception_entry_id: receptionEntryId,
      p_lines: lines.map((l) => ({
        mode: l.mode,
        amount: l.amount,
        reference: l.mode === 'cash' ? null : (l.reference ?? '').trim() || null,
        payment_received_date: l.received_date || null,
        remark: l.remark?.trim() || null,
      })),
      p_override_reason: overrideReason?.trim() || null,
    },
    'Failed to save the payment',
  )
}

export async function voidPaymentLine(lineId: number, reason: string): Promise<RowStatus> {
  const d = await call<{ status: RowStatus }>('accounts_void_payment_line', { p_line_id: lineId, p_reason: reason }, 'Failed to void')
  return d.status
}

export async function setNoChargeReason(receptionEntryId: number, reason: NoChargeReason | null): Promise<RowStatus> {
  const d = await call<{ status: RowStatus }>(
    'accounts_set_no_charge',
    { p_reception_entry_id: receptionEntryId, p_reason: reason },
    'Failed to save the no-charge reason',
  )
  return d.status
}

export async function requestCredit(input: {
  receptionEntryId: number
  amount: number
  reason: CreditReason
  note: string
  expectedDate: string
}): Promise<{ request: { id: number; needs_senior: boolean; status: CreditStatus }; status: RowStatus }> {
  return call(
    'accounts_request_credit',
    {
      p_reception_entry_id: input.receptionEntryId,
      p_amount: input.amount,
      p_reason_code: input.reason,
      p_note: input.note,
      p_expected_date: input.expectedDate,
    },
    'Failed to request credit',
  )
}

export async function decideCredit(requestId: number, approve: boolean, note: string | null): Promise<void> {
  await call('accounts_decide_credit', { p_request_id: requestId, p_approve: approve, p_note: note }, 'Failed to save the decision')
}

export async function revokeCredit(requestId: number, reason: string): Promise<void> {
  await call('accounts_revoke_credit', { p_request_id: requestId, p_reason: reason }, 'Failed to revoke credit')
}

export async function logFollowup(requestId: number, note: string, nextDate: string | null): Promise<void> {
  await call(
    'accounts_log_followup',
    { p_credit_request_id: requestId, p_note: note, p_next_date: nextDate || null },
    'Failed to log the follow-up',
  )
}

export async function issueGatepass(receptionEntryId: number): Promise<{ gatepass_id: number; gp_number: string }> {
  return call('accounts_issue_gatepass', { p_reception_entry_id: receptionEntryId }, 'Failed to issue the gatepass')
}

export async function printGatepass(gatepassId: number): Promise<GatepassPrint> {
  return call('accounts_print_gatepass', { p_gatepass_id: gatepassId }, 'Failed to print the gatepass')
}

export async function cancelGatepass(gatepassId: number, reason: string): Promise<void> {
  await call('accounts_cancel_gatepass', { p_gatepass_id: gatepassId, p_reason: reason }, 'Failed to cancel the gatepass')
}

export async function setCreditLimit(type: CustomerType, limitAmount: number | null, maxDays: number | null): Promise<void> {
  await call(
    'accounts_set_credit_limit',
    { p_customer_type: type, p_limit_amount: limitAmount, p_max_days: maxDays },
    'Failed to save the credit limit',
  )
}

// ── Gatepass print page ─────────────────────────────────────────────────────

const ISSUED_REASON_LABEL: Record<GatepassPrint['issued_reason'], string> = {
  settled: 'Fully paid',
  round_off: 'Paid (small difference written off as round-off)',
  no_charge: 'No charge',
  on_credit: 'On approved credit',
}

function istDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
}

/** Copy 1 is the original; every later copy carries a diagonal DUPLICATE stamp. */
export function gatepassPrintHtml(gp: GatepassPrint): string {
  const noCharge = NO_CHARGE_REASON_OPTIONS.find((o) => o.value === gp.no_charge_reason)?.label
  const creditRows = gp.issued_reason === 'on_credit'
    ? `<tr><th>Credit approved by</th><td>${escapeHtml(gp.credit_approved_by)}</td></tr>
    <tr><th>Payment expected by</th><td>${escapeHtml(gp.credit_expected_date)}</td></tr>`
    : ''
  const copyLabel = gp.is_duplicate ? `DUPLICATE · copy ${gp.copy_no}` : 'ORIGINAL'
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Gatepass ${escapeHtml(gp.gp_number)}${gp.is_duplicate ? ' (duplicate)' : ''}</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, sans-serif; color: #111; margin: 24px; position: relative; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
    h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: 0.04em; }
    .gp { font-size: 18px; font-weight: 700; font-family: ui-monospace, monospace; }
    .copy { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-align: right; color: ${gp.is_duplicate ? '#b91c1c' : '#15803d'}; }
    .sub { color: #555; margin: 0 0 16px; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; position: relative; z-index: 1; }
    th, td { text-align: left; padding: 8px 10px; border: 1px solid #ccc; font-size: 13px; vertical-align: top; }
    th { width: 34%; background: #f4f4f5; }
    .signs { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 24px; margin-top: 48px; }
    .signs div { border-top: 1px solid #111; padding-top: 8px; font-size: 12px; }
    .actions { display: flex; gap: 8px; margin-bottom: 16px; }
    .stamp { position: fixed; top: 42%; left: 50%; transform: translate(-50%, -50%) rotate(-30deg);
      font-size: 96px; font-weight: 800; letter-spacing: 0.12em; color: rgba(185, 28, 28, 0.18);
      border: 8px solid rgba(185, 28, 28, 0.18); padding: 8px 32px; pointer-events: none; z-index: 0; white-space: nowrap; }
    .foot { margin-top: 20px; font-size: 11px; color: #666; }
    @media print { .actions { display: none; } body { margin: 12mm; } }
  </style>
</head>
<body>
  ${gp.is_duplicate ? '<div class="stamp">DUPLICATE</div>' : ''}
  <div class="actions">
    <button onclick="window.print()">Print gatepass</button>
    <button onclick="try { parent.document.getElementById('accounts-gatepass-frame')?.remove() } catch (e) {} window.close()">Close</button>
  </div>
  <div class="head">
    <div>
      <h1>VEHICLE GATEPASS</h1>
      <p class="sub">Techwheels Service · Mechanical</p>
    </div>
    <div>
      <div class="gp">${escapeHtml(gp.gp_number)}</div>
      <div class="copy">${escapeHtml(copyLabel)}</div>
    </div>
  </div>
  <table>
    <tr><th>Job card</th><td>${escapeHtml(gp.jc_number)}</td></tr>
    <tr><th>Registration</th><td>${escapeHtml(gp.reg_number)} · ${escapeHtml(gp.model)}</td></tr>
    <tr><th>Customer</th><td>${escapeHtml(gp.customer_name)}</td></tr>
    <tr><th>Branch / SA</th><td>${escapeHtml(gp.branch)} · ${escapeHtml(gp.sa_name)}</td></tr>
    <tr><th>Invoice</th><td>${escapeHtml(gp.invoice_number || '—')} · ${escapeHtml(gp.invoice_date || '')}</td></tr>
    <tr><th>Billed</th><td>${escapeHtml(gatepassMoney(gp.billed_amount))}</td></tr>
    <tr><th>Received</th><td>${escapeHtml(gatepassMoney(gp.received_amount))}</td></tr>
    ${Number(gp.round_off_amount) > 0 ? `<tr><th>Round-off</th><td>${escapeHtml(gatepassMoney(gp.round_off_amount))}</td></tr>` : ''}
    <tr><th>Released because</th><td>${escapeHtml(ISSUED_REASON_LABEL[gp.issued_reason] ?? gp.issued_reason)}${noCharge ? ` · ${escapeHtml(noCharge)}` : ''}</td></tr>
    ${creditRows}
    <tr><th>Issued</th><td>${escapeHtml(istDateTime(gp.issued_at))} by ${escapeHtml(gp.issued_by)}</td></tr>
  </table>
  <div class="signs">
    <div>Accounts</div>
    <div>Security / Gate</div>
    <div>Customer</div>
  </div>
  <p class="foot">Printed ${escapeHtml(istDateTime(gp.printed_at))} by ${escapeHtml(gp.printed_by)} · copy ${gp.copy_no}</p>
</body>
</html>`
}

/** Records a print (the server numbers the copy) and opens the page. */
export async function printAndOpenGatepass(gatepassId: number): Promise<GatepassPrint> {
  const gp = await printGatepass(gatepassId)
  openHtmlGatepass(gatepassPrintHtml(gp))
  return gp
}

export async function updateAccountsSettings(p: Partial<Pick<AccountsSettings, 'round_off_pct' | 'round_off_cap' | 'followup_every_days' | 'escalate_after_days'>>): Promise<void> {
  await call(
    'accounts_update_settings',
    {
      p_round_off_pct: p.round_off_pct ?? null,
      p_round_off_cap: p.round_off_cap ?? null,
      p_followup_every_days: p.followup_every_days ?? null,
      p_escalate_after_days: p.escalate_after_days ?? null,
    },
    'Failed to save settings',
  )
}

/** SA screen: billed amount and No-charge reason for the given job cards (only those with an Accounts invoice row). */
export async function listNoChargeReasons(
  receptionEntryIds: number[],
): Promise<Map<number, { billed: number | null; reason: NoChargeReason | null }>> {
  const out = new Map<number, { billed: number | null; reason: NoChargeReason | null }>()
  if (receptionEntryIds.length === 0) return out
  const { data, error } = await supabase.rpc('service_advisor_no_charge_reasons', { p_reception_entry_ids: receptionEntryIds.slice(0, 500) })
  if (error) throw rpcError(error, 'Failed to load No-charge reasons')
  for (const r of (data ?? []) as { reception_entry_id: number; billed_amount: number | null; no_charge_reason: NoChargeReason | null }[]) {
    out.set(Number(r.reception_entry_id), { billed: r.billed_amount == null ? null : Number(r.billed_amount), reason: r.no_charge_reason })
  }
  return out
}

// ── Excess refunds: received (DO + customer) above the invoice amount ─────────

export type ExcessRefundSource = 'mechanical' | 'bodyshop'
export type ExcessRefundStatus = 'pending' | 'approved' | 'denied'

export interface ExcessRefundRow {
  source: ExcessRefundSource
  /** mechanical: reception entry id; bodyshop: repair card id */
  source_id: number
  jc_number: string | null
  invoice_number: string | null
  invoice_date: string | null
  customer_name: string | null
  customer_phone: string | null
  reg_number: string | null
  sa_name: string | null
  insurance_company: string | null
  invoice_amount: number | null
  /** null on a decided row whose excess has since gone away */
  do_received: number | null
  customer_received: number | null
  cash_received: number | null
  total_received: number | null
  /** today's excess (0 when it has gone away) */
  excess_now: number
  decision_id: number | null
  decision_status: Exclude<ExcessRefundStatus, 'pending'> | null
  /** excess at the time of the decision */
  decided_excess: number | null
  note: string | null
  decided_by_name: string | null
  decided_at: string | null
}

export interface ExcessRefundList {
  rows: ExcessRefundRow[]
  total: number
  counts: Record<ExcessRefundStatus | 'all', number>
  pending_amount: number
  approved_amount: number
  can_decide: boolean
}

const EXCESS_NUMERIC_FIELDS = [
  'invoice_amount',
  'do_received',
  'customer_received',
  'cash_received',
  'total_received',
  'decided_excess',
] as const

export async function listExcessRefunds(
  status: ExcessRefundStatus | 'all',
  source: ExcessRefundSource | null,
  search: string,
  page: number,
  pageSize: number,
): Promise<ExcessRefundList> {
  const d = await call<ExcessRefundList>(
    'list_accounts_excess_refunds',
    { p_status: status, p_source: source, p_search: search.trim() || null, p_limit: pageSize, p_offset: page * pageSize },
    'Failed to load excess payments',
  )
  const rows = arr<ExcessRefundRow>(d?.rows).map((r) => {
    const out: ExcessRefundRow = { ...r, source_id: Number(r.source_id), excess_now: num(r.excess_now) }
    for (const k of EXCESS_NUMERIC_FIELDS) out[k] = r[k] == null ? null : num(r[k])
    return out
  })
  return {
    rows,
    total: num(d?.total),
    counts: {
      pending: num(d?.counts?.pending),
      approved: num(d?.counts?.approved),
      denied: num(d?.counts?.denied),
      all: num(d?.counts?.all),
    },
    pending_amount: num(d?.pending_amount),
    approved_amount: num(d?.approved_amount),
    can_decide: Boolean(d?.can_decide),
  }
}

export async function decideExcessRefund(
  source: ExcessRefundSource,
  sourceId: number,
  approve: boolean,
  note: string | null,
): Promise<void> {
  await call<unknown>(
    'accounts_decide_excess_refund',
    { p_source: source, p_source_id: sourceId, p_approve: approve, p_note: note },
    'Failed to save the decision',
  )
}

export async function reopenExcessRefund(decisionId: number, reason: string): Promise<void> {
  await call<unknown>('accounts_reopen_excess_refund', { p_id: decisionId, p_reason: reason }, 'Failed to reopen')
}
