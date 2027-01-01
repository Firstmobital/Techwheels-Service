/**
 * bodyshop-recovery-worker — sends queued insurance payment reminders, one mail per case, and reads the replies (DBL-0396).
 * Called by pg_cron without input. It only sends what bodyshop_recovery_bulk_queue() put in the queue for a signed-in user.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { mailer } from '../bodyshop-claim-intimation/smtp.ts'
import { fileBytes } from '../bodyshop-claim-intimation/files.ts'
import { buildRecoveryFollowUpEmail } from '../_shared/bodyshopMail/recoveryFollowUp.ts'
import { bounced, cleanReply, filesToRead, mailText, REPLY_SYSTEM, type ReplyJob } from './reply.ts'

const FROM = 'bodyshop.techwheels@gmail.com'
const MODEL = 'gpt-5.4'
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })

type MailJob = {
  id: number; reg_number: string | null; insurance_company: string | null; policy_number: string | null; claim_number: string | null
  invoice_number: string | null; invoice_date: string | null; insurance_receivable: number | null; amount_received: number | null
  outstanding: number; ageing_days: number | null; to_emails: string[]; cc_emails: string[]; thread_message_id: string | null
  invoice_document: Record<string, string | null> | null
}

const inr = (v: number | null) => (v == null ? null : `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const date = (iso: string | null) =>
  iso ? new Date(`${iso}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : null

async function rpc(name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await sb.rpc(name, args)
  if (error) throw new Error(`${name}: ${error.message}`)
  return data
}

async function sendMails(): Promise<number> {
  const jobs = ((await rpc('bodyshop_recovery_bulk_take')) ?? []) as MailJob[]
  if (!jobs.length) return 0
  const password = (Deno.env.get('GMAIL_APP_PASSWORD_BODYSHOP') ?? '').replace(/\s+/g, '')
  const gmail = mailer(FROM, password)
  const problem = password ? await gmail.check() : `The mailbox ${FROM} is not connected for sending.`
  if (problem) {
    for (const j of jobs) await rpc('bodyshop_recovery_bulk_finish', { p_id: j.id, p_status: 'retry', p_error: problem })
    return 0
  }
  for (const j of jobs) {
    let handedOver = false
    try {
      const mail = buildRecoveryFollowUpEmail({
        reg_number: j.reg_number, insurance_company: j.insurance_company, policy_number: j.policy_number, claim_number: j.claim_number,
        invoice_number: j.invoice_number, invoice_date_display: date(j.invoice_date), insurance_receivable_display: inr(j.insurance_receivable),
        amount_received_display: inr(j.amount_received), outstanding_display: inr(j.outstanding), ageing_days: j.ageing_days,
      })
      const attachments: { filename: string; content: Uint8Array; contentType: string }[] = []
      const log: Record<string, unknown>[] = []
      if (j.invoice_document) {
        const filename = String(j.invoice_document.file_name ?? 'invoice.pdf').replace(/[^\w.\-]+/g, '_')
        try {
          const content = await fileBytes(sb, { ...j.invoice_document, content_type: 'application/pdf' } as Parameters<typeof fileBytes>[1])
          attachments.push({ filename, content, contentType: 'application/pdf' })
          log.push({ kind: 'invoice', filename, bytes: content.length })
        } catch (e) {
          log.push({ kind: 'invoice', filename, missing: why(e) }) // the reminder is complete without the copy
        }
      }
      const thread = j.thread_message_id ? (j.thread_message_id.includes('<') ? j.thread_message_id : `<${j.thread_message_id}>`) : null
      const cc = j.cc_emails.filter((e) => !j.to_emails.includes(e))
      handedOver = true
      const r = await gmail.send({ to: j.to_emails, cc, ...mail, attachments, inReplyTo: thread, references: thread })
      await rpc('bodyshop_recovery_bulk_finish', {
        p_id: j.id, p_status: r.status, p_error: r.status === 'sent' ? null : r.error,
        p_mail: { to: j.to_emails, cc, subject: mail.subject, text: mail.text, attachments: log, in_reply_to: thread, message_id: r.status === 'sent' ? r.messageId : null },
      })
    } catch (e) {
      console.error('recovery mail', j.id, why(e))
      // After hand-over the row stays "sending"; the database then marks it unsure and never sends it again.
      if (!handedOver) await rpc('bodyshop_recovery_bulk_finish', { p_id: j.id, p_status: 'retry', p_error: why(e) }).catch(() => undefined)
    }
  }
  return jobs.length
}

async function readReply(j: ReplyJob) {
  const bounce = bounced(j)
  if (bounce) return bounce
  const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const key = String(cfg?.openai_api_key ?? '').trim()
  if (!key) throw new Error('AI key is not set (Settings → WA Agent).')
  const parts = (await Promise.all(filesToRead(j).map(async (f) => {
    const { data } = await sb.storage.from(f.bucket).download(f.path)
    if (!data) return null
    const url = `data:${f.type};base64,${encodeBase64(new Uint8Array(await data.arrayBuffer()))}`
    return f.type?.startsWith('application/pdf') ? { type: 'file', file: { filename: f.name || 'document.pdf', file_data: url } } : { type: 'image_url', image_url: { url, detail: 'high' } }
  }))).filter(Boolean)
  const mail = `From: ${j.from_name ?? ''} <${j.from_address ?? ''}>\nSubject: ${j.subject ?? ''}\nReceived: ${j.received_at ?? ''}\n` +
    `Our claim: ${j.claim_no ?? ''}\nOur vehicle: ${j.reg_number ?? ''}\nOur invoice: ${j.invoice_no ?? ''}\n\n${mailText(j)}`
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: MODEL, max_completion_tokens: 4000, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: REPLY_SYSTEM }, { role: 'user', content: [{ type: 'text', text: mail }, ...parts] }],
    }),
  })
  if (!res.ok) {
    console.error('OpenAI', res.status, (await res.text()).slice(0, 300))
    throw new Error(`AI service error ${res.status}`)
  }
  return cleanReply(JSON.parse((await res.json())?.choices?.[0]?.message?.content || '{}'), j)
}

async function readReplies(): Promise<number> {
  const jobs = ((await rpc('bodyshop_recovery_reply_take')) ?? []) as ReplyJob[]
  const done = await Promise.all(jobs.map(async (j) => {
    let found: unknown = {}
    let problem: string | null = null
    try {
      found = await readReply(j)
    } catch (e) {
      problem = why(e)
      console.error('recovery reply', j.id, problem)
    }
    return { p_id: j.id, p_found: found, p_error: problem }
  }))
  // One after the other: two mails can name the same payment. One must not stop the others.
  let failed: unknown = null
  for (const d of done) await rpc('bodyshop_recovery_reply_finish', d).catch((e) => { failed = e })
  if (failed) throw failed
  return jobs.length
}

Deno.serve(async () => {
  // One must not stop the other.
  const [sent, read] = await Promise.allSettled([sendMails(), readReplies()])
  for (const x of [sent, read]) if (x.status === 'rejected') console.error('bodyshop-recovery-worker', why(x.reason))
  const ok = sent.status === 'fulfilled' && read.status === 'fulfilled'
  return Response.json({ ok }, { status: ok ? 200 : 500 })
})
