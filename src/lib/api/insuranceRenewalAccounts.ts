/**
 * Insurance Renewal Accounts (IRA): renewal entries, payment evidence, bank ledger, reconciliation,
 * discounts on balance, refunds and reports.
 * Schema + RPCs: supabase/migrations/20261226100000_insurance_renewal_accounts_DBL_0239.sql
 *
 * Tables are read-only to the app (RLS). Every write is a SECURITY DEFINER `ira_*` RPC that checks the
 * caller's role. Money shown as verified always comes from `ira_renewal_ledger` (allocations), never from
 * screenshots or promised refunds.
 */
import { supabase } from '../supabase'

export type ReconStatus = 'payment_pending' | 'reported_unverified' | 'partial' | 'reconciled' | 'closed' | 'cancelled' | 'replaced'
export type TxnCategory = 'unclassified' | 'insurance' | 'non_insurance' | 'unidentified' | 'reversed'
export type RefundType = 'insurer_discount' | 'excess_payment' | 'other_permitted'
export type DiscountType = 'dealer_borne' | 'insurer_authorised' | 'write_off'

export const RECON_LABEL: Record<ReconStatus, string> = {
  payment_pending: 'Payment pending',
  reported_unverified: 'Received, not verified',
  partial: 'Partly verified',
  reconciled: 'Reconciled',
  closed: 'Closed',
  cancelled: 'Cancelled',
  replaced: 'Replaced',
}
/** Balance shown to staff: policy amount − amount received (all receipts entered) − approved discount.
 *  `outstanding` from the ledger stays the bank-verified balance that accounts and the database use. */
export const balanceDue = (r: { expected: number; reported: number; discount_approved: number }) =>
  Math.max(0, r.expected - r.reported - r.discount_approved)
/** Received more than the policy amount. */
export const receivedExcess = (r: { expected: number; reported: number }) => Math.max(0, r.reported - r.expected)

