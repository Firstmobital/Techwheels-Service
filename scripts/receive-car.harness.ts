// "Receive the car" (DBL-0392, DBL-0395): questions, pincode, RC dates and the saving. Run: npm run test:receive-car
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as R from '../src/lib/bodyshopSteps/receiveCar.ts'
import { cleanPaper, PAPER_KIND } from '../supabase/functions/bodyshop-paper-read/paper.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
assert.equal(read('../mobile/src/lib/bodyshopSteps/receiveCar.ts'), read('../src/lib/bodyshopSteps/receiveCar.ts'), 'the web and the phone copy are the same')

// every question is a key the database takes, and every key it asks for has a question
const sql = read('../supabase/migrations/20261232200000_bodyshop_receive_shorter_DBL_0395.sql')
const allowed = new Set([...sql.match(/v_keys CONSTANT text\[\] := ARRAY\[([\s\S]*?)\];/)![1].matchAll(/'(\w+)'/g)].map((m) => m[1]))
const asked = [...R.CUSTOMER_FIELDS, ...R.ACCIDENT_FIELDS, ...R.DRIVER_FIELDS, ...R.FORM_FIELDS, ...R.ODOMETER_FIELDS]
// still taken from a phone app that is not updated yet, no longer asked
const old = new Set(['damaged_parts', 'loss_type', 'vehicle_parked', 'third_party', 'tp_vehicle_no', 'tp_name', 'tp_mobile', 'tp_injured'])
assert.deepEqual(new Set([...asked.map((f) => f.key), ...old]), allowed)
assert.ok(!asked.some((f) => old.has(f.key)))
const losses = asked.find((f) => f.key === 'loss_types')!
assert.ok(!losses.optional && losses.kind === 'many')
assert.deepEqual(losses.options!.map((o) => o.value), JSON.parse(sql.match(/v_loss <@ '(\[.*?\])'/)![1]), 'the types of loss are the ones the database takes')
assert.ok(asked.find((f) => f.key === 'customer_email')!.optional)
for (const key of ['doc_aadhaar', 'doc_aadhaar_back', 'doc_pan']) {
  assert.ok(R.CAR_DOCS.some((d) => d.key === key && !d.needed) && R.OTHER_DOCS.some((d) => d.key === key), `${key}: optional in step 1, and in step 2`)
}
const docs = new Set([...R.CAR_DOCS, ...R.OTHER_DOCS].map((d) => d.key))
const outside = new Set(['job_card_no', 'payment_type', 'customer_group', 'rc_details', 'insurance_company', 'insurance_policy_no', 'insurance_valid_date', 'insurance_type', 'doc_claim_form', 'promised_delivery'])
for (const [, part, key] of sql.matchAll(/^\s+\(\d+,\s+'(\w+)',\s+'(\w+)'/gm)) {
  assert.ok(R.RECEIVE_PARTS.some((p) => p.id === part), part)
  assert.ok(allowed.has(key) || docs.has(key) || outside.has(key), key)
}

const by = (k: string) => asked.find((f) => f.key === k)!
assert.equal(R.cleanAnswer(by('customer_mobile'), '+91 98765-43210'), '9876543210')
assert.equal(R.cleanAnswer(by('customer_mobile'), '09876543210'), '9876543210')
assert.equal(R.cleanAnswer(by('dl_no'), 'rj14 2011'), 'RJ14 2011')
assert.equal(R.cleanAnswer(by('odometer_km'), '24,510 km'), '24510')
assert.deepEqual(R.placeOfPincode('302018'), { city: 'Jaipur', state: 'Rajasthan' })
assert.deepEqual(R.placeOfPincode('248001'), { city: '', state: '' }, 'shared areas are typed')
for (const p of ['110001', '403001', '160001', '400001', '600001', '682001']) assert.ok(!R.placeOfPincode(p).state || (R.INDIAN_STATES as readonly string[]).includes(R.placeOfPincode(p).state), p)
assert.deepEqual(R.answerPatch(by('accident_pincode'), '302018', {}), { accident_pincode: '302018', accident_city: 'Jaipur', accident_state: 'Rajasthan' })
assert.deepEqual(R.answerPatch(by('accident_pincode'), '324001', { accident_pincode: '302018', accident_city: 'Chomu', accident_state: 'Rajasthan' }),
  { accident_pincode: '324001', accident_state: 'Rajasthan' }, 'a typed city stays')
assert.deepEqual(['2027-01-01T00:00:00', '01-Jan-2027', '1/1/2027', '01-01-2027', 'LTT', ''].map(R.rcDate), ['2027-01-01', '2027-01-01', '2027-01-01', '2027-01-01', '', ''])
assert.deepEqual(R.policyFromRc({ vehicle_insurance_policy_number: 'P1', vehicle_insurance_upto: '01-Jan-2027' }, 'ACKO', { company: 'Bajaj' }), { no: 'P1', valid_till: '2027-01-01' })
assert.ok(!R.shownFields(R.ACCIDENT_FIELDS, { police_case: 'no' }).some((f) => f.key.startsWith('police_f')))
assert.equal(R.shownFields(R.ACCIDENT_FIELDS, { police_case: 'yes' }).filter((f) => f.key.startsWith('police_')).length, 4)
assert.ok(!R.shownDocs(R.OTHER_DOCS, true, false, { third_party: 'no' }).some((d) => d.key === 'doc_tp_affidavit'))

// licence and PAN card photos
const T = '2026-12-31'
const lic = { is_document: true, dl_no: 'rj14 20110012345', name: 'RAMESH KUMAR', address: '12 Tonk Road, Jaipur 302018', date_of_birth: '1985-02-30', valid_till: '2031-05-04', valid_till_transport: null, issued_by: null }
assert.deepEqual(cleanPaper('licence', lic, T), { dl_no: 'RJ14 20110012345', driver_name: 'RAMESH KUMAR', driver_address: '12 Tonk Road, Jaipur 302018', dl_valid_till: '2031-05-04', dl_issuing_rto: 'RJ14' }, 'a date that does not exist is dropped')
assert.deepEqual(cleanPaper('licence', { ...lic, dl_no: 'not clear', date_of_birth: '2020-01-01', valid_till: '04-05-2031', name: 7 }, T), { driver_address: lic.address })
assert.equal(cleanPaper('licence', { dl_no: 'RJ14 20110012345' }, T), null, 'not a licence')
assert.equal(cleanPaper('pan', null, T), null)
assert.deepEqual(cleanPaper('pan', { is_document: true, pan: 'abcde 1234 f' }, T), { customer_pan: 'ABCDE1234F' })
assert.deepEqual(cleanPaper('pan', { is_document: true, pan: 'ABCDE12345' }, T), {})
for (const k of Object.keys(PAPER_KIND)) assert.ok(docs.has(k) && (R.isReadPaper(k, true, true) || R.isReadPaper(k, true, false)), k)
assert.ok(!R.isReadPaper('doc_dl', false, false) && !R.isReadPaper('doc_pan', true, true) && !R.isReadPaper('doc_rc', true, false))

const got = { ...cleanPaper('licence', { ...lic, date_of_birth: '1985-02-20' }, T)! }
let read1 = R.paperAnswers('doc_dl', got, {}, '')
assert.deepEqual(read1.fill, { driver_name: 'RAMESH KUMAR', driver_address: lic.address, dl_no: 'RJ14 20110012345', dl_valid_till: '2031-05-04', driver_dob: '1985-02-20', dl_issuing_rto: 'RJ14' })
assert.deepEqual([read1.differ, read1.warn], [{}, null])
read1 = R.paperAnswers('doc_dl', got, { driver_type: 'owner', dl_no: 'RJ-14-20110012345', dl_valid_till: '2030-05-04', dl_issuing_rto: 'Jaipur' }, 'SURESH SHARMA')
assert.deepEqual(read1.fill, { driver_dob: '1985-02-20' }, 'the owner\'s name comes from the RC, typed answers stay')
assert.deepEqual(read1.differ, { dl_valid_till: '2031-05-04' })
assert.equal(R.differText(read1.differ), 'Licence valid till 04/05/2031')
assert.match(read1.warn!, /RAMESH KUMAR/)
assert.equal(R.paperAnswers('doc_dl', got, { driver_type: 'owner' }, 'Ramesh K').warn, null)
assert.equal(R.paperAnswers('doc_dl', { ...got, dl_valid_till_transport: '2028-01-01' }, { vehicle_use: 'Hire / taxi' }, '').fill.dl_valid_till, '2028-01-01')
assert.match(R.paperAnswers('doc_dl', {}, {}, '').text, /^Not readable: .*Licence no\./)
assert.deepEqual(R.paperAnswers('doc_pan', { customer_pan: 'ABCDE1234F' }, {}, '').fill, { customer_pan: 'ABCDE1234F' })
for (const k of Object.keys({ ...read1.fill, ...got, customer_pan: '' })) assert.ok(allowed.has(k), k)

// saving: one at a time, nothing lost when a save fails
const sent: R.ReceiveDetails[] = []
let fail = false
let errors = 0
const s = R.makeSaver({
  delay: 5,
  send: async (d) => { await new Promise((r) => setTimeout(r, 10)); if (fail) throw new Error('no net'); sent.push(d); return { details: d } as R.ReceiveInfo },
  onSaved: () => undefined, onState: (x) => { if (x.error) errors++ },
})
s.edit({ dl_no: 'A' })
s.edit({ dl_no: 'AB' })
await new Promise((r) => setTimeout(r, 9))
s.edit({ tp_name: 'X' })
assert.equal(await s.flush(), true)
assert.deepEqual(sent, [{ dl_no: 'AB' }, { tp_name: 'X' }])
fail = true
s.edit({ dl_no: 'C' })
assert.equal(await s.flush(), false)
fail = false
s.edit({ tp_name: 'Y' })
assert.equal(await s.flush(), true)
assert.deepEqual(sent.at(-1), { dl_no: 'C', tp_name: 'Y' })
assert.equal(errors, 1)
console.log('receive-car: all checks passed')
