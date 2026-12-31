/** npx tsx scripts/payment-difference.harness.ts. Made-up figures. */
import assert from 'node:assert/strict'
import { claimOnFile, difference, explains, ownPart, partWarning, restHere, splitsCsv, toHold } from '../src/lib/paymentDifference.ts'

const show = (v: number) => `₹${v}`
let n = 0
const check = (what: string, got: unknown, want: unknown) => {
  assert.deepEqual(got, want, what)
  n++
}

// Payment 49,506.76 with TDS 96.24 for a DO of 49,300.
check('all typed on the file', difference({ left: 49506.76, main: 49506.76, gst: 0, tds: 96.24, due: 49300 }), { excess: 303, rest: 0, amount: 303, short: 0 })
check('Main lowered to the DO, no TDS', difference({ left: 49506.76, main: 49300, gst: 0, tds: 0, due: 49300 }), { excess: 0, rest: 206.76, amount: 206.76, short: 0 })
check('Main lowered to the DO, with TDS', difference({ left: 49506.76, main: 49300, gst: 0, tds: 96.24, due: 49300 }), { excess: 96.24, rest: 206.76, amount: 303, short: 0 })
check('own part is the DO again', ownPart(49506.76, 0, 303), { main: 49203.76, gst: 0 })
check('exact payment', difference({ left: 1000, main: 850, gst: 150, tds: 0, due: 1000 }), { excess: 0, rest: 0, amount: 0, short: 0 })
check('one rupee is no difference', difference({ left: 1000.9, main: 1000, gst: 0, tds: 0, due: 1000 }).amount, 0)
check('paid less than the DO', difference({ left: 9950, main: 9950, gst: 0, tds: 0, due: 10000 }), { excess: 0, rest: 0, amount: 0, short: 50 })
check('nothing typed yet', difference({ left: 206.76, main: 0, gst: 0, tds: 0, due: 0 }), { excess: 0, rest: 206.76, amount: 206.76, short: 0 })
check('never more than the payment', difference({ left: 100, main: 100, gst: 0, tds: 50, due: 0 }).amount, 100)
check('GST is kept', ownPart(1180, 180, 100), { main: 900, gst: 180 })
check('GST gives way last', ownPart(1180, 180, 1100), { main: 0, gst: 80 })
check('the rest of the parts is held', toHold(303, [100, 103]), 100)
check('nothing to hold', toHold(303, [303]), 0)
check('TDS in the DO mail explains it', explains([304, 608], 303), 304)
check('no TDS explains it', explains([304], 500), undefined)

const file = { do_amount: 20000, insurance_due: 300, insurance_lines: [{ component: 'MAIN', amount: 19700, reference: 'ABC-123456' }] }
check('part fits', partWarning(file, 300, 'ZZZ999999', show), null)
check('more than is due', partWarning(file, 303, 'ZZZ999999', show), { text: 'The insurer owes only ₹300 on this file.', block: false })
check('same UTR is blocked', partWarning(file, 100, 'abc123456', show)?.block, true)
check('the payment’s own file has its UTR', partWarning(file, 100, 'abc123456', show, true), null)
check('no DO is blocked', partWarning({ ...file, do_amount: null }, 1, '', show)?.block, true)
check('same amount', partWarning({ ...file, insurance_due: 99999 }, 19700, '', show)?.text, 'The same amount is already on this file.')

const lines = [{ component: 'MAIN', amount: 9162, reference: 'UTR0000001' }, { component: 'TDS', amount: 187, reference: 'UTR0000001' }, { component: 'GST', amount: 1683, reference: 'UTR0000002' }]
check('rest on the own file, with the TDS not booked yet', restHere({ rest: 10949, due: 13185, onlyGst: false, tds: 412, utr: 'UTR0000001', lines }), { main: 10949, gst: 0, tds: 225 })
check('rest of a GST payment', restHere({ rest: 2011, due: 13185, onlyGst: true, tds: null, utr: 'UTR0000002', lines }), { main: 0, gst: 2011, tds: 0 })
check('file is fully paid: nothing filled in', restHere({ rest: 206.76, due: 0, onlyGst: false, tds: 96.24, utr: 'UTR0000001', lines }), { main: 0, gst: 0, tds: 0 })
check('only as much as is due', restHere({ rest: 500, due: 300, onlyGst: false, tds: 50, utr: 'UTR0000003', lines }), { main: 300, gst: 0, tds: 0 })

// Made-up claim numbers.
const two = { claim_no: 'AB-1234/5678', other_claims: ['CL11112222'] }
check('own claim no., written another way', claimOnFile('ab12345678', two), 'main')
check('second claim no., with the /00001 of Universal Sompo', claimOnFile('CL11112222/00001', two), 'second')
check('another loss of the same car', claimOnFile('AB12345679', two), null)
check('a mail without a claim no.', claimOnFile(null, two), 'none')

const csv = splitsCsv([{ split: 1, done_on: '2026-01-02', paid_on: null, utr: '=1+1', insurer: 'A "B"', role: 'part', reg_number: 'RJ99ZZ0001', job_card_no: null, main: 303, gst: 0, tds: 0, note: 'x, y', by: null }])
check('csv', csv.split('\r\n')[1], '1,"2026-01-02","","\'=1+1","A ""B""","Other file","RJ99ZZ0001","",303,0,0,"x, y",""')
console.log(`${n} checks passed`)