export const REFUND_TYPE_LABEL: Record<RefundType, string> = {
  insurer_discount: 'Insurer-approved discount',
  excess_payment: 'Excess payment by customer',
  other_permitted: 'Other permitted refund',
}
export const DISCOUNT_TYPE_LABEL: Record<DiscountType, string> = {
  dealer_borne: 'Dealer-borne discount',
  insurer_authorised: 'Insurer-authorised discount',
  write_off: 'Write-off (small balance)',
}
export const REFUND_STATUS_LABEL: Record<string, string> = {
  committed: 'Waiting for approval',
  approved: 'Approved, to pay',
  rejected: 'Rejected',
  paid: 'Paid, to verify',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export interface LedgerRow {
  id: number
  renewal_no: string
  source: string
  status: string
  insurer_name: string | null
  policy_no: string | null
  policy_type: string | null
  issue_date: string | null
  start_date: string | null
  expiry_date: string | null
  customer_name: string | null
  mobile: string | null
  reg_no: string | null
  chassis_no: string | null
  model: string | null
  gross_premium: number | null
  net_premium: number | null
  premium_paid_to_insurer: number | null
  owner_employee_code: string | null
  owner_employee_name: string | null
  posp_name: string | null
  branch: string | null
  extraction_status: string
  created_at: string
  expected: number
  reported: number
  claims_open: number
  claims_count: number
  claims_verified: number
  bank_verified: number
  direct_verified: number
  cash_verified: number
  verified_total: number
  discount_approved: number
  discount_pending: number
  outstanding: number
  excess: number
  refund_committed: number
  refund_approved: number
  refund_paid: number
  refund_verified: number
  refund_outstanding: number
  refunds_pending_approval: number
  last_reconciled_at: string | null
  recon_status: ReconStatus
  pending_days: number
}

export interface PaymentClaim {
  id: number
  renewal_id: number
  amount: number
  paid_on: string | null
  mode: string | null
  utr: string | null
  payer_name: string | null
  payer_vpa: string | null
  bank_account_id: number | null
  document_id: number | null
  source: 'screenshot' | 'manual'
  status: 'reported' | 'verified' | 'rejected'
  note: string | null
  created_at: string
}

export interface BankTxn {
  id: number
  bank_account_id: number | null
  source: 'statement' | 'payment_inbox'
  external_ref: string | null
  txn_date: string
  txn_time: string | null
  narration: string | null
  credit: number
  debit: number
  utr: string | null
  reference: string | null
  payer_name: string | null
  payer_vpa: string | null
  method: string | null
  category: TxnCategory
  non_insurance_kind: string | null
  category_note: string | null
  inbox_status: string | null
  allocated: number
  unallocated: number
  age_days: number
  created_at: string
}

export interface Allocation {
  id: number
  renewal_id: number
  bank_transaction_id: number | null
  claim_id: number | null
  kind: 'bank' | 'direct_insurer' | 'cash'
  amount: number
  reference: string | null
  score: number | null
  reasons: string[] | null
  note: string | null
  status: 'active' | 'reversed'
  confirmed_at: string
  confirmed_by_employee_code: string | null
  reverse_reason: string | null
}

export interface Discount {
  id: number
  renewal_id: number
  amount: number
  discount_type: DiscountType
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  requested_at: string
  requested_by_employee_code: string | null
  decision_note: string | null
}

export interface Refund {
  id: number
  renewal_id: number
  amount_committed: number
  refund_type: RefundType
  reason: string
  status: string
  approved_amount: number | null
  beneficiary_name: string | null
  account_no: string | null
  ifsc: string | null
  bank_name: string | null
  upi_id: string | null
  beneficiary_is_customer: boolean | null
  approving_manager: string | null
  requested_at: string
  requested_by_employee_code: string | null
  decision_note: string | null
}

export interface RefundPayment {
  id: number
  refund_id: number
  amount: number
  paid_on: string
  utr: string | null
  bank_transaction_id: number | null
  status: 'recorded' | 'verified' | 'reversed'
  processed_by: string | null
  processed_at: string
  verified_at: string | null
  from_bank_account_id?: number | null
  reverse_reason?: string | null
}

export interface BankAccount {
  id: number
  label: string
  bank_name: string | null
  account_last4: string | null
  branch: string | null
  is_active: boolean
}

export interface AuditRow {
  id: number
  entity: string
  entity_id: number | null
  action: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  reason: string | null
  actor_employee_code: string | null
  created_at: string
}

export interface Suggestion {
  renewal_id: number
  score: number
  reasons: string[]
  outstanding: number
  claim_id: number | null
}

export interface IraSettings {
  auto_confirm_exact_utr: boolean
  suggest_min_score: number
  weights: Record<string, number>
  payment_inbox_writeback: boolean
  /** discounts are approved at once while the case's total discount stays within this % of the premium (DBL-0243) */
  discount_auto_approve_pct?: number | null
}

export interface IraRoles {
  canView: boolean
  canEnter: boolean
  isAccounts: boolean
  isAccountsManager: boolean
  isInsuranceManager: boolean
  isAdmin: boolean
}

/** Supabase error → readable message. Missing tables mean the migration is not applied yet. */
export function iraErr(e: unknown, fallback = 'Something went wrong'): string {
  const msg = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : e instanceof Error ? e.message : ''
  if (/relation .*ira_|ira_\w+ does not exist|Could not find the function public\.ira_/i.test(msg)) {
    return 'Insurance Renewal Accounts is not set up on the database yet (migration DBL-0239).'
  }
  return msg || fallback
}

export function isSetupMissing(e: unknown): boolean {
  return iraErr(e).startsWith('Insurance Renewal Accounts is not set up')
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(iraErr(error))
  return data as T
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v))

function normLedger(r: Record<string, unknown>): LedgerRow {
  const out = { ...r } as unknown as LedgerRow
  for (const k of ['expected', 'reported', 'claims_open', 'claims_count', 'claims_verified', 'bank_verified', 'direct_verified', 'cash_verified', 'verified_total',
    'discount_approved', 'discount_pending', 'outstanding', 'excess', 'refund_committed', 'refund_approved', 'refund_paid',
    'refund_verified', 'refund_outstanding', 'refunds_pending_approval', 'pending_days'] as const) {
    (out as unknown as Record<string, number>)[k] = num(r[k])
  }
  out.gross_premium = r.gross_premium === null ? null : num(r.gross_premium)
  return out
}

