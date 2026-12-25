/** npm run test:insurer-mails. Made-up mails in the insurers' real layouts. */
import assert from 'node:assert/strict'
import { readInsurerMail, type InsurerMail } from '../supabase/functions/gmail-mail-sync/insurers.ts'

const td = (o: Record<string, string>) => `<style>.a{b:1}</style><table>${Object.entries(o).map(([k, v]) => `<tr><td>${k}</td><td>&nbsp;${v}</td></tr>`).join('\n')}</table>`
const tata = (o: Record<string, string> = {}): InsurerMail => ({
  from: 'icanpro@tataaig.com', subject: 'Your claim settlement is complete for Claim No TP10000001, Vehicle No. RJ45XX0001 and Insured Name A B .',
  html: '<p>Here are the payment details :</p>' + td({
    Date: '23-12-2026 01:34', Mode: 'NFT-/XUTR/DEUTH00000000001X', 'Payment Amount': '9830.72000000001', 'Invoice Number': 'TEST2627000001',
    'Invoice Date': '16-12-2026 00:00', 'Invoice Amount': '12000', 'Liability/DO Amount': '10000', 'GST Amount': '1525.42', 'TDS Amount': '169.28',
    'Net Paid': '9830.72000000001', ...o }),
})
const read = (m: InsurerMail) => { const r = readInsurerMail(m); assert.ok(r); return r }
let n = 0
const check = (name: string, fn: () => void) => { fn(); n++; console.log(`ok  ${name}`) }

check('Tata AIG payment: everything', () => {
  assert.deepEqual(read(tata()), {
    insurer: 'Tata AIG', kind: 'payment', claim: 'TP10000001', vehicle: 'RJ45XX0001', net: 9830.72, base: null, gst: 1525.42, tds: 169.28,
    liability: 10000, invoice_no: 'TEST2627000001', invoice_amount: 12000, utr: 'DEUTH00000000001X', paid_on: '2026-12-23', need: [], ok: true })
})
check('Tata AIG payment that does not add up, or with a line missing, is not ok', () => {
  assert.match(read(tata({ 'Net Paid': '9000' })).need[0], /do not add up/)
  const r = read({ ...tata(), html: tata().html!.replace('TDS Amount', 'Other') })
  assert.deepEqual([r.tds, r.need, r.ok], [null, ['tds'], false])
})
check('Tata AIG liability, with and without a vehicle in the subject', () => {
  const html = 'our net liability for subject claim is <b>Rs.1,36,275.04/-</b>. subject to deduction of TDS of RS.608.73/- as per; submitted, amounting to Rs.38295/-.'
  const r = read({ from: 'icanpro@tataaig.com', subject: 'Liability for Vehicle No.  against Claim No. 3000000001 and Insured', html })
  assert.deepEqual([r.claim, r.vehicle, r.liability, r.tds, r.invoice_amount, r.ok], ['3000000001', null, 136275.04, 608.73, 38295, true])
  assert.equal(read({ from: 'icanpro@tataaig.com', subject: 'Liability for Vehicle No. RJ 45 XX 0001 against Claim No. 3000000001 and Insured A', html }).vehicle, 'RJ45XX0001')
})
check('ICICI liability', () => {
  const r = read({ from: 'fastrack.support@icicilombard.com', subject: 'Liability for Vehicle No:  22BH0001A & Claim No: MOT10000001', text: ' ',
    html: 'Liability for Vehicle No: 22BH0001A &amp; Claim No: MOT10000001 is Rs 49326/- Please note' })
  assert.deepEqual([r.claim, r.vehicle, r.liability, r.ok], ['MOT10000001', '22BH0001A', 49326, true])
})
check('ICICI payment: TDS, UTR and date are left for the attachment', () => {
  const r = read({ from: 'support@icicilombard.com', subject: 'Fund Transfer for Motor Claim MOT10000001 & Vehicle No. RJ60XX0001',
    html: 'Base Amount Paid: Rs.41801.76/-<br>Total GST amount: Rs 7524.24/-' })
  assert.deepEqual([r.base, r.gst, r.need, r.ok], [41801.76, 7524.24, ['net', 'tds', 'utr', 'paid_on'], false])
})
check('HDFC DO: claim only, a new car has no number', () => {
  const r = read({ from: 'custcomm@services.hdfcergo.com', subject: 'Delivery Order', html: 'Order for Claim Number C230000000001 Vehicle Number NEW Dear' })
  assert.deepEqual([r.claim, r.vehicle, r.need], ['C230000000001', null, ['liability']])
})
check('replies, other senders and look-alike senders are not read', () => {
  assert.equal(readInsurerMail({ ...tata(), subject: 'Re: ' + tata().subject }), null)
  assert.equal(readInsurerMail({ ...tata(), from: 'icanpro@tataaig.com.example.org' }), null)
  assert.equal(readInsurerMail({ ...tata(), from: 'x@nottataaig.com' }), null)
})
console.log(`\n${n} checks passed`)
