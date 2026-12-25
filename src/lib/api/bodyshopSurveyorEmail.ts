// Invoice copy (step 7) and the "car ready for re-inspection" email to the surveyor (step 6). DBL-0209, DBL-0269.
// The email goes out through the existing send-transactional-email function (Resend); every attempt is
// logged with bodyshop_log_surveyor_email; a sent re-inspection mail also ticks the step 6 item.
// Kind 'invoice_do' is the invoice / DO request mail to the insurance company and the surveyor (DBL-0295).
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { getSupabaseBaseUrl } from '../env'
import { getCachedSession } from '../session'
import {
  extractGoogleDriveFileId,
  fetchAllFloorWorkPhotosForJobCards,
  resolveRoleLogPhotoPreviewUrl,
} from './bodyshopFloorRoleWorkLog'
import type { CardDocumentRow, IntakePhotoRow } from './bodyshopCarDetail'
import { BODYSHOP_FLOOR_WORK_ROLE_LABELS, type BodyshopFloorWorkLogRole } from '../bodyshopFloorWork/roles'
import { photoThumbUrls } from './bodyshopCarDetail'
import type { AttachmentKind } from '../bodyshopSteps'

export const INVOICE_DOC_KEY = 'doc_invoice'
export const ESTIMATE_DOC_KEY = 'doc_estimate'

/** 'claim_intimation' (DBL-0302) is only read here: the edge function bodyshop-claim-intimation sends and logs it. */
export type SurveyorEmailKind = 'reinspection' | 'invoice_do' | 'claim_intimation'

export type SurveyorEmailRow = {
  id: number
  status: 'sent' | 'failed'
  to_emails: string[]
  cc_emails: string[]
  subject: string
  attachments: { kind: AttachmentKind; filename: string }[]
  error: string | null
  sent_by: string | null
  created_at: string
}

export type SurveyorEmailSuggestion = {
  email: string | null
  /** 'card': the address saved on the car (DBL-0300) */
  source: 'card' | 'surveyor_list' | 'last_used' | 'none'
}

/** One photo the user can attach. Files may live in storage or (after the Drive sync) only on Drive. */
export type EmailPhoto = {
  key: string
  when: 'before' | 'after'
  label: string
  takenAt: string | null
  bytes: number | null
  bucket: string | null
  storagePath: string | null
  driveFileId: string | null
  thumb: string | null
}

export type AttachmentRef = {
  filename: string
  storagePath: string
  bucket?: string
  driveFileId?: string | null
  driveUrl?: string | null
}

function isMissing(error: { message?: string; code?: string } | null): boolean {
  return Boolean(error && (error.code === '42P01' || error.code === 'PGRST205' || error.code === 'PGRST202'
    || /does not exist|could not find/i.test(error.message ?? '')))
}

export async function listSurveyorEmails(cardId: number, kind: SurveyorEmailKind = 'reinspection'): Promise<SurveyorEmailRow[]> {
  const { data, error } = await supabase.from('bodyshop_surveyor_emails')
    .select('id, status, to_emails, cc_emails, subject, attachments, error, sent_by, created_at')
    .eq('repair_card_id', cardId).eq('kind', kind).order('created_at', { ascending: false }).limit(20)
  if (error) {
    if (isMissing(error)) return []
    throw new Error(error.message)
  }
  return (data ?? []) as SurveyorEmailRow[]
}

export async function getSurveyorEmailSuggestion(cardId: number): Promise<SurveyorEmailSuggestion> {
  const { data, error } = await supabase.rpc('bodyshop_surveyor_email_suggestion', { p_card_id: cardId })
  if (error) return { email: null, source: 'none' }
  const row = (Array.isArray(data) ? data[0] : data) as SurveyorEmailSuggestion | undefined
  return row ?? { email: null, source: 'none' }
}

/** Upload (or replace) the invoice copy as the card's doc_invoice document. */
export async function uploadInvoiceCopy(card: { id: number; reception_entry_id: number | null; reg_number: string | null }, file: File): Promise<void> {
  const { data: dealer } = await supabase.rpc('my_dealer_code')
  const dealerCode = String(dealer ?? '').trim().toUpperCase() || 'TATA_DEFAULT'
  const safeName = (file.name || 'invoice').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
  const path = `${dealerCode}/service-advisor-bodyshop-docs/${card.id}/${INVOICE_DOC_KEY}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`
  const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' })
  if (up.error) throw new Error(`Upload failed: ${up.error.message}`)
  const { error } = await supabase.from('bodyshop_repair_card_documents').upsert({
    repair_card_id: card.id,
    reception_entry_id: card.reception_entry_id,
    reg_number: card.reg_number,
    doc_key: INVOICE_DOC_KEY,
    storage_bucket: AUTODOC_BUCKET,
    storage_path: path,
    file_name: file.name,
    content_type: file.type || null,
    file_size_bytes: file.size,
    uploaded_at: new Date().toISOString(),
    drive_url: null,
    drive_file_id: null,
  }, { onConflict: 'repair_card_id,doc_key' })
  if (error) {
    throw new Error(/doc_key_check/i.test(error.message)
      ? 'The invoice copy needs the latest database update (DBL-0209).'
      : error.message)
  }
}

