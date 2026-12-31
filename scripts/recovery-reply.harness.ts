/** npx tsx scripts/recovery-reply.harness.ts — checks how replies to payment reminders are read (DBL-0396), without the AI. */
import assert from 'node:assert/strict'
import { bounced, cleanReply, newestPart, type ReplyJob } from '../supabase/functions/bodyshop-recovery-worker/reply.ts'

const job = (text: string, more: Partial<ReplyJob> = {}): ReplyJob => ({
  id: 1, from_address: 'a@newindia.co.in', from_name: 'A', subject: 'Re: Payment Pending', received_at: null, text, html: null,
  reg_number: 'RJ14AA0001', claim_no: 'NI/1111', invoice_no: 'INV1', files: [], ...more,
})
const pay = { kind: 'main', net: 12345.5, gst: null, tds: null, utr: 'SBIN 1234 5678 9012', paid_on: '2026-12-05' }
const read = (text: string, p: object = pay) => cleanReply({ outcome: 'paid', summary: 's', payments: [p] }, job(text)).payments[0]

for (const d of ['05-12-2026', '5/12/26', '05 Dec 2026', '5th December, 2026', 'Dec 5, 2026', '2026-12-05', '05-Dec-26', '05.12.2026']) {
  assert.equal(read(`Paid Rs.12,345.50 on ${d} UTR SBIN123456789012`).sure, true, d)
}
assert.equal(read('Paid Rs.12,345.50 UTR SBIN123456789012').sure, false, 'no date in the mail')
assert.equal(read('Paid Rs.12,345.50 on 12-05-2026 UTR SBIN123456789012').sure, false, 'day and month swapped')
assert.equal(read('Paid Rs.112,345.50 on 05-12-2026 UTR SBIN123456789012').sure, false, 'another amount')
assert.equal(read('Paid Rs.12,345.50 on 05-12-2026').sure, false, 'made-up UTR')
assert.equal(read('Paid Rs.12,345.50 on 05-12-2026 UTR SBIN123456789012', { ...pay, tds: 99 }).sure, false, 'TDS not in the mail')
// our own figures, quoted below the answer, prove nothing
assert.equal(read('Paid on 05-12-2026 UTR SBIN123456789012\n\nOn Mon, 29 Dec 2026 at 18:23, Techwheels <b@g.com> wrote:\n> Outstanding Amount: 12,345.50').sure, false)
assert.equal(newestPart('Hello\nFrom: x\nold').trim(), 'Hello')
assert.equal(cleanReply({ outcome: 'in_process', payments: [pay] }, job('x')).payments.length, 0)
assert.equal(cleanReply({ outcome: 'hack' }, job('Line 1\nLine 2')).outcome, 'other')
assert.equal(cleanReply({}, job('Line 1\nLine 2\n\n-----Original Message-----\nold')).excerpt, 'Line 1\nLine 2')
assert.equal(cleanReply(null, job('', { html: '<p>Dear &amp; Sir</p><p>Two</p>' })).excerpt, 'Dear & Sir\n Two')
const b = bounced(job('Address not found: x@tataaig.com', { from_address: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)' }))
assert.equal(b?.outcome, 'bounced')
assert.match(b?.summary ?? '', /x@tataaig\.com/)
assert.equal(bounced(job('hi')), null)
console.log('ok  recovery reply reader')
