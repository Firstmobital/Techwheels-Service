import {
  buildRecoveryFollowUpEmail,
  isUnsuitableRecoveryEmail,
  recoveryFollowUpSubject,
} from '../src/lib/bodyshopRecoveryEmailContent.ts'

const part = {
  reg_number: 'RJ14 AB 1234',
  insurance_company: 'New India Assurance',
  policy_number: 'POL-1',
  claim_number: 'CLM-99',
  invoice_number: 'INV-22',
  invoice_date_display: '01 Dec 2026',
  insurance_receivable_display: '₹80,000.00',
  amount_received_display: '₹50,000.00',
  outstanding_display: '₹30,000.00',
  ageing_days: 45,
}

assert(recoveryFollowUpSubject(part).includes('CLM-99'))
assert(recoveryFollowUpSubject(part).includes('RJ14'))
const mail = buildRecoveryFollowUpEmail(part)
assert(mail.html.includes('<table'))
assert(mail.text.includes('Pending Since: 45 days'))
assert(isUnsuitableRecoveryEmail('noreply@insurer.in'))
assert(!isUnsuitableRecoveryEmail('claims@insurer.in'))

console.log('bodyshop-recovery-email.harness: OK')

function assert(cond: boolean, msg = 'assertion failed') {
  if (!cond) {
    console.error(msg)
    process.exit(1)
  }
}