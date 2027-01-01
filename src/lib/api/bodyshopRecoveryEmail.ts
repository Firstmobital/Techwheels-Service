import { getSupabaseBaseUrl } from '../env'
import { getCachedSession } from '../session'
import { supabase } from '../supabase'

export type RecoveryEmailSuggested = { email: string; source: string }

export type RecoveryEmailHistoryRow = {
  id: number
  status: 'sent' | 'failed'
  to_emails: string[]
  cc_emails: string[]
  subject: string
  body_text: string | null
  attachments: unknown
  error: string | null
  sent_by: string | null
  created_at: string
  gmail_message_id: string | null
}

export type RecoveryEmailComposePack = {
  ok: boolean
  error?: string
  from?: string
  particulars?: Record<string, unknown>
  suggested_recipients?: RecoveryEmailSuggested[]
  history?: RecoveryEmailHistoryRow[]
  sent_count?: number
  last_sent_at?: string | null
  thread_message_id?: string | null
  seen_last_sent?: string | null
  invoice_document?: Record<string, unknown> | null
  attach_invoice_default?: boolean
}

export type RecoveryEmailSummary = {
  repair_card_id: number
  sent_count: number
  last_sent_at: string | null
}

export async function fetchRecoveryEmailCompose(cardId: number): Promise<RecoveryEmailComposePack> {
  const session = (await getCachedSession()).data.session
  if (!session?.access_token) return { ok: false, error: 'Session expired — please log in again.' }
  const res = await fetch(`${getSupabaseBaseUrl()}/functions/v1/bodyshop-recovery-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action: 'compose', card_id: cardId }),
  })
  const body = (await res.json().catch(() => null)) as RecoveryEmailComposePack | null
  if (!res.ok) return { ok: false, error: body?.error ?? `Email service answered ${res.status}.` }
  return body ?? { ok: false, error: 'Empty response from email service.' }
}

export async function sendRecoveryFollowUpEmail(input: {
  cardId: number
  to: string[]
  cc: string[]
  subject: string
  html: string
  text: string
  previewText: string
  seenLastSent: string | null
  attachInvoice: boolean
}): Promise<{ ok: true; warning?: string } | { ok: false; error: string }> {
  const session = (await getCachedSession()).data.session
  if (!session?.access_token) return { ok: false, error: 'Session expired — please log in again.' }
  const res = await fetch(`${getSupabaseBaseUrl()}/functions/v1/bodyshop-recovery-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({
      action: 'send',
      card_id: input.cardId,
      to: input.to,
      cc: input.cc,
      subject: input.subject,
      html: input.html,
      text: input.text,
      preview_text: input.previewText,
      seen_last_sent: input.seenLastSent,
      attach_invoice: input.attachInvoice,
    }),
  })
  const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; warning?: string } | null
  if (!res.ok || !body?.ok) {
    return { ok: false, error: body?.error ?? `Email service answered ${res.status}.` }
  }
  return { ok: true, warning: body?.warning }
}

export async function listRecoveryEmailSummaries(cardIds: number[]): Promise<Map<number, RecoveryEmailSummary>> {
  const out = new Map<number, RecoveryEmailSummary>()
  if (cardIds.length === 0) return out
  const { data, error } = await supabase.rpc('bodyshop_recovery_email_summaries', { p_card_ids: cardIds })
  if (error) {
    if (/bodyshop_recovery_email_summaries|does not exist/i.test(error.message)) return out
    throw new Error(error.message)
  }
  for (const row of (data ?? []) as RecoveryEmailSummary[]) {
    out.set(row.repair_card_id, row)
  }
  return out
}

// ── One mail per overdue case to all insurers, and their replies (DBL-0396) ──

export type RecoveryBulkRow = {
  repair_card_id: number
  job_card_no: string | null
  reg_number: string | null
  insurance_company: string | null
  claim_number: string | null
  outstanding: number
  ageing_days: number | null
  to_emails: string[]
  cc_emails: string[]
  surveyor_name: string | null
  /** Why no mail goes for this case; null: it goes. */
  skip: string | null
}

export type RecoveryBulkStatus = {
  waiting: number
  sent: number
  left_today: number
  problems: { repair_card_id: number; job_card_no: string | null; status: 'failed' | 'unsure' | 'skipped'; note: string | null }[]
}

export type RecoveryReply = {
  id: number
  repair_card_id: number
  job_card_no: string | null
  reg_number: string | null
  from_name: string | null
  from_address: string | null
  subject: string | null
  received_at: string | null
  status: 'waiting' | 'done' | 'failed'
  outcome: 'paid' | 'in_process' | 'needs_documents' | 'rejected' | 'wrong_address' | 'bounced' | 'acknowledged' | 'other' | null
  summary: string | null
  needs: string[]
  /** The newest part of the mail, without the mails quoted below it. */
  excerpt: string | null
  can_reply: boolean
  reply_cc: string[]
  has_invoice: boolean
  answered_at: string | null
  in_payment_inbox: boolean
  attention: string | null
  handled_at: string | null
  mail_url: string | null
}

export const RECOVERY_REPLY_LABELS: Record<NonNullable<RecoveryReply['outcome']>, string> = {
  paid: 'Paid',
  in_process: 'In process',
  needs_documents: 'Asks for something',
  rejected: 'Refused / disputed',
  wrong_address: 'Wrong address',
  bounced: 'Not delivered',
  acknowledged: 'Auto reply',
  other: 'Other',
}

async function bulkRpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw new Error(error.message)
  return data as T
}

export const previewRecoveryBulk = (cardIds: number[], minDays: number) =>
  bulkRpc<RecoveryBulkRow[]>('bodyshop_recovery_bulk_preview', { p_card_ids: cardIds, p_min_days: minDays })

export const queueRecoveryBulk = (cardIds: number[], minDays: number) =>
  bulkRpc<{ queued: number }>('bodyshop_recovery_bulk_queue', { p_card_ids: cardIds, p_min_days: minDays })

export const stopRecoveryBulk = () => bulkRpc<number>('bodyshop_recovery_bulk_cancel')

export const fetchRecoveryBulkStatus = () => bulkRpc<RecoveryBulkStatus>('bodyshop_recovery_bulk_status')

export const listRecoveryReplies = (cardIds?: number[]) =>
  bulkRpc<RecoveryReply[]>('bodyshop_recovery_replies_list', { p_card_ids: cardIds ?? null })

/** A person still has to look at it. */
export const replyIsOpen = (r: RecoveryReply) => Boolean(r.attention && !r.handled_at)

/** Answers the insurer's mail in the same conversation. */
export async function answerRecoveryReply(input: {
  replyId: number
  cardId: number
  text: string
  attachInvoice: boolean
}): Promise<{ ok: true; warning?: string } | { ok: false; error: string }> {
  try {
    const session = (await getCachedSession()).data.session
    if (!session?.access_token) return { ok: false, error: 'Session expired — please log in again.' }
    const res = await fetch(`${getSupabaseBaseUrl()}/functions/v1/bodyshop-recovery-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({
        action: 'reply',
        card_id: input.cardId,
        reply_id: input.replyId,
        text: input.text,
        attach_invoice: input.attachInvoice,
      }),
    })
    const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; warning?: string } | null
    if (!res.ok || !body?.ok) return { ok: false, error: body?.error ?? `Email service answered ${res.status}.` }
    return { ok: true, warning: body.warning }
  } catch {
    return { ok: false, error: 'No answer from the email service. Check the Sent folder before sending again.' }
  }
}

export const markRecoveryReplyHandled = (id: number) => bulkRpc<null>('bodyshop_recovery_reply_handled', { p_id: id })