function normTxn(r: Record<string, unknown>): BankTxn {
  return { ...(r as unknown as BankTxn), credit: num(r.credit), debit: num(r.debit), allocated: num(r.allocated), unallocated: num(r.unallocated), age_days: num(r.age_days) }
}

// ---------------------------------------------------------------------------- roles
export async function fetchRoles(): Promise<IraRoles> {
  const [view, enter, acc, accMgr, insMgr, admin] = await Promise.all([
    supabase.rpc('has_module_view', { p_module: 'insurance_renewal_accounts' }),
    supabase.rpc('ira_can_enter'),
    supabase.rpc('ira_is_accounts'),
    supabase.rpc('ira_is_accounts_manager'),
    supabase.rpc('ira_is_insurance_manager'),
    supabase.rpc('is_admin'),
  ])
  if (enter.error) throw new Error(iraErr(enter.error))
  return {
    canView: view.data === true || admin.data === true,
    canEnter: enter.data === true,
    isAccounts: acc.data === true,
    isAccountsManager: accMgr.data === true,
    isInsuranceManager: insMgr.data === true,
    isAdmin: admin.data === true,
  }
}

// ---------------------------------------------------------------------------- reads
export interface LedgerFilter {
  from?: string
  to?: string
  branch?: string
  insurer?: string
  owner?: string
  status?: ReconStatus | 'open' | ''
  search?: string
  limit?: number
}

export async function fetchLedger(f: LedgerFilter = {}): Promise<LedgerRow[]> {
  const pageSize = 1000
  const limit = f.limit ?? 20000
  const out: LedgerRow[] = []
  for (let from = 0; from < limit; from += pageSize) {
    let q = supabase.from('ira_renewal_ledger').select('*').order('created_at', { ascending: false }).range(from, Math.min(from + pageSize, limit) - 1)
    if (f.from) q = q.gte('issue_date', f.from)
    if (f.to) q = q.lte('issue_date', f.to)
    if (f.branch) q = q.eq('branch', f.branch)
    if (f.insurer) q = q.eq('insurer_name', f.insurer)
    if (f.owner) q = q.eq('owner_employee_code', f.owner)
    if (f.status === 'open') q = q.in('recon_status', ['payment_pending', 'reported_unverified', 'partial'])
    else if (f.status) q = q.eq('recon_status', f.status)
    if (f.search) {
      const s = f.search.replace(/[%,()]/g, ' ').trim()
      if (s) q = q.or(`customer_name.ilike.%${s}%,policy_no.ilike.%${s}%,reg_no.ilike.%${s}%,chassis_no.ilike.%${s}%,mobile.ilike.%${s}%,renewal_no.ilike.%${s}%`)
    }
    const { data, error } = await q
    if (error) throw new Error(iraErr(error))
    const rows = (data ?? []).map((r) => normLedger(r as Record<string, unknown>))
    out.push(...rows)
    if (rows.length < pageSize) break
  }
  return out
}

export async function fetchLedgerByIds(ids: number[]): Promise<LedgerRow[]> {
  if (!ids.length) return []
  const { data, error } = await supabase.from('ira_renewal_ledger').select('*').in('id', ids)
  if (error) throw new Error(iraErr(error))
  return (data ?? []).map((r) => normLedger(r as Record<string, unknown>))
}

export async function fetchLedgerRow(id: number): Promise<LedgerRow | null> {
  const { data, error } = await supabase.from('ira_renewal_ledger').select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(iraErr(error))
  return data ? normLedger(data as Record<string, unknown>) : null
}

export interface CaseDetail {
  claims: PaymentClaim[]
  allocations: Allocation[]
  discounts: Discount[]
  refunds: Refund[]
  refundPayments: RefundPayment[]
  documents: Array<{ id: number; kind: string; file_name: string | null; storage_path: string; extraction_status: string; created_at: string }>
  audit: AuditRow[]
}

