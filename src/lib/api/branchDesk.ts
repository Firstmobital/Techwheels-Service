/**
 * Branch Accounts Desk (DBL-0278, credit / outstanding / refunds DBL-0279): Ajmer Road bills from the DMS sheet, payments and their verification.
 * Every call is a SECURITY DEFINER RPC that checks the branch desk's own permission on the server.
 */
import { supabase } from '../supabase'
import { settlementRpcError } from './bodyshopSettlement'
import type { CreditCheck, CreditReason, CreditStatus, CustomerType } from './accountsProcess'

export const AJMER_ROAD = 'Ajmer Road'

export type DeskMode = 'cash' | 'upi' | 'card' | 'neft' | 'cheque'
export type BillStatus = 'awaiting' | 'part_paid' | 'settled' | 'round_off' | 'excess' | 'no_charge' | 'cancelled'
export type BillFlag = 'cancelled_paid' | 'missing_paid' | 'amount_changed'
export type VerifyState = 'cash' | 'verified' | 'pending' | 'mismatch' | 'used_elsewhere' | 'bank_pending' | 'voided'
export type BillFilter = 'all' | 'due' | 'on_credit' | 'settled' | 'attention' | 'no_charge' | 'cancelled'
export type ReceiptView = 'unverified' | 'verified' | 'awaiting_bill' | 'voided' | 'all'

export interface DeskBill {
  id: number
  invoice_number: string
  invoice_date: string
  job_card_number: string | null
  reg_number: string | null
  customer_name: string | null
  customer_mobile: string | null
  sr_type: string | null
  portal: string | null
  amount: number
  received: number
  due: number
  status: BillStatus
  flag: BillFlag | null
  amount_seen: number | null
  verify: 'cash' | 'verified' | 'pending' | 'mismatch' | null
  verified_amount: number
  modes: string | null
  /** The open credit request, or the last refused one while money is still owed. */
  credit: { id: number; status: CreditStatus; amount: number; expected_date: string; decision_note: string | null } | null
  refund: { id: number; status: 'approved' | 'denied'; excess_amount: number } | null
  refund_pending: boolean
}

export interface DeskReceipt {
  id: number
  bill_id: number | null
  voucher_no: string
  amount: number
  payment_mode: DeskMode
  reference: string | null
  received_date: string
  remark: string | null
  excess_reason: string | null
  captured_by_name: string
  captured_at: string
  voided_at: string | null
  voided_by_name: string | null
  void_reason: string | null
  verify: VerifyState
  verified_by: string | null
  verified_at: string | null
  verified_how: 'auto' | 'picked' | 'bank_statement' | null
  verify_note: string | null
  payment_amount: number | null
  payment_at: string | null
  payer_name: string | null
  days_waiting: number | null
  invoice_number: string | null
  reg_number: string | null
  job_card_number: string | null
  customer_name: string | null
  customer_mobile: string | null
}

export interface DeskBills {
  can_modify: boolean
  is_admin: boolean
  start_date: string
  terminals: string[]
  today: string
  can_approve_credit: boolean
  can_senior: boolean
  credit_requested: number
  refunds_pending: number
  cash_book_open: boolean
  last_bill_date: string | null
  summary: { bills: number; billed: number; received: number; due: number; due_count: number; attention: number }
  collected: Partial<Record<DeskMode, number>>
  verify_counts: Partial<Record<VerifyState, number>>
  verify_amounts: Partial<Record<VerifyState, number>>
  awaiting_bill: number
  total: number
  rows: DeskBill[]
}

export interface DeskCredit {
  id: number
  bill_id: number
  customer_type: CustomerType
  amount: number
  reason_code: CreditReason
  note: string
  expected_date: string
  status: CreditStatus
  needs_senior: boolean
  requested_by_name: string
  requested_at: string
  decided_by_name: string | null
  decided_at: string | null
  decision_note: string | null
  revoked_by_name: string | null
  revoked_at: string | null
  revoke_reason: string | null
  closed_at: string | null
  closed_reason: string | null
}

export type DeskCreditCheck = Pick<CreditCheck, 'customer_name' | 'customer_phone' | 'customer_type' | 'limit_amount' | 'max_days' | 'already_on_credit' | 'after_request' | 'needs_senior' | 'senior_reasons'>

export interface DeskCreditRow extends DeskCredit {
  invoice_number: string
  invoice_date: string
  job_card_number: string | null
  reg_number: string | null
  customer_name: string | null
  customer_mobile: string | null
  bill_amount: number
  due: number
  limit_check: DeskCreditCheck
  cannot_decide: string | null
}

export interface DeskFollowup {
  id: number
  note: string
  next_followup_date: string
  created_by_name: string
  created_at: string
}

