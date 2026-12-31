/**
 * Accounts › Payment Inbox (DBL-0260): DO mails, insurer payments and UPI / card payments.
 * Every read and write is a SECURITY DEFINER RPC that checks Accounts access on the server.
 */
import { supabase } from '../supabase'
import type { SplitRow } from '../paymentDifference'

/** old: the car was repaired before Bodyshop files were kept in this app, so there is no file to choose. */
export type DoState = 'to_apply' | 'differs' | 'no_file' | 'old' | 'applied' | 'dismissed'
/** check: the insurer's money is on the file already and this payment may be part of it. held: a part is on hold (DBL-0344). */
export type DisbursementState = 'posted' | 'not_posted' | 'check' | 'no_file' | 'held'
export type PaymentState = 'open' | 'matched' | 'ignored'
/** branch_desk: used on the Ajmer Road Accounts Desk; shown here, changed only there. */
export type FileKind = 'bodyshop' | 'mechanical' | 'branch_desk'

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
  /** Second claim numbers of the same repair (DBL-0386). */
  other_claims?: string[]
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
  /** The accident job card of an old repair, from the DMS. */
  old_job: { job_card_no: string | null; branch: string | null; closed_on: string | null; bill: number | null; customer_name: string | null } | null
  /** false: mail_at is the day the mail was added here, its own date was not saved. */
  mail_dated: boolean
  /** Other files of the same car. */
  car_files?: InboxFile[]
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
  /** How the payment is split on the file. gst_separate: the insurer pays the GST later, in another payment. */
  main_part: number
  gst_part: number
  tds_part: number
  gst_separate: boolean
  posted_amount: number
  action_id: number | null
  action: 'posted' | 'on_file' | 'held' | null
  action_by: string | null
  card: InboxFile | null
  /** Missing until DBL-0344 is applied. */
  held_amount?: number
  held_action_id?: number | null
  held_note?: string | null
  /** The parts of this payment on other files. */
  parts?: { card_id: number; reg_number: string | null; job_card_no: string | null; amount: number; note: string | null }[]
  /** The payment shows as posted because its file is fully paid, but this much of it is on no file. */
  rest_amount?: number
  /** Other files of the same car. */
  car_files?: InboxFile[]
}

/** A UPI or card receipt that was typed on the desk. */
export interface InboxEntry extends InboxFile {
  line_id: number
  mode: 'upi' | 'card'
  amount: number
  paid_on: string | null
  reference: string | null
  entered_by: string | null
  entered_at: string | null
}

/** A payment received in Sales, in short. */
export interface InboxPayment {
  id: string
  method: string | null
  amount: number
  received_at: string
  payer_name: string | null
  payer_vpa: string | null
  payer_phone: string | null
  masked_card: string | null
  reference: string | null
  auth_code: string | null
  reasons?: string[]
}

/** before: older than the first payment the Sales list holds, so there is nothing to check it against. */
export type EntryState = 'open' | 'verified' | 'before'

export interface EntryRow {
  kind: FileKind
  line_id: number
  mode: 'upi' | 'card'
  amount: number
  paid_on: string | null
  reference: string | null
  entered_by: string | null
  entered_at: string | null
  state: EntryState
  link_id: number | null
  /** The receipt was posted from the Payment Inbox, not typed on the desk. */
  posted_here: boolean
  file: InboxFile
  payment: InboxPayment | null
  suggestion: (InboxPayment & { others: number }) | null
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
  /** false: matched to a receipt typed on the desk. */
  link_posted: boolean | null
  /** A receipt of the same amount, already typed on the desk. */
  entry: (InboxEntry & { others: number }) | null
}

export interface SplitRules {
  admin_above: number
  is_admin: boolean
}

export interface InboxList<Row, State extends string> {
  can_modify?: boolean
  total: number
  counts: Partial<Record<State, number>>
  amounts?: Partial<Record<State, number>>
  last_mail_at?: string | null
  sync?: { last_ok_at: string | null; last_error: string | null }
  latest?: { upi: string | null; card: string | null }
  /** Missing until DBL-0344 is applied. More than admin_above of one payment on other files needs an admin. */
  split?: SplitRules
  rows: Row[]
}