export async function fetchCaseDetail(renewalId: number): Promise<CaseDetail> {
  const [c, a, d, r, docs, audit] = await Promise.all([
    supabase.from('ira_payment_claims').select('*').eq('renewal_id', renewalId).order('created_at'),
    supabase.from('ira_allocations').select('*').eq('renewal_id', renewalId).order('confirmed_at'),
    supabase.from('ira_discounts').select('*').eq('renewal_id', renewalId).order('requested_at'),
    supabase.from('ira_refunds').select('*').eq('renewal_id', renewalId).order('requested_at'),
    supabase.from('ira_documents').select('id, kind, file_name, storage_path, extraction_status, created_at').eq('renewal_id', renewalId).eq('is_active', true).order('created_at'),
    supabase.from('ira_audit_log').select('*').eq('renewal_id', renewalId).order('created_at', { ascending: false }).limit(200),
  ])
  for (const x of [c, a, d, r, docs, audit]) if (x.error) throw new Error(iraErr(x.error))
  const refunds = (r.data ?? []).map((x) => ({ ...x, amount_committed: num(x.amount_committed), approved_amount: x.approved_amount === null ? null : num(x.approved_amount) })) as Refund[]
  let refundPayments: RefundPayment[] = []
  if (refunds.length) {
    const rp = await supabase.from('ira_refund_payments').select('*').in('refund_id', refunds.map((x) => x.id)).order('processed_at')
    if (!rp.error) refundPayments = (rp.data ?? []).map((x) => ({ ...x, amount: num(x.amount) })) as RefundPayment[]
  }
  return {
    claims: (c.data ?? []).map((x) => ({ ...x, amount: num(x.amount) })) as PaymentClaim[],
    allocations: (a.data ?? []).map((x) => ({ ...x, amount: num(x.amount) })) as Allocation[],
    discounts: (d.data ?? []).map((x) => ({ ...x, amount: num(x.amount) })) as Discount[],
    refunds,
    refundPayments,
    documents: (docs.data ?? []) as CaseDetail['documents'],
    audit: (audit.data ?? []) as AuditRow[],
  }
}

export interface TxnFilter {
  category?: TxnCategory | 'open' | ''
  source?: 'statement' | 'payment_inbox' | ''
  bankAccountId?: number | null
  from?: string
  to?: string
  creditsOnly?: boolean
  debitsOnly?: boolean
  search?: string
}

export async function fetchTxns(f: TxnFilter = {}): Promise<BankTxn[]> {
  let q = supabase.from('ira_bank_txn_balances').select('*').order('txn_date', { ascending: false }).limit(2000)
  if (f.category === 'open') q = q.in('category', ['unclassified', 'unidentified']).gt('unallocated', 0).gt('credit', 0)
  else if (f.category) q = q.eq('category', f.category)
  if (f.source) q = q.eq('source', f.source)
  if (f.bankAccountId) q = q.eq('bank_account_id', f.bankAccountId)
  if (f.from) q = q.gte('txn_date', f.from)
  if (f.to) q = q.lte('txn_date', f.to)
  if (f.creditsOnly) q = q.gt('credit', 0)
  if (f.debitsOnly) q = q.gt('debit', 0)
  if (f.search) {
    const s = f.search.replace(/[%,()]/g, ' ').trim()
    if (s) q = q.or(`narration.ilike.%${s}%,utr.ilike.%${s}%,payer_name.ilike.%${s}%,reference.ilike.%${s}%`)
  }
  const { data, error } = await q
  if (error) throw new Error(iraErr(error))
  return (data ?? []).map((r) => normTxn(r as Record<string, unknown>))
}

export async function fetchTxnsByIds(ids: number[]): Promise<BankTxn[]> {
  if (!ids.length) return []
  const { data, error } = await supabase.from('ira_bank_txn_balances').select('*').in('id', ids)
  if (error) throw new Error(iraErr(error))
  return (data ?? []).map((r) => normTxn(r as Record<string, unknown>))
}

export async function fetchBankAccounts(): Promise<BankAccount[]> {
  const { data, error } = await supabase.from('ira_bank_accounts').select('*').order('label')
  if (error) throw new Error(iraErr(error))
  return (data ?? []) as BankAccount[]
}

export async function fetchSettings(): Promise<IraSettings | null> {
  const { data, error } = await supabase.from('ira_settings').select('*').eq('id', 1).maybeSingle()
  if (error) throw new Error(iraErr(error))
  return (data as IraSettings) ?? null
}

