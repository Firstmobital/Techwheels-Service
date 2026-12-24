/**
 * bodyshop-invoice-mail — automatic "tax invoice, please send the DO" mail to the insurance company and the
 * surveyor (DBL-0295). Poked every 5 minutes by bodyshop_invoice_mail_tick when a car is due.
 *
 * Takes no input: bodyshop_invoice_mail_claim decides which cars and which addresses, so calling this can never
 * send anything else. verify_jwt = false (like bodyshop-notify). Every try is logged on the car.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { buildInvoiceEmail } from '../_shared/bodyshopMail/invoiceEmail.ts'
import { attachmentName, defaultPhotoPick, REINSPECTION_MAX_BYTES, REINSPECTION_MAX_PHOTOS } from '../_shared/bodyshopMail/reinspectionEmail.ts'

type StoredFile = {
  storage_bucket: string | null; storage_path: string | null; drive_url: string | null; drive_file_id: string | null; bytes: number | null
}
type Job = {
  /** One trial to a test address: marked in the subject, not logged on the car. */
  test?: boolean
  card_id: number; to: string[]; cc: string[]; reply_to: string | null
  reg_number: string | null; job_card_no: string | null; customer_name: string | null; insurance_company: string | null; claim_no: string | null
  invoice_number: string; invoice_date: string; invoice_amount: number
  invoice: StoredFile & { file_name: string | null }
  photos: (StoredFile & { when: 'before' | 'after'; id: number })[]
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const ref = (f: StoredFile, filename: string) => ({
  filename, storagePath: f.storage_path ?? '', bucket: f.storage_bucket ?? undefined, driveFileId: f.drive_file_id, driveUrl: f.drive_url,
})

function build(job: Job) {
  const reg = (job.reg_number ?? '').replace(/\s+/g, '').toUpperCase()
  const photos = job.photos.map((p) => ({ ...p, key: `${p.when}-${p.id}` }))
  const picked = defaultPhotoPick(photos, REINSPECTION_MAX_BYTES - (job.invoice.bytes ?? 2 * 1024 * 1024), REINSPECTION_MAX_PHOTOS)
  const files = [
    { kind: 'invoice' as const, bytes: job.invoice.bytes, ...ref(job.invoice, attachmentName(reg, 'invoice', null, job.invoice.file_name ?? job.invoice.storage_path, 'pdf')) },
    ...photos.filter((p) => picked.has(p.key))
      .map((p, i) => ({ kind: 'photo' as const, bytes: p.bytes, ...ref(p, attachmentName(reg, p.when, i + 1, p.storage_path, 'jpg')) })),
  ]
  const email = buildInvoiceEmail({
    regNumber: job.reg_number, jobCardNo: job.job_card_no, customerName: job.customer_name, insuranceCompany: job.insurance_company,
    claimNo: job.claim_no, invoiceNumber: job.invoice_number, invoiceDate: job.invoice_date, invoiceAmount: job.invoice_amount,
    doPending: true, senderName: null, senderPhone: null, note: null,
  }, files)
  return { files, email }
}

Deno.serve(async () => {
  const sb = createClient(SUPABASE_URL, SERVICE_KEY)
  const { data, error } = await sb.rpc('bodyshop_invoice_mail_claim', { p_limit: 3 })
  if (error) {
    console.error('claim failed:', error.message)
    return Response.json({ ok: false }, { status: 500 })
  }
  let sent = 0
  let failed = 0
  let testProblem: string | null = null
  for (const job of (data ?? []) as Job[]) {
    const { files, email } = build(job)
    if (job.test) email.subject = `[TEST] ${email.subject}`
    const cc = job.cc.filter((e) => !job.to.includes(e.toLowerCase()))
    let problem: string | null = null
    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/send-transactional-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_KEY}` },
        body: JSON.stringify({
          to: job.to, cc: cc.length ? cc : undefined, reply_to: job.reply_to ?? undefined,
          subject: email.subject, html: email.html, text: email.text, purpose: 'bodyshop_invoice_do',
          require_all_attachments: true, idempotency_key: job.test ? `test-${crypto.randomUUID()}` : `bodyshop-invoice-${job.card_id}`,
          attachments: files.map(({ kind: _kind, bytes: _bytes, ...f }) => f),
        }),
      })
      if (!res.ok) {
        const b = await res.json().catch(() => null) as { error?: string; details?: string; failed_attachments?: string[] } | null
        problem = [b?.error ?? `Email service answered ${res.status}.`, b?.failed_attachments?.join(', '), b?.details?.slice(0, 300)].filter(Boolean).join(' ')
      }
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e)
    }
    if (problem) failed++
    else sent++
    if (job.test) {
      testProblem = problem
      continue
    }
    const done = await sb.rpc('bodyshop_invoice_mail_finish', {
      p_card_id: job.card_id, p_to: job.to, p_cc: cc, p_subject: email.subject, p_body_text: email.text, p_error: problem,
      p_attachments: files.map((f) => ({ kind: f.kind, filename: f.filename, bucket: f.bucket ?? null, storage_path: f.storagePath || null, drive_file_id: f.driveFileId, bytes: f.bytes })),
    })
    // Not logged: the car stays 'sending' and is tried again after 15 minutes; the idempotency key stops a second mail.
    if (done.error) console.error('finish failed:', job.card_id, done.error.message)
  }
  return Response.json({ ok: true, sent, failed, ...(testProblem ? { test_problem: testProblem } : {}) })
})