export type DoList = InboxList<DoRow, DoState>
export type DisbursementList = InboxList<DisbursementRow, DisbursementState>
export type PaymentList = InboxList<PaymentRow, PaymentState>
export type EntryList = InboxList<EntryRow, EntryState>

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
  insurance_due: number | null
  /** No DO came: the DO amount on the file was taken from an insurer payment. */
  do_from_payment: boolean
  insurance_lines: { component: string; amount: number; date: string | null; reference: string | null; note?: string | null }[]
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
  call<DoList>('payment_inbox_list_dos', {
    ...paged(state, search, page, size),
    /** Skip full-state aggregates on background refresh / page 2+ (DBL-0276). */
    p_include_aggregates: page === 0,
  })

export const listInboxDisbursements = (state: DisbursementState | 'all', search: string, page: number, size: number) =>
  call<DisbursementList>('payment_inbox_list_disbursements', { ...paged(state, search, page, size), p_checks: true })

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

/** linked: tied by hand. applied: the DO was applied from it. matched: claim no. or car and insurer agree. weak: only the car agrees. */
export type DoMailHow = 'linked' | 'applied' | 'matched' | 'weak'

export interface DoMailBrief {
  event_id: number
  subject: string | null
  mail_at: string | null
  /** null: no DO amount could be read from this mail. */
  amount: number | null
}

/** The DO mail of a Bodyshop file, to check the typed DO amount against (DBL-0343). */
export interface FileDoMail {
  can_modify: boolean
  do_amount: number | null
  /** The DO copy that was uploaded at step 8. */
  copy_path: string | null
  how: DoMailHow | null
  mail: (DoMailBrief & { same: boolean | null; tds: number[]; older: DoMailBrief[] }) | null
}

export interface DoMailCandidate extends DoMailBrief {
  insurer: string | null
  claim_no: string | null
  vehicle: string | null
  /** The file that this mail was matched to, when it is another one. */
  other_file: string | null
  reasons: string[]
}

export const getFileDoMail = (cardId: number) => call<FileDoMail>('payment_inbox_file_do_mail', { p_repair_card_id: cardId })

export const searchDoMails = (cardId: number, search: string) =>
  call<DoMailCandidate[]>('payment_inbox_do_mail_search', { p_repair_card_id: cardId, p_search: search || null })

export const linkDoMail = (cardId: number, eventId: number) => call<FileDoMail>('payment_inbox_link_do_mail', { p_repair_card_id: cardId, p_event_id: eventId })

export const unlinkDoMail = (cardId: number) => call<FileDoMail>('payment_inbox_unlink_do_mail', { p_repair_card_id: cardId })

/** One claim no. of a car, from its files, the mails and the insurance portal list. */
export interface CarClaim {
  claim_no: string
  insurer: string | null
  first_mail: string | null
  last_mail: string | null
  mails: number
  loss_date: string | null
  files: { id: number; job_card_no: string | null; received_at: string | null; second: boolean }[]
  do_amount: number | null
  paid: number | null
}

/** second: one more claim of this repair. correct: the claim no. on the file was wrong. remove: take a second one off. */
export type SaveClaimMode = 'second' | 'correct' | 'remove'

export const carClaims = (reg: string) => call<CarClaim[]>('payment_inbox_car_claims', { p_reg: reg })

export const saveInboxClaim = (cardId: number, claimNo: string, mode: SaveClaimMode) =>
  call<InboxFile>('payment_inbox_save_claim', { p_repair_card_id: cardId, p_claim_no: claimNo, p_mode: mode })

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

export const disbursementCandidates = (eventId: number, search: string) =>
  call<InboxFile[]>('payment_inbox_disbursement_candidates', { p_event_id: eventId, p_search: search || null })