export async function fetchAllRefunds(): Promise<Array<Refund & { renewal: Pick<LedgerRow, 'renewal_no' | 'customer_name' | 'policy_no' | 'owner_employee_name' | 'branch'> | null; paid: number; payments: RefundPayment[] }>> {
  const { data, error } = await supabase.from('ira_refunds')
    .select('*, renewal:ira_renewals(renewal_no, customer_name, policy_no, owner_employee_name, branch)')
    .order('requested_at', { ascending: false }).limit(2000)
  if (error) throw new Error(iraErr(error))
  const refunds = (data ?? []) as Array<Refund & { renewal: never }>
  const ids = refunds.map((r) => r.id)
  const paid = new Map<number, number>()
  const pays = new Map<number, RefundPayment[]>()
  if (ids.length) {
    const rp = await supabase.from('ira_refund_payments').select('*').in('refund_id', ids).order('processed_at')
    for (const raw of (rp.data ?? []) as RefundPayment[]) {
      const p = { ...raw, amount: num(raw.amount) }
      pays.set(p.refund_id, [...(pays.get(p.refund_id) ?? []), p])
      if (p.status !== 'reversed') paid.set(p.refund_id, (paid.get(p.refund_id) ?? 0) + p.amount)
    }
  }
  return refunds.map((r) => ({ ...r, amount_committed: num(r.amount_committed), approved_amount: r.approved_amount === null ? null : num(r.approved_amount), paid: paid.get(r.id) ?? 0, payments: pays.get(r.id) ?? [] }))
}

export async function fetchPendingDiscounts(): Promise<Array<Discount & { renewal: { renewal_no: string; customer_name: string | null } | null }>> {
  const { data, error } = await supabase.from('ira_discounts').select('*, renewal:ira_renewals(renewal_no, customer_name)').eq('status', 'pending').order('requested_at')
  if (error) throw new Error(iraErr(error))
  return (data ?? []).map((d) => ({ ...d, amount: num(d.amount) })) as never
}

export async function fetchImportBatches(kind?: string) {
  let q = supabase.from('ira_import_batches').select('*').order('created_at', { ascending: false }).limit(50)
  if (kind) q = q.eq('kind', kind)
  const { data, error } = await q
  if (error) throw new Error(iraErr(error))
  return (data ?? []) as Array<{ id: number; kind: string; file_name: string | null; counts: Record<string, number>; created_at: string; created_by_employee_code: string | null }>
}

export async function fetchEmployees(): Promise<Array<{ employee_code: string; employee_name: string; location: string | null }>> {
  const { data } = await supabase.from('employee_master').select('employee_code, employee_name, location').eq('is_active', true).order('employee_name').limit(2000)
  return (data ?? []) as never
}

export async function fetchInsurers(): Promise<string[]> {
  const { data } = await supabase.from('settings_insurance_companies').select('*').limit(200)
  const names = new Set<string>()
  for (const r of (data ?? []) as Array<Record<string, unknown>>) {
    const n = r.name ?? r.company_name ?? r.insurance_company ?? r.label
    if (typeof n === 'string' && n.trim()) names.add(n.trim())
  }
  return [...names].sort()
}

/** Existing customer / vehicle lookup (CRM vehicles + earlier renewals) by reg. no., chassis or mobile. */
export async function lookupCustomer(term: string) {
  const t = term.trim()
  if (t.length < 4) return { vehicles: [], renewals: [] as LedgerRow[] }
  const s = t.replace(/[%,()]/g, '')
  const [v, r] = await Promise.all([
    supabase.from('vehicles').select('reg_number, vin, model, owner_name, owner_phone').or(`reg_number.ilike.%${s}%,vin.ilike.%${s}%,owner_phone.ilike.%${s}%`).limit(10),
    supabase.from('ira_renewal_ledger').select('*').or(`reg_no.ilike.%${s}%,chassis_no.ilike.%${s}%,mobile.ilike.%${s}%,policy_no.ilike.%${s}%`).limit(10),
  ])
  return {
    vehicles: (v.data ?? []) as Array<{ reg_number: string; vin: string | null; model: string | null; owner_name: string | null; owner_phone: string | null }>,
    renewals: (r.data ?? []).map((x) => normLedger(x as Record<string, unknown>)),
  }
}