export type OutstandingBucket = '0_7' | '8_30' | '30_plus' | 'no_credit' | 'past_expected' | 'followup_due'

export interface OutstandingRow extends DeskBill {
  age_days: number
  past_expected: boolean
  followup_due: boolean
  next_followup_date: string | null
  last_followup_note: string | null
  last_followup_at: string | null
  last_followup_by: string | null
}

export interface OutstandingList {
  escalate_after_days: number
  followup_every_days: number
  buckets: Record<OutstandingBucket | 'all', { count: number; amount: number }>
  total: number
  amount: number
  rows: OutstandingRow[]
}

export type RefundView = 'pending' | 'approved' | 'denied' | 'all'

export interface RefundRow extends DeskBill {
  excess: number
  decision_id: number | null
  decision: 'approved' | 'denied' | null
  decided_excess: number | null
  note: string | null
  decided_by_name: string | null
  decided_at: string | null
}

export interface DeskInboxPayment {
  id: string
  method: string | null
  amount: number
  /** What is still free on this payment (one payment can cover several bills). */
  left?: number
  received_at: string
  payer_name: string | null
  masked_card: string | null
  terminal_id: string | null
  reference: string | null
}

export interface CaptureLine {
  mode: DeskMode
  amount: number
  reference: string | null
  received_date: string | null
  payment_id: string | null
}

export interface BillParty {
  reg_number: string
  job_card_number: string
  customer_name: string
  customer_mobile: string
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(settlementRpcError(error))
  return data as T
}

export const fetchDeskBills = (
  branch: string,
  f: { status?: BillFilter; from?: string; to?: string; search?: string; limit?: number; offset?: number; force?: boolean } = {},
) =>
  call<DeskBills>('branch_desk_bills', {
    p_branch: branch,
    p_status: f.status ?? 'all',
    p_from: f.from || null,
    p_to: f.to || null,
    p_search: f.search || null,
    p_limit: f.limit ?? 50,
    p_offset: f.offset ?? 0,
    p_force: f.force ?? false,
  })

export const fetchDeskBill = (branch: string, billId: number) =>
  call<{ bill: DeskBill | null; receipts: DeskReceipt[]; round_off_limit: number; credits: DeskCredit[]; followups: DeskFollowup[] }>('branch_desk_bill_detail', { p_branch: branch, p_bill_id: billId })

export const fetchDeskReceipts = (branch: string, view: ReceiptView, search: string, page: number, pageSize: number) =>
  call<{ total: number; amount: number; rows: DeskReceipt[] }>('branch_desk_receipts', {
    p_branch: branch,
    p_view: view,
    p_search: search || null,
    p_limit: pageSize,
    p_offset: page * pageSize,
  })

export const fetchInboxOptions = (branch: string, mode: 'upi' | 'card', o: { amount?: number | null; date?: string | null; name?: string | null; search?: string }) =>
  call<DeskInboxPayment[]>('branch_desk_inbox_options', {
    p_branch: branch,
    p_mode: mode,
    p_amount: o.amount ?? null,
    p_date: o.date || null,
    p_name: o.name || null,
    p_search: o.search || null,
  })

export const fetchUnbilledPayments = (branch: string) =>
  call<{ terminals: string[]; rows: DeskInboxPayment[] }>('branch_desk_unbilled_payments', { p_branch: branch })

export const captureDeskPayment = (
  branch: string,
  requestId: string,
  lines: CaptureLine[],
  target: { billId: number } | { party: BillParty },
  excessReason: string | null,
) =>
  call<{ receipt_ids: number[] }>('branch_desk_capture', {
    p_branch: branch,
    p_request_id: requestId,
    p_lines: lines,
    p_bill_id: 'billId' in target ? target.billId : null,
    p_party: 'party' in target ? target.party : null,
    p_excess_reason: excessReason || null,
  })

export const voidDeskReceipt = (branch: string, id: number, reason: string) => call<null>('branch_desk_void', { p_branch: branch, p_receipt_id: id, p_reason: reason })
export const attachDeskReceipt = (branch: string, id: number, billId: number | null, reason: string | null) =>
  call<null>('branch_desk_attach', { p_branch: branch, p_receipt_id: id, p_bill_id: billId, p_reason: reason })
export const acceptBillAmount = (branch: string, billId: number) => call<null>('branch_desk_accept_bill_amount', { p_branch: branch, p_bill_id: billId })
export const matchDeskReceipt = (branch: string, id: number, paymentId: string) => call<null>('branch_desk_match', { p_branch: branch, p_receipt_id: id, p_payment_id: paymentId })
export const verifyDeskReceiptBank = (branch: string, id: number, note: string) => call<null>('branch_desk_verify_bank', { p_branch: branch, p_receipt_id: id, p_note: note })
export const unverifyDeskReceipt = (branch: string, id: number, reason: string) => call<null>('branch_desk_unverify', { p_branch: branch, p_receipt_id: id, p_reason: reason })
export const saveDeskSettings = (branch: string, startDate: string, terminals: string[]) =>
  call<null>('branch_desk_save_settings', { p_branch: branch, p_start_date: startDate, p_terminals: terminals })

