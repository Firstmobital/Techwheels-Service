/**
 * Accounts › Payment Inbox (DBL-0260): DO mails, insurer payments and UPI / card payments.
 * Every read and write is a SECURITY DEFINER RPC that checks Accounts access on the server.
 */
import { supabase } from '../supabase'

export type DoState = 'to_apply' | 'differs' | 'no_file' | 'applied' | 'dismissed'
export type DisbursementState = 'posted' | 'not_posted' | 'no_file'
export type PaymentState = 'open' | 'matched' | 'ignored'
export type FileKind = 'bodyshop' | 'mechanical'

/** A Bodyshop repair file or a Mechanical job card. */
export interface InboxFile {
  kind: FileKind
  id: number
  job_card_no: string | null
  reg_number: string | null
  customer_name: string | null
  phone: string | null
  insurance_company?: string | null
  claim_no?: string | null
  step?: number | null
  invoice_number: string | null
  invoice_amount: number | null
  do_amount?: number | null
  due: number | null
  score?: number | null
  reasons?: string[]
}

export interface DoRow {
  do_key: string
  event_id: number
  insurer: string | null
  claim_no: string | null
  vehicle: string | null
  amount: number | null
  /** 6 = the mail has only an assessment figure, not a DO amount. */
  amount_tier: number | null
  mail_at: string
  subject: string | null
  mail_url: string | null
  mail_count: number
  /** 90+ claim number, 75 car + insurer, 50 car only, 40 car with another claim number. */
  match_score: number | null
  action_id: number | null
  state: DoState
  card: InboxFile | null
}

export interface DisbursementRow {
  event_id: number
  insurer: string | null
  claim_no: string | null
  vehicle: string | null
  net_amount: number | null
  gst_amount: number | null
  tds_amount: number | null
  utr: string | null
  paid_on: string | null
  mail_at: string
  subject: string | null
  mail_url: string | null
  is_batch: boolean
  state: DisbursementState
  card: InboxFile | null
}

export interface PaymentRow {
  id: string
  method: string | null
  reference_no: string | null
  source_ref: string | null
  amount: number
  received_at: string
  payer_name: string | null
  payer_vpa: string | null
  payer_phone: string | null
  masked_card: string | null
  card_network: string | null
  auth_code: string | null
  terminal_id: string | null
  state: PaymentState
  link_id: number | null
  used_by: string | null
  used_at: string | null
  /** The Sales module has linked this payment too. */
  conflict: boolean
  ignore_reason: string | null
  used: InboxFile | null
  suggestion: (InboxFile & { others: number }) | null
}

export interface InboxList<Row, State extends string> {
  can_modify?: boolean
  total: number
  counts: Partial<Record<State, number>>
  amounts?: Partial<Record<State, number>>
  last_mail_at?: string | null
  sync?: { last_ok_at: string | null; last_error: string | null }
  latest?: { upi: string | null; card: string | null }
  rows: Row[]
}

export type DoList = InboxList<DoRow, DoState>
export type DisbursementList = InboxList<DisbursementRow, DisbursementState>
export type PaymentList = InboxList<PaymentRow, PaymentState>

/** What was read from one mail. Its text and files are not stored: see getInboxMailContent. */
export interface InboxMail {
  event_id: number
  subject: string | null
  sender: string | null
  mail_at: string | null
  insurer: string | null
  claim_no: string | null
  vehicle: string | null
  mail_url: string | null
  mailbox: string | null
  notes: string[]
  attachments: unknown[]
  facts: Record<string, unknown>
}

export interface InboxFileDetail extends InboxFile {
  branch: string | null
  sa_name: string | null
  received_at: string | null
  delivered_at: string | null
  policy_no: string | null
  insurance_type: string | null
  insurance_valid_date: string | null
  surveyor_name: string | null
  surveyor_contact: string | null
  survey_status: string | null
  survey_date: string | null
  estimated_amount: number | null
  approved_amount: number | null
  invoice_date: string | null
  do_status: string | null
  do_reference: string | null
  insurance_received: number
  customer_paid: number
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message || 'Something went wrong')
  return data as T
}