// ---------------------------------------------------------------------------- documents
async function sha256Hex(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer()
  const hash = await crypto.subtle.digest('SHA-256', buf)
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
export { sha256Hex }

export interface UploadResult { duplicate: boolean; document_id: number; renewal_id?: number | null; renewal_no?: string | null }

export async function uploadDocument(file: File, kind: 'policy' | 'payment_proof' | 'refund_proof' | 'bank_details' | 'other', renewalId?: number | null): Promise<UploadResult> {
  if (file.size > 20 * 1024 * 1024) throw new Error('File is larger than 20 MB')
  const { data: u } = await supabase.auth.getUser()
  const uid = u.user?.id
  if (!uid) throw new Error('Please sign in again')
  const sha = await sha256Hex(file)
  if (kind === 'policy') {
    // Ask first so an identical policy file is not stored twice.
    const pre = await rpc<UploadResult>('ira_check_policy_hash', { p_sha256: sha })
    if (pre?.duplicate) return pre
  }
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5)
  const path = `${uid}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`
  const up = await supabase.storage.from('ira-documents').upload(path, file, { contentType: file.type || undefined, upsert: false })
  if (up.error) throw new Error(up.error.message)
  return rpc<UploadResult>('ira_attach_document', { p_kind: kind, p_storage_path: path, p_file_name: file.name, p_mime: file.type, p_size: file.size, p_sha256: sha, p_renewal_id: renewalId ?? null })
}

export async function documentUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from('ira-documents').createSignedUrl(path, 300)
  if (error || !data) throw new Error(error?.message ?? 'Could not open the file')
  return data.signedUrl
}

export interface Extraction {
  status: string
  fields: Record<string, string | number | null>
  /** Payment proofs only: one entry per separate payment shown in the screenshot. */
  transactions?: Array<Record<string, string | number | null>>
  confidence: Record<string, number>
  warnings: string[]
}

/** One payment receipt read from a screenshot (or typed). Evidence only until accounts match it to the bank. */
export interface ReceiptDraft {
  amount: string
  paid_on: string
  mode: string
  utr: string
  payer_name: string
  payer_vpa: string
  document_id: number | null
  file?: string
  /** Set when the screenshot did not show a clear successful payment, or AI reading failed. */
  warning?: string
}

const MODES = ['UPI', 'NEFT', 'IMPS', 'RTGS', 'CARD', 'CHEQUE', 'CASH', 'DIRECT_TO_INSURER', 'OTHER']
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))

/**
 * Upload one or more payment screenshots and read them. Every file is kept as evidence; each payment
 * shown becomes its own receipt (a screenshot of a transaction list gives several receipts sharing one document).
 */
export async function readPaymentProofs(files: File[], renewalId?: number | null): Promise<ReceiptDraft[]> {
  const out: ReceiptDraft[] = []
  for (const file of files) {
    const up = await uploadDocument(file, 'payment_proof', renewalId ?? null)
    const base: ReceiptDraft = { amount: '', paid_on: '', mode: 'UPI', utr: '', payer_name: '', payer_vpa: '', document_id: up.document_id, file: file.name }
    try {
      const ex = await extractDocument(up.document_id)
      const txns = ex.transactions?.length ? ex.transactions : (ex.fields?.amount ? [ex.fields] : [])
      if (!txns.length) { out.push({ ...base, warning: 'No payment could be read — type it in' }); continue }
      for (const x of txns) {
        const mode = str(x.mode).toUpperCase().replace(/\s+/g, '_')
        const st = str(x.status_text)
        out.push({ ...base, amount: str(x.amount), paid_on: str(x.paid_on), utr: str(x.utr), payer_name: str(x.payer_name), payer_vpa: str(x.payer_vpa),
          mode: MODES.includes(mode) ? mode : 'UPI',
          warning: st && /fail|pending|declin|revers|process/i.test(st) ? `Screenshot says "${st}"` : undefined })
      }
    } catch (e) {
      out.push({ ...base, warning: `${e instanceof Error ? e.message : 'AI reading failed'} — type it in` })
    }
  }
  return out
}

/** UTRs that appear more than once in a list of receipts (normalised like the database). */
export function duplicateUtrs(rows: Array<{ utr: string | null | undefined }>): Set<string> {
  const seen = new Map<string, number>()
  for (const r of rows) { const k = normUtr(r.utr); if (k) seen.set(k, (seen.get(k) ?? 0) + 1) }
  return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k))
}
export const normUtr = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

