/** Insurance payment recovery follow-up mail (Bodyshop Recovery). Kept in sync with supabase/functions/_shared/bodyshopMail/recoveryFollowUp.ts */

export type RecoveryFollowUpParticulars = {
  reg_number: string | null
  insurance_company: string | null
  policy_number: string | null
  claim_number: string | null
  invoice_number: string | null
  invoice_date_display: string | null
  insurance_receivable_display: string | null
  amount_received_display: string | null
  outstanding_display: string | null
  ageing_days: number | null
}

export function recoveryFollowUpSubject(p: RecoveryFollowUpParticulars): string {
  const claim = displayToken(p.claim_number, 'Claim')
  const reg = displayToken(p.reg_number, 'Vehicle')
  return `Payment Pending – Claim No. ${claim} – Vehicle No. ${reg}`
}

function displayToken(v: string | null | undefined, fallback: string): string {
  const t = String(v ?? '').trim()
  return t || `[${fallback}]`
}

function cell(v: string | null | undefined): string {
  const t = String(v ?? '').trim()
  return t || '—'
}

export function buildRecoveryFollowUpEmail(p: RecoveryFollowUpParticulars): {
  subject: string
  html: string
  text: string
} {
  const subject = recoveryFollowUpSubject(p)
  const rows: [string, string][] = [
    ['Vehicle Registration No.', cell(p.reg_number)],
    ['Insurance Company', cell(p.insurance_company)],
    ['Policy Number', cell(p.policy_number)],
    ['Claim Number', cell(p.claim_number)],
    ['Invoice Number', cell(p.invoice_number)],
    ['Invoice Date', cell(p.invoice_date_display)],
    ['Insurance Receivable', cell(p.insurance_receivable_display)],
    ['Amount Received', cell(p.amount_received_display)],
    ['Outstanding Amount', cell(p.outstanding_display)],
    ['Pending Since', p.ageing_days == null ? '—' : `${p.ageing_days} days`],
  ]
  const tableHtml = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 12px;border:1px solid #ddd;font-weight:600;">${escapeHtml(k)}</td><td style="padding:6px 12px;border:1px solid #ddd;">${escapeHtml(v)}</td></tr>`,
    )
    .join('')
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;">
<p>Dear Team,</p>
<p>Greetings from Techwheels.</p>
<p>As per our records, we have not received the insurance claim payment for the following case in our bank account:</p>
<table style="border-collapse:collapse;margin:12px 0;max-width:640px;">${tableHtml}</table>
<p>Kindly confirm the status of this payment and arrange to release the outstanding amount at the earliest.</p>
<p>If payment has already been processed, please share the payment date, UTR number and settlement details for our reconciliation.</p>
<p>Regards,<br/>Accounts &amp; Bodyshop Team<br/>Techwheels</p>
</div>`
  const tableText = rows.map(([k, v]) => `${k}: ${v}`).join('\n')
  const text = `Dear Team,

Greetings from Techwheels.

As per our records, we have not received the insurance claim payment for the following case in our bank account:

${tableText}

Kindly confirm the status of this payment and arrange to release the outstanding amount at the earliest.

If payment has already been processed, please share the payment date, UTR number and settlement details for our reconciliation.

Regards,
Accounts & Bodyshop Team
Techwheels`
  return { subject, html, text }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function splitRecoveryEmailList(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
}

export function badRecoveryEmails(list: string[]): string[] {
  return list.filter((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
}

export function isUnsuitableRecoveryEmail(email: string): boolean {
  const local = email.split('@')[0] ?? ''
  return /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer-daemon|postmaster|bounce|notifications?|automated|robot)/i.test(
    local,
  )
}