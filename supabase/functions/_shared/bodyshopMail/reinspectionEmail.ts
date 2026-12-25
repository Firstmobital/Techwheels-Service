/**
 * "Car ready for re-inspection" email to the insurance surveyor (step 6, DBL-0209; before the invoice since DBL-0269).
 * Goes with the estimate and photos; the invoice copy and invoice facts only when an invoice already exists.
 * Pure module, no imports: builds the subject / HTML / text and checks the attachment limits.
 * Sent through the existing send-transactional-email function (Resend).
 */

export type ReinspectionFacts = {
  regNumber: string | null
  jobCardNo: string | null
  customerName: string | null
  insuranceCompany: string | null
  claimNo: string | null
  surveyorName: string | null
  surveyDate: string | null
  invoiceNumber: string | null
  invoiceDate: string | null
  invoiceAmount: number | null
  /** Estimate amount; shown only when given. */
  estimateAmount?: number | null
  branch: string | null
  senderName: string | null
  senderPhone: string | null
  /** Optional line typed by the sender (e.g. "Car is parked at Floor 2"). */
  note: string | null
}

export type AttachmentKind = 'invoice' | 'estimate' | 'claim_form' | 'photo' | 'other'
export type AttachmentPlan = { kind: AttachmentKind; filename: string; bytes: number | null }

/** Resend allows 40 MB per email after encoding; base64 adds a third, so keep raw files well below. */
export const REINSPECTION_MAX_BYTES = 25 * 1024 * 1024
export const REINSPECTION_MAX_PHOTOS = 20
/** Used when a photo's size is not stored. */
export const REINSPECTION_PHOTO_GUESS_BYTES = 1.5 * 1024 * 1024

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** "a@b.com, c@d.com; e@f.com" → trimmed, lower-case, unique list. */
export function splitEmails(input: string): string[] {
  const out: string[] = []
  for (const part of input.split(/[,;\s]+/)) {
    const e = part.trim().toLowerCase()
    if (e && !out.includes(e)) out.push(e)
  }
  return out
}

export function badEmails(list: string[]): string[] {
  return list.filter((e) => !EMAIL_RE.test(e))
}

/** Total size and problems of the chosen attachments. */
export function checkAttachments(list: AttachmentPlan[], needPhoto = true): { bytes: number; photos: number; problems: string[] } {
  const photos = list.filter((a) => a.kind === 'photo').length
  const bytes = list.reduce((t, a) => t + (a.bytes ?? (a.kind === 'photo' ? REINSPECTION_PHOTO_GUESS_BYTES : 2 * 1024 * 1024)), 0)
  const problems: string[] = []
  if (needPhoto && photos === 0) problems.push('Choose at least one photo.')
  if (photos > REINSPECTION_MAX_PHOTOS) problems.push(`Choose at most ${REINSPECTION_MAX_PHOTOS} photos.`)
  if (bytes > REINSPECTION_MAX_BYTES) problems.push(`Attachments are ${mb(bytes)}; keep them under ${mb(REINSPECTION_MAX_BYTES)} (choose fewer photos).`)
  return { bytes, photos, problems }
}

/** Newest after-repair photos first, within the size budget; receiving photos only when there are none. */
export function defaultPhotoPick<T extends { key: string; when: 'before' | 'after'; bytes: number | null }>(
  photos: T[], budgetBytes: number, max = 12,
): Set<string> {
  const after = photos.filter((p) => p.when === 'after')
  const pool = after.length ? after : photos.filter((p) => p.when === 'before').slice(0, 8)
  const out = new Set<string>()
  let used = 0
  for (const p of pool) {
    const b = p.bytes ?? REINSPECTION_PHOTO_GUESS_BYTES
    if (out.size >= max || used + b > budgetBytes) break
    out.add(p.key)
    used += b
  }
  return out
}

export function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

/** Safe file name for an attachment, keeping the extension. "IMG 001.JPG" → "RJ14CC0012-after-01.jpg". */
export function attachmentName(prefix: string, kind: string, index: number | null, original: string | null, fallbackExt: string): string {
  const ext = (/\.([A-Za-z0-9]{2,5})$/.exec(original ?? '')?.[1] ?? fallbackExt).toLowerCase()
  const base = `${prefix || 'car'}-${kind}${index == null ? '' : `-${String(index).padStart(2, '0')}`}`
  return `${base.replace(/[^A-Za-z0-9_-]+/g, '')}.${ext}`
}

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function inr(n: number | null): string {
  if (n == null || Number.isNaN(Number(n))) return '—'
  return `Rs ${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.round(Number(n)))}`
}

/** "2026-12-15" or ISO → "15/12/2026" (IST). */
export function dmy(v: string | null): string {
  if (!v) return '—'
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (m) return `${m[3]}/${m[2]}/${m[1]}`
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return v
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(d)
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? ''
  return `${g('day')}/${g('month')}/${g('year')}`
}