export async function extractDocument(documentId: number): Promise<Extraction> {
  const { data, error } = await supabase.functions.invoke('ira-doc-extract', { body: { document_id: documentId } })
  if (error) {
    let msg = error.message
    try { const ctx = (error as { context?: Response }).context; if (ctx) msg = (await ctx.json()).error ?? msg } catch { /* keep message */ }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  return data as Extraction
}

// ---------------------------------------------------------------------------- writes
export interface SubmitResult { duplicate: boolean; renewal_id: number; renewal_no: string; same_chassis_policies?: Array<{ renewal_no: string; policy_no: string; start_date: string; expiry_date: string }> }

export const submitRenewal = (p: Record<string, unknown>) => rpc<SubmitResult>('ira_submit_renewal', { p })
export const updateRenewal = (id: number, p: Record<string, unknown>, reason: string) => rpc<void>('ira_update_renewal', { p_id: id, p, p_reason: reason })
export const setOwner = (id: number, code: string, reason: string) => rpc<void>('ira_set_owner', { p_id: id, p_employee_code: code, p_reason: reason })
export const cancelRenewal = (id: number, reason: string, replacedBy?: number | null) => rpc<void>('ira_cancel_renewal', { p_id: id, p_reason: reason, p_replaced_by: replacedBy ?? null })
export const closeRenewal = (id: number, reopen = false) => rpc<void>('ira_close_renewal', { p_id: id, p_reopen: reopen })
export const addPaymentClaim = (renewalId: number, p: Record<string, unknown>) => rpc<number>('ira_add_payment_claim', { p_renewal_id: renewalId, p })
export const updatePaymentClaim = (id: number, p: Record<string, unknown>, reason: string) => rpc<void>('ira_update_payment_claim', { p_claim_id: id, p, p_reason: reason })

export interface ImportSummary<R> { rows: number; new: number; skipped?: number; duplicate?: number; needs_look?: number; invalid: number; gross_total?: number; new_total?: number; credit_total?: number; debit_total?: number; batch_id: number | null; results: R[] }

export const importPolicyReport = (fileName: string, sha: string, rows: unknown[], pospMap: Record<string, string>, commit: boolean, keepSameChassis = true) =>
  rpc<ImportSummary<{ row_no: number; status: string; note: string | null; renewal_id: number | null; renewal_no: string | null }>>('ira_import_policy_report', {
    p_file_name: fileName, p_sha256: sha, p_rows: rows, p_posp_map: pospMap, p_commit: commit, p_keep_same_chassis: keepSameChassis,
  })

export const importBankRows = (bankAccountId: number | null, fileName: string, sha: string, rows: unknown[], commit: boolean) =>
  rpc<ImportSummary<{ i: number; status: string }>>('ira_import_bank_rows', {
    p_source: 'statement', p_bank_account_id: bankAccountId, p_file_name: fileName, p_sha256: sha, p_rows: rows, p_commit: commit,
  })

export async function syncPaymentInbox(since: string): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke('ira-payment-inbox-sync', { body: { since } })
  if (error) {
    let msg = error.message
    try { const ctx = (error as { context?: Response }).context; if (ctx) msg = (await ctx.json()).error ?? msg } catch { /* keep message */ }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  return data as Record<string, unknown>
}

export async function suggestForTxn(txnId: number, limit = 5): Promise<Suggestion[]> {
  const rows = await rpc<Suggestion[]>('ira_suggest_for_txn', { p_txn_id: txnId, p_limit: limit })
  return (rows ?? []).map((r) => ({ ...r, outstanding: num(r.outstanding), reasons: r.reasons ?? [] }))
}
/** Best open renewal for each credit, with the runner-up score and how many renewals could fit (DBL-0242). */
export interface BestMatch { txn_id: number; renewal_id: number | null; score: number | null; reasons: string[]; outstanding: number; claim_id: number | null; runner_up: number | null; candidates: number }
export async function bestMatchForTxns(txnIds: number[]): Promise<BestMatch[]> {
  if (!txnIds.length) return []
  const rows = await rpc<BestMatch[]>('ira_best_match_for_txns', { p_txn_ids: txnIds })
  return (rows ?? []).map((r) => ({ ...r, txn_id: Number(r.txn_id), renewal_id: r.renewal_id === null ? null : Number(r.renewal_id),
    claim_id: r.claim_id === null ? null : Number(r.claim_id), outstanding: num(r.outstanding), reasons: r.reasons ?? [], candidates: Number(r.candidates ?? 0) }))
}
export const suggestForRenewal = (renewalId: number, limit = 5) =>
  rpc<Array<{ bank_transaction_id: number; score: number; reasons: string[] }>>('ira_suggest_for_renewal', { p_renewal_id: renewalId, p_limit: limit })

export const allocate = (txnId: number, allocs: Array<{ renewal_id: number; amount: number; score?: number | null; reasons?: string[]; claim_id?: number | null }>, note?: string) =>
  rpc<{ allocation_ids: number[]; unallocated: number }>('ira_allocate', { p_txn_id: txnId, p_allocs: allocs, p_note: note ?? null })
export const recordDirectReceipt = (renewalId: number, kind: 'direct_insurer' | 'cash', amount: number, reference: string, note: string) =>
  rpc<number>('ira_record_direct_receipt', { p_renewal_id: renewalId, p_kind: kind, p_amount: amount, p_reference: reference, p_note: note || null })
export const reverseAllocation = (id: number, reason: string) => rpc<void>('ira_reverse_allocation', { p_alloc_id: id, p_reason: reason })
export const classifyTxn = (id: number, category: TxnCategory, kind: string | null, note: string | null) =>
  rpc<void>('ira_classify_txn', { p_txn_id: id, p_category: category, p_kind: kind, p_note: note })
export const autoConfirmExactUtr = () => rpc<number>('ira_auto_confirm_exact_utr')

export const requestDiscount = (renewalId: number, amount: number, type: DiscountType, reason: string) =>
  rpc<number>('ira_request_discount', { p_renewal_id: renewalId, p_amount: amount, p_type: type, p_reason: reason })
export const decideDiscount = (id: number, approve: boolean, note: string) => rpc<void>('ira_decide_discount', { p_id: id, p_approve: approve, p_note: note })
export const cancelDiscount = (id: number, reason: string) => rpc<void>('ira_cancel_discount', { p_id: id, p_reason: reason })

export interface RefundInput {
  amount: number
  refund_type: RefundType
  reason: string
  approving_manager?: string
  beneficiary_name?: string
  account_no?: string
  ifsc?: string
  bank_name?: string
  upi_id?: string
  beneficiary_is_customer?: boolean
  bank_proof_document_id?: number | null
}
export const requestRefund = (renewalId: number, p: RefundInput) => rpc<number>('ira_request_refund', { p_renewal_id: renewalId, p })
export const updateRefundBank = (id: number, p: Partial<RefundInput>) => rpc<void>('ira_update_refund_bank', { p_refund_id: id, p })
export const decideRefund = (id: number, approve: boolean, amount: number | null, note: string) =>
  rpc<void>('ira_decide_refund', { p_refund_id: id, p_approve: approve, p_amount: amount, p_note: note })
export const cancelRefund = (id: number, reason: string) => rpc<void>('ira_cancel_refund', { p_refund_id: id, p_reason: reason })
export const recordRefundPayment = (id: number, p: { amount: number; paid_on: string; utr?: string; from_bank_account_id?: number | null; document_id?: number | null }) =>
  rpc<number>('ira_record_refund_payment', { p_refund_id: id, p })
export const verifyRefundPayment = (paymentId: number, bankTxnId: number | null) =>
  rpc<void>('ira_verify_refund_payment', { p_payment_id: paymentId, p_bank_transaction_id: bankTxnId })
export const reverseRefundPayment = (paymentId: number, reason: string) => rpc<void>('ira_reverse_refund_payment', { p_payment_id: paymentId, p_reason: reason })

export const upsertBankAccount = (a: { id?: number | null; label: string; bank_name?: string; last4?: string; branch?: string; active?: boolean }) =>
  rpc<number>('ira_upsert_bank_account', { p_id: a.id ?? null, p_label: a.label, p_bank_name: a.bank_name ?? null, p_last4: a.last4 ?? null, p_branch: a.branch ?? null, p_active: a.active ?? true })
export const updateSettings = (p: Partial<IraSettings>) => rpc<void>('ira_update_settings', { p })