export function invoiceDocument(docs: CardDocumentRow[]): CardDocumentRow | null {
  return docs.find((d) => d.doc_key === INVOICE_DOC_KEY) ?? null
}

/** The estimate PDF/photo uploaded in step 2, if it has a file we can attach. */
export function estimateDocument(docs: CardDocumentRow[]): CardDocumentRow | null {
  return docs.find((d) => d.doc_key === ESTIMATE_DOC_KEY && Boolean(d.storage_path || d.drive_file_id || d.drive_url)) ?? null
}


/** Photos to choose from: after repair (floor work updates) first, then the photos taken at receiving. */
export async function listEmailPhotos(card: { job_card_no: string | null }, intake: IntakePhotoRow[]): Promise<EmailPhoto[]> {
  const out: EmailPhoto[] = []
  if (card.job_card_no) {
    const res = await fetchAllFloorWorkPhotosForJobCards([card.job_card_no])
    const rows = res.data ?? []
    const thumbs = await Promise.all(rows.map((p) => resolveRoleLogPhotoPreviewUrl(p).catch(() => null)))
    rows.forEach((p, i) => {
      out.push({
        key: `floor-${p.id}`,
        when: 'after',
        label: [BODYSHOP_FLOOR_WORK_ROLE_LABELS[p.log_floor_role as BodyshopFloorWorkLogRole] ?? String(p.log_floor_role ?? 'Floor'),
          p.log_employee_name ?? p.log_employee_code ?? ''].filter(Boolean).join(' · '),
        takenAt: p.created_at ?? p.log_update_date ?? null,
        bytes: p.file_size_bytes ?? null,
        bucket: p.storage_bucket ?? null,
        storagePath: p.storage_path ?? null,
        driveFileId: extractGoogleDriveFileId(p.drive_file_id) || extractGoogleDriveFileId(p.drive_url),
        thumb: thumbs[i],
      })
    })
    out.reverse()   // newest after-repair photos first
  }
  const intakeThumbs = await photoThumbUrls(intake).catch(() => new Map<number, string>())
  for (const p of intake) {
    const driveFileId = extractGoogleDriveFileId(p.drive_file_id) || extractGoogleDriveFileId(p.drive_url)
    out.push({
      key: `intake-${p.id}`,
      when: 'before',
      label: 'At receiving',
      takenAt: p.uploaded_at,
      bytes: p.file_size_bytes ?? null,
      bucket: p.storage_bucket,
      storagePath: p.storage_path,
      driveFileId,
      thumb: intakeThumbs.get(p.id) ?? (driveFileId ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveFileId)}&sz=w400` : null),
    })
  }
  return out
}

export type InvoiceMailDefaults = { ok: boolean; error?: string; insurer_email?: string | null; cc?: string[]; reply_to?: string | null }

/** Insurer address, CC and reply-to for the invoice mail; ok = false when this user may not send for the car. */
export async function getInvoiceMailDefaults(cardId: number): Promise<InvoiceMailDefaults> {
  const { data, error } = await supabase.rpc('bodyshop_invoice_mail_defaults', { p_card_id: cardId })
  if (error) return { ok: false, error: isMissing(error) ? 'This mail needs the latest database update (DBL-0295).' : error.message }
  return data as InvoiceMailDefaults
}

/** Take the car before sending by hand, so the automatic mail cannot go out as well. Returns the reason when it may not be sent. */
export async function reserveInvoiceMail(cardId: number, seenSentAt: string | null): Promise<string | null> {
  const { data, error } = await supabase.rpc('bodyshop_invoice_mail_reserve', { p_card_id: cardId, p_seen_sent: seenSentAt })
  if (error) return error.message
  const r = data as { ok?: boolean; error?: string } | null
  return r?.ok ? null : r?.error ?? 'Could not prepare the mail. Nothing was sent.'
}

/** note = why the automatic mail has not gone. */
export type InvoiceMailState = { invoiceNumber: string | null; doAmount: number | null; sentAt: string | null; note: string | null }

/** Tracker board: invoice, DO and the last sent invoice mail of these cars. */
export async function listInvoiceMailStates(cardIds: number[]): Promise<Map<number, InvoiceMailState>> {
  const out = new Map<number, InvoiceMailState>()
  for (let i = 0; i < cardIds.length; i += 150) {
    const ids = cardIds.slice(i, i + 150)
    const [settlements, mails, auto] = await Promise.all([
      supabase.from('bodyshop_settlements').select('repair_card_id, invoice_number, do_amount')
        .in('repair_card_id', ids).order('updated_at', { ascending: true, nullsFirst: true }),
      supabase.from('bodyshop_surveyor_emails').select('repair_card_id, created_at')
        .in('repair_card_id', ids).eq('kind', 'invoice_do').eq('status', 'sent').order('created_at', { ascending: true }),
      supabase.from('bodyshop_invoice_mail_auto').select('repair_card_id, note').in('repair_card_id', ids).in('status', ['waiting', 'failed']),
    ])
    if (settlements.error) throw new Error(settlements.error.message)
    if (mails.error) throw new Error(mails.error.message)
    if (auto.error) throw new Error(auto.error.message)
    const notes = new Map((auto.data ?? []).map((a) => [a.repair_card_id as number, a.note as string | null]))
    // oldest first: the latest row of a car wins
    for (const s of settlements.data ?? []) out.set(s.repair_card_id, { invoiceNumber: s.invoice_number, doAmount: s.do_amount, sentAt: null, note: notes.get(s.repair_card_id) ?? null })
    for (const m of mails.data ?? []) {
      out.set(m.repair_card_id, { ...(out.get(m.repair_card_id) ?? { invoiceNumber: null, doAmount: null, note: null }), sentAt: m.created_at })
    }
  }
  return out
}

/** Extra file for one mail (e.g. the labour assessment sheet). Kept in storage and in the mail log, not in Documents. */
export async function uploadMailFile(cardId: number, file: File): Promise<{ bucket: string; storagePath: string }> {
  const { data: dealer } = await supabase.rpc('my_dealer_code')
  const dealerCode = String(dealer ?? '').trim().toUpperCase() || 'TATA_DEFAULT'
  const safeName = (file.name || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
  const path = `${dealerCode}/service-advisor-bodyshop-docs/${cardId}/mail_files/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`
  const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' })
  if (up.error) throw new Error(`Upload failed: ${up.error.message}`)
  return { bucket: AUTODOC_BUCKET, storagePath: path }
}

export type SendResult = { ok: true } | { ok: false; error: string; failedAttachments?: string[] }

/**
 * Send through send-transactional-email (all attachments or nothing), then log the attempt.
 * A failed send is logged too, so the car screen shows what went wrong.
 */
export async function sendSurveyorEmail(input: {
  kind: Exclude<SurveyorEmailKind, 'claim_intimation'>
  cardId: number
  to: string[]
  cc: string[]
  replyTo: string | null
  subject: string
  html: string
  text: string
  attachments: (AttachmentRef & { kind: AttachmentKind; bytes: number | null })[]
}): Promise<SendResult> {
  const session = (await getCachedSession()).data.session
  if (!session?.access_token) return { ok: false, error: 'Session expired — please log in again.' }

  let error: string | null = null
  let failedAttachments: string[] | undefined
  try {
    const res = await fetch(`${getSupabaseBaseUrl()}/functions/v1/send-transactional-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({
        to: input.to,
        cc: input.cc.length ? input.cc : undefined,
        reply_to: input.replyTo ?? undefined,
        subject: input.subject,
        html: input.html,
        text: input.text,
        purpose: input.kind === 'invoice_do' ? 'bodyshop_invoice_do' : 'bodyshop_reinspection',
        require_all_attachments: true,
        attachments: input.attachments.map(({ filename, storagePath, bucket, driveFileId, driveUrl }) => ({ filename, storagePath, bucket, driveFileId, driveUrl })),
      }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: string; details?: string; failed_attachments?: string[] } | null
      failedAttachments = body?.failed_attachments
      error = body?.error
        ? `${body.error}${failedAttachments?.length ? ` (${failedAttachments.join(', ')})` : ''}${body.details ? ` ${String(body.details).slice(0, 300)}` : ''}`
        : `Email service answered ${res.status}.`
    }
  } catch (e) {
    error = e instanceof Error ? e.message : 'Could not reach the email service.'
  }

  const { data, error: logErr } = await supabase.rpc('bodyshop_log_surveyor_email', {
    p_card_id: input.cardId,
    p_status: error ? 'failed' : 'sent',
    p_to: input.to,
    p_cc: input.cc,
    p_subject: input.subject,
    p_body_text: input.text,
    p_attachments: input.attachments.map((a) => ({
      kind: a.kind, filename: a.filename, bucket: a.bucket ?? null, storage_path: a.storagePath || null,
      drive_file_id: a.driveFileId ?? null, bytes: a.bytes,
    })),
    p_error: error,
    ...(input.kind === 'reinspection' ? {} : { p_kind: input.kind }),
  })
  if (error) return { ok: false, error, failedAttachments }
  const r = data as { ok?: boolean; error?: string } | null
  if (logErr || !r?.ok) {
    return { ok: false, error: `The email was sent, but saving it on the car failed: ${logErr?.message ?? r?.error ?? 'unknown error'}.${input.kind === 'reinspection' ? ' Tick "Re-inspection email sent" by hand.' : ' Do not send it again.'}` }
  }
  return { ok: true }
}