export const checkDeskCredit = (branch: string, billId: number, amount: number, expected: string) =>
  call<DeskCreditCheck>('branch_desk_credit_check', { p_branch: branch, p_bill_id: billId, p_amount: amount, p_expected_date: expected })
export const requestDeskCredit = (branch: string, billId: number, i: { amount: number; reason: CreditReason; note: string; expected: string }) =>
  call<{ id: number; needs_senior: boolean }>('branch_desk_request_credit', {
    p_branch: branch, p_bill_id: billId, p_amount: i.amount, p_reason_code: i.reason, p_note: i.note, p_expected_date: i.expected,
  })
export const fetchDeskCredits = (branch: string, status: CreditStatus | 'all', page: number, pageSize: number) =>
  call<{ counts: Partial<Record<CreditStatus, number>>; total: number; rows: DeskCreditRow[]; can_approve: boolean }>('branch_desk_credit_requests', {
    p_branch: branch, p_status: status, p_limit: pageSize, p_offset: page * pageSize,
  })
export const decideDeskCredit = (branch: string, id: number, approve: boolean, note: string | null) =>
  call<null>('branch_desk_decide_credit', { p_branch: branch, p_credit_id: id, p_approve: approve, p_note: note })
export const revokeDeskCredit = (branch: string, id: number, reason: string) => call<null>('branch_desk_revoke_credit', { p_branch: branch, p_credit_id: id, p_reason: reason })

export const fetchOutstanding = (branch: string, bucket: OutstandingBucket | null, search: string, limit: number, offset: number) =>
  call<OutstandingList>('branch_desk_outstanding', { p_branch: branch, p_bucket: bucket, p_search: search || null, p_limit: limit, p_offset: offset })
export const logDeskFollowup = (branch: string, billId: number, note: string, next: string) =>
  call<null>('branch_desk_log_followup', { p_branch: branch, p_bill_id: billId, p_note: note, p_next_date: next })

export const fetchDeskRefunds = (branch: string, status: RefundView, search: string, page: number, pageSize: number) =>
  call<{ counts: Record<RefundView, number>; pending_amount: number; approved_amount: number; total: number; rows: RefundRow[] }>('branch_desk_refunds', {
    p_branch: branch, p_status: status, p_search: search || null, p_limit: pageSize, p_offset: page * pageSize,
  })
export const decideDeskRefund = (branch: string, billId: number, approve: boolean, excess: number, note: string | null) =>
  call<null>('branch_desk_decide_refund', { p_branch: branch, p_bill_id: billId, p_approve: approve, p_excess: excess, p_note: note })
export const reopenDeskRefund = (branch: string, id: number, reason: string) => call<null>('branch_desk_reopen_refund', { p_branch: branch, p_refund_id: id, p_reason: reason })

export const MODE_LABEL: Record<DeskMode, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', neft: 'NEFT / bank', cheque: 'Cheque' }

export const REFERENCE_LABEL: Record<Exclude<DeskMode, 'cash'>, string> = {
  upi: 'PhonePe transaction ID (starts with T)',
  card: '6-character approval code',
  neft: 'UTR number',
  cheque: 'Cheque number',
}

export const BILL_STATUS_LABEL: Record<BillStatus, string> = {
  awaiting: 'Awaiting payment',
  part_paid: 'Part paid',
  settled: 'Settled',
  round_off: 'Settled with round-off',
  excess: 'Received more',
  no_charge: 'No charge',
  cancelled: 'Cancelled',
}

export const BILL_FLAG_LABEL: Record<BillFlag, string> = {
  cancelled_paid: 'Bill cancelled in DMS after payment',
  missing_paid: 'Bill no longer in DMS after payment',
  amount_changed: 'Bill amount changed in DMS after payment',
}

export const VERIFY_LABEL: Record<VerifyState, string> = {
  cash: 'Cash',
  verified: 'Verified',
  pending: 'Not in Payment Inbox yet',
  mismatch: 'ID found, amount differs',
  used_elsewhere: 'Payment also used elsewhere',
  bank_pending: 'Check bank statement',
  voided: 'Voided',
}

/** The 12-digit number on the customer's phone is the UTR; the PhonePe feed carries only its own T… ID. */
export const looksLikeUtr = (ref: string) => /^\d{12}$/.test(ref.replace(/\s/g, ''))
