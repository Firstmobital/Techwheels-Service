/**
 * Branch Accounts Desk (DBL-0278): Ajmer Road bills from the DMS sheet, payments and their verification.
 * Every call is a SECURITY DEFINER RPC that checks the branch desk's own permission on the server.
 */
import { supabase } from '../supabase'
import { settlementRpcError } from './bodyshopSettlement'

export const AJMER_ROAD = 'Ajmer Road'

export type DeskMode = 'cash' | 'upi' | 'card' | 'neft' | 'cheque'
export type BillStatus = 'awaiting' | 'part_paid' | 'settled' | 'round_off' | 'excess' | 'no_charge' | 'cancelled'
export type BillFlag = 'cancelled_paid' | 'missing_paid' | 'amount_changed'
export type VerifyState = 'cash' | 'verified' | 'pending' | 'mismatch' | 'used_elsewhere' | 'bank_pending' | 'voided'
export type BillFilter = 'all' | 'due' | 'settled' | 'attention' | 'no_charge' | 'cancelled'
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
  call<{ bill: DeskBill | null; receipts: DeskReceipt[]; round_off_limit: number }>('branch_desk_bill_detail', { p_branch: branch, p_bill_id: billId })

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
