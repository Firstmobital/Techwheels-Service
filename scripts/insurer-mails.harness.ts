/** npm run test:insurer-mails. Made-up mails in the insurers' real layouts. */
import assert from 'node:assert/strict'
import { fileNeeded, readInsurerMail, type InsurerMail, type OpenedFile } from '../supabase/functions/gmail-mail-sync/insurers.ts'

const td = (o: Record<string, string>) => `<style>.a{b:1}</style><table>${Object.entries(o).map(([k, v]) => `<tr><td>${k}</td><td>&nbsp;${v}</td></tr>`).join('\n')}</table>`
const tata = (o: Record<string, string> = {}): InsurerMail => ({
  from: 'icanpro@tataaig.com', subject: 'Your claim settlement is complete for Claim No TP10000001, Vehicle No. RJ45XX0001 and Insured Name A B .',
  html: '<p>Here are the payment details :</p>' + td({
    Date: '23-12-2026 01:34', Mode: 'NFT-/XUTR/DEUTH00000000001X', 'Payment Amount': '9830.72000000001', 'Invoice Number': 'TEST2627000001',
    'Invoice Date': '16-12-2026 00:00', 'Invoice Amount': '12000', 'Liability/DO Amount': '10000', 'GST Amount': '1525.42', 'TDS Amount': '169.28',
    'Net Paid': '9830.72000000001', ...o }),
})
const read = (m: InsurerMail, f: OpenedFile | null = null) => { const r = readInsurerMail(m, f); assert.equal(r.length, 1); return r[0] }
let n = 0
const check = (name: string, fn: () => void) => { fn(); n++; console.log(`ok  ${name}`) }

check('Tata AIG payment: everything', () => {
  assert.deepEqual(read(tata()), {
    insurer: 'Tata AIG', kind: 'payment', claim: 'TP10000001', vehicle: 'RJ45XX0001', chassis: null, net: 9830.72, base: null, gst: 1525.42, tds: 169.28,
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
const icici = { from: 'support@icicilombard.com', subject: 'Fund Transfer for Motor Claim MOT10000001 & Vehicle No. RJ60XX0001',
  html: 'Base Amount Paid: Rs.41801.76/-<br>Total GST amount: Rs 7524.24/-' }
const sheet = (o: Record<string, unknown> = {}): OpenedFile => {
  const row = { CLAIM_NO: 'MOT10000001', GrossAmount: '49326', TDS_AMOUNT: '837', DebitDate: '2026-12-24', PARTINVOICENO: 'TEST1', InvoiceAmount: '59326', BankRefNo: 'IN00000000000001', ...o }
  return { name: 'a.xls', rows: [Object.keys(row), Object.values(row)] }
}
check('ICICI payment: text and sheet together', () => {
  const r = read(icici, sheet())
  assert.deepEqual([r.base, r.gst, r.tds, r.net, r.liability, r.utr, r.paid_on, r.ok], [41801.76, 7524.24, 837, 40964.76, 49326, 'IN00000000000001', '2026-12-24', true])
})
check('ICICI payment without its sheet, with another claim in it or a wrong total is not ok', () => {
  assert.deepEqual(read(icici).need, ['net', 'tds', 'utr', 'paid_on'])
  assert.equal(read(icici, sheet({ CLAIM_NO: 'MOT10000002' })).ok, false)
  assert.match(read(icici, sheet({ GrossAmount: '50000' })).need[0], /do not add up/)
})
check('ICICI GST sent later: only the GST is this payment, not the base amount the mail repeats', () => {
  const html = 'GST amount paid: Total GST amount: Rs 3665.5/- Note: Base Amount was paid earlier. (Base Amount Paid: Rs.41801.76/-)'
  const r = read({ ...icici, html }, sheet({ GrossAmount: '3665', TDS_AMOUNT: '0' }))
  assert.deepEqual([r.base, r.gst, r.tds, r.net, r.liability, r.ok], [0, 3665.5, 0, 3665.5, 3665, true])
})
const hdfcDo = { from: 'custcomm@services.hdfcergo.com', subject: 'Delivery Order', html: 'Order for Claim Number C230000000001 Vehicle Number NEW Dear' }
check('HDFC DO: amount from the PDF, new car by chassis number', () => {
  const text = 'Claim Number: C230000000001 Chassis Number.: MAT00000000000001 1 Total Liability 17656 2 Compulsary Deductible 1000 Final Liability 16656 Notes: 2. The Final Liability has been arrived as'
  const r = read(hdfcDo, { name: 'x_Delivery_Order.pdf', text })
  assert.deepEqual([r.claim, r.vehicle, r.chassis, r.liability, r.ok], ['C230000000001', null, 'MAT00000000000001', 16656, true])
  assert.deepEqual(read(hdfcDo, { name: 'x_Delivery_Order.pdf', text: text.replace('C230000000001', 'C230000000002') }).need, ['liability'])
  assert.deepEqual(read(hdfcDo).need, ['liability'])
})
check('HDFC paid data: one reading per payment, blank rows left out', () => {
  const m = { from: 'orbit@hdfcergo.com', subject: 'Automated Workshop Paid Data 23DEC26', text: 'Dear All' }
  const head = ['CLM_REFERENCE_NUM', 'POL_MOT_VEH_REGISTRATION_NUM', 'CHASSIS_NUM', 'CHEQUE_DATE', 'CHEQUE_NUMBER', 'GROSS_PAID', 'CLM_TOT_GST_AMT', 'TDS', 'NET_AMOUNT', 'BILL_NO']
  const rows = [head, ['C230000000001', 'RJ-60-XX-1057', 'MAT00000000000001', 46371, 'HDFCH00000000001', 76424.97, 13657.99, 1523.78, 88559.18000000001, 'T1'],
    ['C230000000002', 'NEW', 'MAT00000000000002', 46376.5, 'HDFCH00000000002', 100, 18, 2, 50, 'T2'], [], [null, '']]
  const r = readInsurerMail(m, { name: 'x.zip', rows })
  assert.deepEqual(r.map((x) => [x.vehicle, x.net, x.paid_on, x.ok]), [['RJ60XX1057', 88559.18, '2026-12-15', true], [null, 50, '2026-12-20', false]])
  assert.equal(readInsurerMail(m)[0].ok, false)
  const unpaid = ['C230000000003', 'NEW', '', '', '0', 100, 18, 2, 116, 'T3'] // no transfer number yet
  assert.deepEqual(readInsurerMail(m, { name: 'x.zip', rows: [head, unpaid] })[0].need, ['utr', 'paid_on'])
})
check('only the attachment a rule needs is opened', () => {
  const files = [{ name: 'image001.png' }, { name: '1_Delivery_Order.pdf' }]
  assert.equal(fileNeeded(hdfcDo, files), files[1])
  assert.equal(fileNeeded(tata(), files), null)
})
check('replies, other senders and look-alike senders are not read', () => {
  assert.deepEqual(readInsurerMail({ ...tata(), subject: 'Re: ' + tata().subject }), [])
  assert.deepEqual(readInsurerMail({ ...tata(), from: 'icanpro@tataaig.com.example.org' }), [])
  assert.deepEqual(readInsurerMail({ ...tata(), from: 'x@nottataaig.com' }), [])
})
console.log(`\n${n} checks passed`)
