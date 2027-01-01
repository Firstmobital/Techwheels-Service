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
// without a date it still goes to the Payment Inbox, for a person
const undated = read('claim amount of ₹{12,345.50} credited. UTR No: {SBIN123456789012}')
assert.deepEqual([undated.sure, undated.basis, undated.paid_on], [false, 'text', null])
assert.equal(read('Paid Rs.12,345.50 on 05-12-2026').basis, null, 'made-up UTR, no file')
const total = cleanReply({ outcome: 'paid', payments: [{ net: 41013, utr: 'SCBLN52026110900643817' }, { net: null, utr: 'SCBLN52026121900692281' }] },
  job('Final Payment Amount: INR 41,013\nUTR Number 1: SCBLN52026110900643817\nUTR Number 2: SCBLN52026121900692281')).payments
assert.deepEqual(total.map((p) => [p.net, p.basis]), [[41013, 'text'], [41013, 'text']], 'one total beside two UTRs')
const pdf = cleanReply({ outcome: 'paid', payments: [pay] }, job('FYA', { files: [{ name: 'a.pdf', type: 'application/pdf', bytes: 9000, bucket: 'b', path: 'p' }] })).payments[0]
assert.deepEqual([pdf.sure, pdf.basis, pdf.paid_on], [false, 'file', '2026-12-05'])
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