export const postInboxDisbursement = (
  eventId: number,
  fileId: number,
  /** insurerTotal: only for a file without a DO, all that the insurer pays for the car. */
  v: { main: number; gst: number; tds: number; date: string; reference: string; reason: string; insurerTotal: number | null },
) =>
  call<{ action_id: number }>('payment_inbox_post_disbursement', {
    p_event_id: eventId,
    p_repair_card_id: fileId,
    p_main: v.main,
    p_gst: v.gst,
    p_tds: v.tds,
    p_date: v.date,
    p_reference: v.reference || null,
    p_reason: v.reason || null,
    p_do_amount: v.insurerTotal,
  })

/** One payment on its own file, on other files and on hold, saved together. v: the own file's part. */
export const postInboxSplit = (
  eventId: number,
  fileId: number,
  v: { main: number; gst: number; tds: number; date: string; reference: string; reason: string; insurerTotal: number | null },
  split: { parts: { card_id: number; amount: number }[]; hold: number; writeOff: string; confirm: boolean },
) =>
  call<{ split_group: string }>('payment_inbox_post_split', {
    p_event_id: eventId,
    p_repair_card_id: fileId,
    p_main: v.main,
    p_gst: v.gst,
    p_tds: v.tds,
    p_date: v.date,
    p_reference: v.reference || null,
    p_reason: v.reason || null,
    p_do_amount: v.insurerTotal,
    p_parts: split.parts,
    p_hold: split.hold,
    p_write_off: split.writeOff || null,
    p_confirm: split.confirm,
  })

export const postHeldAmount = (actionId: number, fileId: number, amount: number, reason: string, confirm: boolean) =>
  call<{ action_id: number }>('payment_inbox_post_held', { p_action_id: actionId, p_repair_card_id: fileId, p_amount: amount, p_reason: reason, p_confirm: confirm })

export const listInboxSplits = (from: string, to: string) => call<SplitRow[]>('payment_inbox_list_splits', { p_from: from, p_to: to })

export const markInboxDisbursementOnFile = (eventId: number, note: string) =>
  call<null>('payment_inbox_disbursement_on_file', { p_event_id: eventId, p_note: note })

export const undoInboxDisbursement = (actionId: number, reason: string) =>
  call<null>('payment_inbox_undo_disbursement', { p_action_id: actionId, p_reason: reason })

export const listInboxEntries = (state: EntryState | 'all', method: 'upi' | 'card' | null, search: string, page: number, size: number) =>
  call<EntryList>('payment_inbox_list_entries', { ...paged(state, search, page, size), p_method: method })

/** Payments received that could be this desk entry. */
export const entryCandidates = (kind: FileKind, lineId: number, search: string) =>
  call<InboxPayment[]>('payment_inbox_entry_candidates', { p_kind: kind, p_line_id: lineId, p_search: search || null })

/** Desk entries that could be this payment. */
export const paymentEntries = (paymentId: string, search: string) =>
  call<InboxEntry[]>('payment_inbox_payment_entries', { p_payment_id: paymentId, p_search: search || null })

/** Matches a payment to a receipt already typed on the desk. Nothing new is posted. */
export const verifyInboxEntry = (paymentId: string, kind: FileKind, lineId: number, reason: string | null) =>
  call<{ link_id: number }>('payment_inbox_verify_entry', { p_payment_id: paymentId, p_kind: kind, p_line_id: lineId, p_reason: reason })

/** An insurer payment that matches a file without doubt. */
export interface ClearMatchItem {
  event_id: number
  /** post: put it on the file. balance: part of it is missing on the file. on_file: it is there, only close it. */
  what: 'post' | 'balance' | 'on_file'
  main: number
  gst: number
  tds: number
  paid_on: string | null
  utr: string | null
  /** false: the car and the insurer agree, the mail has another kind of claim no. */
  sure: boolean
  why: string
  insurer: string | null
  claim_no: string | null
  vehicle: string | null
}

export interface ClearMatchFile {
  card: InboxFile
  amount: number
  items: ClearMatchItem[]
}

export interface ClearMatchResult {
  posted: number
  on_file: number
  amount: number
  errors: { card_id: number; message: string }[]
}

export const listClearMatches = () => call<ClearMatchFile[]>('payment_inbox_clear_matches', {})

export const applyClearMatches = (cardIds: number[]) => call<ClearMatchResult>('payment_inbox_apply_clear_matches', { p_card_ids: cardIds })