/** "RJ14CC0012" → "RJ14 CC 0012" (same idea as the board); odd values are left as typed. */
export function prettyReg(reg: string | null): string {
  const r = String(reg ?? '').replace(/\s+/g, '').toUpperCase()
  const m = /^([A-Z]{2}\d{1,2})([A-Z]{1,3})(\d{1,4})$/.exec(r)
  return m ? `${m[1]} ${m[2]} ${m[3]}` : r || '—'
}

export function reinspectionSubject(f: ReinspectionFacts): string {
  const parts = [`Vehicle ready for re-inspection – ${prettyReg(f.regNumber)}`]
  if (f.claimNo?.trim()) parts.push(`Claim ${f.claimNo.trim()}`)
  if (f.jobCardNo?.trim()) parts.push(`JC ${f.jobCardNo.trim()}`)
  return parts.join(' | ')
}

export function buildReinspectionEmail(f: ReinspectionFacts, attachments: AttachmentPlan[]): { subject: string; html: string; text: string } {
  const subject = reinspectionSubject(f)
  const greeting = f.surveyorName?.trim() ? `Dear ${f.surveyorName.trim()},` : 'Dear Sir/Madam,'
  const where = f.branch?.trim() ? `our workshop (${f.branch.trim()})` : 'our workshop'
  const rows: [string, string][] = [
    ['Vehicle no.', prettyReg(f.regNumber)],
    ['Job card no.', f.jobCardNo?.trim() || '—'],
    ['Customer', f.customerName?.trim() || '—'],
    ['Insurance company', f.insuranceCompany?.trim() || '—'],
    ['Claim no.', f.claimNo?.trim() || '—'],
    ['Survey date', dmy(f.surveyDate)],
    // the invoice is made after the re-inspection (step 7); show it only when one already exists
    ...(f.invoiceNumber?.trim()
      ? [['Invoice no.', f.invoiceNumber.trim()], ['Invoice date', dmy(f.invoiceDate)], ['Invoice amount', inr(f.invoiceAmount)]] as [string, string][]
      : []),
    ...(f.estimateAmount != null && Number(f.estimateAmount) > 0 ? [['Estimate amount', inr(f.estimateAmount)] as [string, string]] : []),
  ]
  const photos = attachments.filter((a) => a.kind === 'photo').length
  const hasInvoice = attachments.some((a) => a.kind === 'invoice')
  const hasEstimate = attachments.some((a) => a.kind === 'estimate')
  const attachLines = [
    ...(hasInvoice ? ['Invoice copy'] : []),
    ...(hasEstimate ? ['Repair estimate'] : []),
    ...(photos ? [`${photos} photograph${photos === 1 ? '' : 's'} of the vehicle`] : []),
  ]
  const sentWith = [hasEstimate ? 'the repair estimate' : '', photos ? 'photographs of the vehicle' : '', hasInvoice ? 'the invoice copy' : ''].filter(Boolean)
  const withLine = sentWith.length
    ? ` We have attached ${sentWith.length > 1 ? `${sentWith.slice(0, -1).join(', ')} and ${sentWith[sentWith.length - 1]}` : sentWith[0]}.`
    : ''
  const intro = `The repair of the vehicle below is complete and it is ready for re-inspection at ${where}.${withLine} `
    + 'Please let us know a convenient date and time for your visit.'
  const note = f.note?.trim() ?? ''
  const contact = [f.senderName?.trim(), f.senderPhone?.trim()].filter(Boolean).join(' · ')

  const text = [
    greeting,
    '',
    intro,
    ...(note ? ['', note] : []),
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    ...(attachLines.length ? ['Attached:', ...attachLines.map((l) => `- ${l}`), ''] : []),
    'Regards,',
    contact || 'Bodyshop team',
  ].join('\n')

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:14px;line-height:1.6">
<div style="max-width:640px;margin:20px auto;background:#fff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden">
  <div style="background:#1e3a8a;color:#fff;padding:16px 24px;font-size:17px;font-weight:700">Vehicle ready for re-inspection</div>
  <div style="padding:22px 24px">
    <p style="margin:0 0 12px">${esc(greeting)}</p>
    <p style="margin:0 0 12px">${esc(intro)}</p>
    ${note ? `<p style="margin:0 0 12px;padding:10px 12px;background:#fef9c3;border-radius:6px">${esc(note).replace(/\n/g, '<br>')}</p>` : ''}
    <table style="width:100%;border-collapse:collapse;margin:8px 0 16px">
      ${rows.map(([k, v], i) => `<tr style="background:${i % 2 ? '#f9fafb' : '#fff'}"><td style="padding:7px 10px;border:1px solid #e5e7eb;font-weight:600;width:40%">${esc(k)}</td><td style="padding:7px 10px;border:1px solid #e5e7eb">${esc(v)}</td></tr>`).join('\n      ')}
    </table>
    ${attachLines.length ? `<p style="margin:0 0 4px;font-weight:700">Attached:</p><ul style="margin:0 0 16px;padding-left:20px">${attachLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
    <p style="margin:0">Regards,</p>
    <p style="margin:0;font-weight:700">${esc(contact || 'Bodyshop team')}</p>
  </div>
</div>
</body></html>`

  return { subject, html, text }
}
