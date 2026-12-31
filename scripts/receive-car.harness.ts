// "Receive the car" (DBL-0392): questions, pincode, RC dates and the saving. Run: npm run test:receive-car
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as R from '../src/lib/bodyshopSteps/receiveCar.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
assert.equal(read('../mobile/src/lib/bodyshopSteps/receiveCar.ts'), read('../src/lib/bodyshopSteps/receiveCar.ts'), 'the web and the phone copy are the same')

// every question is a key the database takes, and every key it asks for has a question
const sql = read('../supabase/migrations/20261232190000_bodyshop_receive_with_claim_details_DBL_0392.sql')
const allowed = new Set([...sql.match(/v_keys CONSTANT text\[\] := ARRAY\[([\s\S]*?)\];/)![1].matchAll(/'(\w+)'/g)].map((m) => m[1]))
const asked = [...R.CUSTOMER_FIELDS, ...R.ACCIDENT_FIELDS, ...R.DRIVER_FIELDS, ...R.FORM_FIELDS, ...R.ODOMETER_FIELDS]
assert.deepEqual(new Set(asked.map((f) => f.key)), allowed)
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
assert.ok(!R.shownFields(R.ACCIDENT_FIELDS, { third_party: 'no' }).some((f) => f.key.startsWith('tp_')))
assert.equal(R.shownFields(R.ACCIDENT_FIELDS, { third_party: 'yes' }).filter((f) => f.key.startsWith('tp_')).length, 4)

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
