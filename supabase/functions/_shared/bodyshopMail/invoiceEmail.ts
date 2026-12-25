/**
 * "Tax invoice" email to the insurance company and the surveyor once the invoice is made (DBL-0295).
 * Same content as the bodyshop's hand-written mail: invoice, repair photos, other files, and the request for the
 * delivery order while it is still pending. Pure module, used by the web app and by the edge function bodyshop-invoice-mail.
 */
import { dmy, prettyReg, type AttachmentPlan } from './reinspectionEmail.ts'

export type InvoiceMailFacts = {
  regNumber: string | null
  jobCardNo: string | null
  customerName: string | null
  insuranceCompany: string | null
  claimNo: string | null
  invoiceNumber: string | null
  invoiceDate: string | null
  invoiceAmount: number | null
  /** true → the mail asks for the delivery order. */
  doPending: boolean
  senderName: string | null
  senderPhone: string | null
  note: string | null
}

/** The mail is for an insurance car with a saved invoice whose DO amount is not in yet. */
export function needsInvoiceMail(c: {
  paymentType: string | null; overallStatus: string; invoiceNumber: string | null | undefined; doAmount: number | null | undefined
}): boolean {
  return c.paymentType !== 'cash' && c.paymentType !== 'foc' && c.overallStatus === 'active'
    && Boolean(c.invoiceNumber?.trim()) && c.doAmount == null
}

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function buildInvoiceEmail(f: InvoiceMailFacts, attachments: AttachmentPlan[]): { subject: string; html: string; text: string } {
  const reg = prettyReg(f.regNumber)
  const photos = attachments.filter((a) => a.kind === 'photo').length
  const others = attachments.filter((a) => a.kind === 'other').map((a) => a.filename)
  const files = [
    ...(attachments.some((a) => a.kind === 'invoice') ? ['Tax invoice'] : []),
    ...(attachments.some((a) => a.kind === 'estimate') ? ['Repair estimate'] : []),
    ...others,
    ...(photos ? [`${photos} repair photo${photos === 1 ? '' : 's'}`] : []),
  ]
  const subject = [
    `Tax invoice${photos ? ' and repair photos' : ''} – ${reg}`,
    ...(f.claimNo?.trim() ? [`Claim ${f.claimNo.trim()}`] : []),
    ...(f.doPending ? ['DO requested'] : []),
  ].join(' | ')
  const intro = `Please find attached the tax invoice${photos ? ' and repair photos' : ''} of ${reg}.`
  const ask = f.doPending ? 'Kindly provide the delivery order (DO) at the earliest.' : ''
  const amount = f.invoiceAmount == null ? '—' : `Rs ${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(f.invoiceAmount))}`
  const rows: [string, string][] = [
    ['Vehicle no.', reg],
    ['Customer', f.customerName?.trim() || '—'],
    ['Insurance company', f.insuranceCompany?.trim() || '—'],
    ['Claim no.', f.claimNo?.trim() || '—'],
    ['Job card no.', f.jobCardNo?.trim() || '—'],
    ['Invoice no.', f.invoiceNumber?.trim() || '—'],
    ['Invoice date', dmy(f.invoiceDate)],
    ['Invoice amount', amount],
  ]
  const note = f.note?.trim() ?? ''
  const sign = [[f.senderName?.trim(), f.senderPhone?.trim()].filter(Boolean).join(' · '), 'Bodyshop team, Techwheels'].filter(Boolean)

  const text = [
    "Dear Sir/Ma'am,", '', 'Greetings of the day.', '', intro, ...(ask ? [ask] : []), ...(note ? ['', note] : []), '',
    ...rows.map(([k, v]) => `${k}: ${v}`), '',
    ...(files.length ? ['Attached:', ...files.map((l) => `- ${l}`), ''] : []),
    'Regards,', ...sign,
  ].join('\n')

  const p = (s: string, extra = '') => `<p style="margin:0 0 12px;${extra}">${esc(s).replace(/\n/g, '<br>')}</p>`
  const cell = 'padding:7px 10px;border:1px solid #e5e7eb'
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:14px;line-height:1.6">
${p("Dear Sir/Ma'am,")}${p('Greetings of the day.')}${p(intro)}${ask ? p(ask, 'font-weight:700') : ''}${note ? p(note) : ''}
<table style="border-collapse:collapse;margin:8px 0 16px;max-width:640px;width:100%">
${rows.map(([k, v]) => `<tr><td style="${cell};font-weight:600;width:40%">${esc(k)}</td><td style="${cell}">${esc(v)}</td></tr>`).join('\n')}
</table>
${files.length ? `<p style="margin:0 0 4px;font-weight:700">Attached:</p><ul style="margin:0 0 16px;padding-left:20px">${files.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
<p style="margin:0">Regards,<br>${sign.map(esc).join('<br>')}</p>
</body></html>`
  return { subject, html, text }
}