const paged = (state: string, search: string, page: number, size: number) => ({
  p_state: state,
  p_search: search || null,
  p_limit: size,
  p_offset: page * size,
})

export const listInboxDos = (state: DoState | 'all', search: string, page: number, size: number) =>
  call<DoList>('payment_inbox_list_dos', paged(state, search, page, size))

export const listInboxDisbursements = (state: DisbursementState | 'all', search: string, page: number, size: number) =>
  call<DisbursementList>('payment_inbox_list_disbursements', paged(state, search, page, size))

export const listInboxPayments = (state: PaymentState | 'all', method: 'upi' | 'card' | null, search: string, page: number, size: number) =>
  call<PaymentList>('payment_inbox_list_payments', { ...paged(state, search, page, size), p_method: method })

export const doCandidates = (doKey: string, search: string) =>
  call<InboxFile[]>('payment_inbox_do_candidates', { p_do_key: doKey, p_search: search || null })

export const paymentCandidates = (paymentId: string, search: string) =>
  call<InboxFile[]>('payment_inbox_payment_candidates', { p_payment_id: paymentId, p_search: search || null })

export const getInboxMail = (eventId: number) => call<InboxMail>('payment_inbox_mail', { p_event_id: eventId })

export interface MailFile {
  index: number
  name: string
  type: string
  size: number
}

export type MailContent =
  | { ok: true; html: string | null; text: string | null; to: string[]; attachments: MailFile[] }
  | { ok: false; reason: string; message: string }

async function mailFunction<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('payment-inbox-mail', { body })
  if (error) throw new Error('The mail could not be opened just now. Try again.')
  return data as T
}

/** The full mail, read from Gmail at this moment. */
export const getInboxMailContent = (eventId: number) => mailFunction<MailContent>({ event_id: eventId })

/** One attachment. The type is set from a fixed list, so a file can never open as a web page. */
export async function getInboxMailFile(eventId: number, file: MailFile): Promise<Blob> {
  const data = await mailFunction<Blob | { message?: string }>({ event_id: eventId, attachment: file.index })
  if (!(data instanceof Blob)) throw new Error(data?.message || 'The attachment could not be opened')
  return new Blob([data], { type: mailFileKind(file) === 'pdf' ? 'application/pdf' : mailFileKind(file) === 'image' ? file.type : 'application/octet-stream' })
}

export function mailFileKind(file: MailFile): 'pdf' | 'image' | 'other' {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf'
  return /^image\/(png|jpe?g|gif|webp)$/.test(file.type) ? 'image' : 'other'
}

export const getInboxFileDetail = (cardId: number) => call<InboxFileDetail>('payment_inbox_file_detail', { p_repair_card_id: cardId })

export const applyInboxDo = (row: DoRow, fileId: number, amount: number, replace: boolean) =>
  call<{ action_id: number }>('payment_inbox_apply_do', {
    p_do_key: row.do_key,
    p_event_id: row.event_id,
    p_repair_card_id: fileId,
    p_amount: amount,
    p_replace: replace,
  })

export const dismissInboxDo = (row: DoRow, note: string) =>
  call<null>('payment_inbox_dismiss_do', { p_do_key: row.do_key, p_event_id: row.event_id, p_note: note })

export const undoInboxDo = (actionId: number) => call<null>('payment_inbox_undo_do', { p_action_id: actionId })

export const linkInboxPayment = (paymentId: string, kind: FileKind, targetId: number, reason: string | null) =>
  call<{ link_id: number }>('payment_inbox_link_payment', {
    p_payment_id: paymentId,
    p_kind: kind,
    p_target_id: targetId,
    p_reason: reason,
  })

export const unlinkInboxPayment = (linkId: number, reason: string) =>
  call<null>('payment_inbox_unlink_payment', { p_link_id: linkId, p_reason: reason })

export const setInboxPaymentIgnored = (paymentId: string, ignored: boolean, reason: string | null) =>
  call<null>('payment_inbox_set_ignored', { p_payment_id: paymentId, p_ignored: ignored, p_reason: reason })
