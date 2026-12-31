/**
 * bodyshop-recovery-email — insurance payment recovery follow-up from bodyshop.techwheels@gmail.com (DBL-0342).
 * { action: 'reply', card_id, reply_id, text, attach_invoice } answers an insurer's mail in its conversation (DBL-0396).
 * { action: 'send', card_id, to, cc, subject, html, text, preview_text, seen_last_sent, attach_invoice, confirm }
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { mailer } from '../bodyshop-claim-intimation/smtp.ts'
import { fileBytes } from '../bodyshop-claim-intimation/files.ts'

const URL_ = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const FROM = 'bodyshop.techwheels@gmail.com'
const MAILBOX_SECRET = 'GMAIL_APP_PASSWORD_BODYSHOP'

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...cors, 'Cache-Control': 'no-store' } })
const refuse = (error: string, more: Record<string, unknown> = {}) => json({ ok: false, error, ...more })
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

function normEmails(xs: unknown): string[] {
  const raw = Array.isArray(xs) ? xs : []
  const out = new Set<string>()
  for (const x of raw) {
    const e = String(x ?? '').trim().toLowerCase()
    if (e) out.add(e)
  }
  return [...out]
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '')
    const sb = createClient(URL_, SERVICE, { auth: { persistSession: false } })
    const { data: who } = await sb.auth.getUser(token)
    if (!who.user) return json({ ok: false, error: 'Session expired. Please log in again.' }, 401)
    const user = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    })
    const cardId = Number(body.card_id)
    if (!Number.isInteger(cardId) || cardId <= 0) return json({ ok: false, error: 'card_id is required' }, 400)

  if (body.action === 'compose') {
    const { data, error } = await user.rpc('bodyshop_recovery_email_get', { p_card_id: cardId })
    if (error) return refuse(error.message)
    if (!data?.ok) return refuse(String(data?.error ?? 'Not allowed.'))
    return json({ ok: true, ...data })
  }

  if (body.action !== 'send' && body.action !== 'reply') return refuse('Unknown action')

  let answered: { message_id: string | null; references: string | null } | null = null
  if (body.action === 'reply') {
    const { data: ctx, error } = await user.rpc('bodyshop_recovery_reply_context', { p_id: Number(body.reply_id) })
    if (error) return refuse(error.message)
    if (ctx?.repair_card_id !== cardId) return refuse('This mail belongs to another case.')
    const words = String(body.text ?? '').trim()
    if (!words) return refuse('Write a reply first.')
    const signed = `${words}\n\nRegards,\nAccounts & Bodyshop Team\nTechwheels`
    answered = { message_id: ctx.message_id, references: ctx.references }
    body.to = ctx.to
    body.cc = ctx.cc
    body.subject = ctx.subject
    body.text = signed
    body.preview_text = ''
    body.html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;">${
      signed.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br/>')
    }</div>`
    body.seen_last_sent = ctx.last_sent_at
  }

  const { data: pack, error: getErr } = await user.rpc('bodyshop_recovery_email_get', { p_card_id: cardId })
  if (getErr) return refuse(getErr.message)
  if (!pack?.ok) return refuse(String(pack?.error ?? 'Not allowed.'))

  const to = normEmails(body.to)
  const cc = normEmails(body.cc).filter((e) => !to.includes(e))
  const subject = String(body.subject ?? '').trim()
  const html = String(body.html ?? '').trim()
  const text = String(body.text ?? '').trim()
  const previewText = String(body.preview_text ?? '')
  if (to.length === 0) return refuse('Enter at least one To address.')
  if (!subject || !html || !text) return refuse('Subject and body are required.')
  if (previewText && previewText !== text) {
    return refuse('The email body changed since you opened compose. Close and open again.')
  }

  const password = (Deno.env.get(MAILBOX_SECRET) ?? '').replace(/\s+/g, '')
  if (!password) return refuse(`The mailbox ${FROM} is not connected for sending.`)

  const { data: start, error: startErr } = await user.rpc('bodyshop_recovery_email_start', {
    p_card_id: cardId,
    p_seen_last_sent: body.seen_last_sent ?? null,
    p_preview_hash: null,
  })
  if (startErr) return refuse(startErr.message)
  if (!start?.ok) return refuse(String(start?.error ?? 'Could not prepare send.'))

  const threadId = answered ? answered.message_id : (start.thread_message_id ?? pack.thread_message_id) as string | null
  const inReplyTo = threadId ? (threadId.includes('<') ? threadId : `<${threadId}>`) : null

  const attachments: { filename: string; content: Uint8Array; contentType?: string }[] = []
  const attachLog: Record<string, unknown>[] = []
  if (body.attach_invoice === true && pack.invoice_document && pack.invoice_document !== null) {
    const doc = pack.invoice_document as Record<string, unknown>
    try {
      const bytes = await fileBytes(sb, {
        storage_bucket: doc.storage_bucket == null ? null : String(doc.storage_bucket),
        storage_path: doc.storage_path == null ? null : String(doc.storage_path),
        drive_file_id: doc.drive_file_id == null ? null : String(doc.drive_file_id),
        drive_url: doc.drive_url == null ? null : String(doc.drive_url),
        file_name: doc.file_name == null ? null : String(doc.file_name),
        content_type: 'application/pdf',
        bytes: null,
      })
      const name = String(doc.file_name ?? 'invoice.pdf').replace(/[^\w.\-]+/g, '_')
      attachments.push({ filename: name, content: bytes, contentType: 'application/pdf' })
      attachLog.push({ kind: 'invoice', filename: name, bytes: bytes.length })
    } catch (e) {
      await sb.rpc('bodyshop_recovery_email_finish', {
        p_card_id: cardId,
        p_user: who.user.id,
        p_status: 'failed',
        p_to: to,
        p_cc: cc,
        p_subject: subject,
        p_body_text: text,
        p_body_html: html,
        p_attachments: attachLog,
        p_error: `Invoice attachment could not be loaded: ${why(e)}`,
        p_message_id: null,
        p_in_reply_to: inReplyTo,
      })
      return refuse(`Invoice attachment could not be loaded: ${why(e)}`)
    }
  }

  const gmail = mailer(FROM, password)
  const login = await gmail.check()
  if (login) {
    await sb.rpc('bodyshop_recovery_email_finish', {
      p_card_id: cardId,
      p_user: who.user.id,
      p_status: 'failed',
      p_to: to,
      p_cc: cc,
      p_subject: subject,
      p_body_text: text,
      p_body_html: html,
      p_attachments: attachLog,
      p_error: login,
      p_message_id: null,
      p_in_reply_to: inReplyTo,
    })
    return refuse(login)
  }

  const r = await gmail.send({
    to,
    cc,
    subject,
    html,
    text,
    attachments,
    inReplyTo,
    references: answered?.references ?? inReplyTo,
  })

  const status = r.status === 'sent' ? 'sent' : r.status === 'unsure' ? 'unsure' : 'failed'
  const { error: finishErr } = await sb.rpc('bodyshop_recovery_email_finish', {
    p_card_id: cardId,
    p_user: who.user.id,
    p_status: status,
    p_to: to,
    p_cc: cc,
    p_subject: subject,
    p_body_text: text,
    p_body_html: html,
    p_attachments: attachLog,
    p_error: r.status === 'sent' ? null : r.error,
    p_message_id: r.status === 'sent' ? r.messageId : null,
    p_in_reply_to: inReplyTo,
  })

  if (r.status === 'unsure') {
    return refuse(
      `${r.error} Check the Sent folder in bodyshop.techwheels@gmail.com before sending again.`,
    )
  }
  if (r.status !== 'sent') return refuse(r.error)
  if (answered) await user.rpc('bodyshop_recovery_reply_answered', { p_id: Number(body.reply_id) })
  if (finishErr) {
    return json({
      ok: true,
      warning:
        'The email was sent, but saving it on the case failed. Do not send again until history is checked.',
    })
  }
  return json({ ok: true })
  } catch (e) {
    console.error('bodyshop-recovery-email', why(e))
    return refuse(why(e))
  }
})