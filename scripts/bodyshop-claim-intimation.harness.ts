// npx tsx scripts/bodyshop-claim-intimation.harness.ts
// Claim intimation mail for Non-TMI cars (DBL-0302): prefill, checks before sending, text of the mail, reading results.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  buildIntimationEmail, fillBlanks, initialDetails, intimationAttachments, intimationConfirmReason, intimationProblems, intimationWarnings,
  mobile10, nowInIndia, type IntimationDetails, type IntimationFacts,
} from '../supabase/functions/_shared/bodyshopMail/claimIntimation.ts'
import { cleanReading } from '../supabase/functions/bodyshop-claim-intimation/read.ts'

const file = (name: string, bytes = 1000) => ({ file_name: name, content_type: 'application/pdf', bytes, storage_bucket: 'autodoc', storage_path: `x/${name}`, drive_file_id: null, drive_url: null })
const facts = (over: Partial<IntimationFacts['card']> = {}): IntimationFacts => ({
  card: { id: 1, reg_number: 'RJ14 XX0001', job_card_no: 'JC-1', customer_name: 'Test  Owner', customer_phone: '+91 90000 00001', insurance_type: 'Non-TMI',
    insurance_company: 'Test Insurer', policy_no: 'P/123', policy_valid_till: '2027-03-31', estimate_amount: 125000, claim_intimation_no: null,
    claim_intimated_at: null, active: true, insurance: true, branch: 'Main', ...over },
  suggest: { make_model: 'PUNCH', idv: 650000, intimator_name: 'Asha', intimator_mobile: '9000000002' },
  insurer: { id: 1, name: 'Test Insurer', email: 'claims@insurer.in', claim_email: null },
  workshop: { branch: 'Main', workshop_name: 'WORKSHOP LTD', address: 'Plot 1', city: 'JAIPUR', state: 'RAJASTHAN', pincode: '302022', landmark: 'GATE',
    contact_name: 'Contact', contact_mobile: '9000000003', alternate_mobile: '9000000004', email: 'shop@example.in', intimation_cc: ['cc@example.in'] },
  documents: { doc_claim_form: file('cf.pdf'), doc_estimate: file('est.pdf') },
  saved: null,
})
const full = (f: IntimationFacts, over: Partial<IntimationDetails> = {}): IntimationDetails => ({
  ...initialDetails(f), driver_name: 'Driver <One>', dl_no: 'rj14 20200000001', period_from: '2026-04-01', accident_at: '2026-12-20T14:05',
  cause: 'Hit a pole & turned', place: 'Tonk Road', ...over,
})
const NOW = '2026-12-25T10:00'
const problems = (f: IntimationFacts, d: IntimationDetails, to = ['claims@insurer.in'], cc = ['cc@example.in']) => intimationProblems(f, d, to, cc, NOW).join('\n')

// prefill: tracker values, then documents, then what staff saved
const f = facts()
const d0 = initialDetails(f)
assert.equal(d0.insured_name, 'Test Owner')
assert.equal(d0.insured_mobile, '9000000001')
assert.equal(d0.make_model, 'TATA PUNCH')
assert.equal(d0.idv, '650000')
assert.equal(d0.loss_type, 'Partial Loss')
assert.equal(d0.driver_name, '')
const reading = { fields: { driver_name: 'Read Name', insured_name: 'Read Owner' }, files: '', notes: ['Look here'], read_at: '' }
const withRead = { ...f, saved: { details: {}, cc: null, reading, status: 'draft' as const, error: null, sent_at: null, sent_count: 0, version: 1 } }
assert.equal(initialDetails(withRead).driver_name, 'Read Name')
assert.equal(initialDetails(withRead).insured_name, 'Test Owner', 'the tracker comes before the reading')
const typed = { ...withRead, saved: { ...withRead.saved, details: { driver_name: 'Typed', insured_name: '' } } }
assert.equal(initialDetails(typed).driver_name, 'Typed', 'typed value wins over the reading')
assert.equal(initialDetails(typed).insured_name, '', 'a box emptied by staff stays empty')
assert.equal(fillBlanks(full(f), { driver_name: 'Other', police_no: 'GD 5' }).driver_name, 'Driver <One>')
assert.equal(fillBlanks(full(f), { police_no: 'GD 5' }).police_no, 'GD 5')

// checks
assert.equal(problems(f, full(f)), '')
assert.match(problems(f, d0), /driver name, DL no\., policy start date, accident date and time, cause of loss, place of accident/)
assert.match(problems(facts({ insurance_type: 'TMI' }), full(f)), /Non-TMI/)
assert.match(problems(facts({ insurance_type: null }), full(f)), /Non-TMI/)
assert.match(problems(facts({ insurance: false }), full(f)), /only for active insurance cars/)
assert.match(problems(facts({ policy_no: ' ', estimate_amount: 0 }), full(f)), /policy no\., estimate amount/)
assert.match(problems(f, full(f), []), /insurance company’s email/)
assert.match(problems(f, full(f), ['service.techwheels.in']), /Check these addresses: service\.techwheels\.in/)
assert.match(problems(f, full(f, { accident_at: '2026-12-25T10:01' })), /in the future/)
assert.match(problems(f, full(f, { period_from: '2027-04-01' })), /before "policy valid till"/)
assert.match(problems(f, full(f, { insured_mobile: '12345' })), /10 digits/)
assert.match(problems(f, full(f, { idv: 'six lakh' })), /IDV must be an amount/)
assert.equal(problems(f, full(f, { idv: '6,50,000/-' })), '')
assert.match(problems({ ...f, documents: { doc_claim_form: file('cf.pdf') } }, full(f)), /Upload the estimate file/)
assert.match(problems({ ...f, documents: { doc_estimate: file('e.pdf') } }, full(f)), /Upload the claim form/)
assert.match(problems({ ...f, documents: { doc_claim_form: file('a.pdf', 11e6), doc_estimate: file('b.pdf', 9e6) } }, full(f)), /18 MB/)
assert.match(problems({ ...f, workshop: null }, full(f)), /Workshop details of branch Main/)
assert.match(problems({ ...f, workshop: { ...f.workshop!, pincode: null } }, full(f)), /missing: pincode/)
assert.deepEqual(intimationWarnings(f, full(f, { accident_at: '2026-03-01T10:00', dl_expiry: '2026-02-01' })).length, 2)
assert.deepEqual(intimationWarnings(withRead, full(f)), ['Look here'])
assert.equal(intimationConfirmReason(f), null)
assert.match(intimationConfirmReason(facts({ claim_intimation_no: 'C-9' }))!, /C-9/)
assert.match(intimationConfirmReason({ ...withRead, saved: { ...withRead.saved, status: 'unsure' } })!, /Sent folder/)

// from "Receive the car" (step 1): opens with its answers and may go before there is an estimate
const step1 = (over: Record<string, unknown> = {}): IntimationFacts => ({ ...facts({ estimate_amount: null }), step: 1, documents: { doc_claim_form: file('cf.pdf') }, receive: {
  owner_name: 'RC OWNER', customer_mobile: '9000000009', driver_name: 'RC DRIVER', dl_no: 'RJ14 20110012345', dl_valid_till: '2031-05-04', accident_date: '2026-12-20', accident_time: '18:40',
  accident_place: 'Tonk Road, Jaipur', accident_city: 'Jaipur', accident_state: 'Rajasthan', accident_pincode: '302018', cause_of_loss: 'Hit a pole', loss_types: ['own_damage', 'third_party'],
  police_case: 'yes', police_fir_no: '12/2026', police_fir_date: '2026-12-21', police_station: 'Sanganer', ...over } })
const s1 = initialDetails(step1())
assert.deepEqual([s1.insured_name, s1.insured_mobile, s1.insured_email, s1.driver_name, s1.dl_expiry, s1.accident_at, s1.place, s1.loss_type], ['RC OWNER', '9000000009', '', 'RC DRIVER', '2031-05-04',
  '2026-12-20T18:40', 'Tonk Road, Jaipur, Rajasthan, 302018', 'Own Damage, Third Party'])
assert.match(s1.police_no, /12\/2026.*Sanganer/)
assert.equal(problems(step1(), { ...s1, period_from: '2026-04-01' }), '')
assert.match(problems({ ...step1(), step: 2 }, { ...s1, period_from: '2026-04-01' }), /estimate amount[\s\S]*Upload the estimate file/)
assert.match(problems(step1({ loss_types: ['body_injury'] }), { ...s1, period_from: '2026-04-01' }), /who is hurt/)
assert.match(buildIntimationEmail(step1(), s1).text, /Estimated amount of loss: Will be sent after inspection/)
assert.equal(initialDetails(step1({ accident_time: '', police_case: 'no', loss_types: [] })).accident_at, '')
for (const n of ['claimIntimation.ts', 'reinspectionEmail.ts']) {
  assert.equal(readFileSync(new URL(`../mobile/src/lib/bodyshopMail/${n}`, import.meta.url), 'utf8'), readFileSync(new URL(`../supabase/functions/_shared/bodyshopMail/${n}`, import.meta.url), 'utf8'), 'the phone has the same mail')
}

// text
const m = buildIntimationEmail(f, full(f))
assert.equal(m.subject, 'CLAIM INTIMATION DETAILS OF RJ14XX0001, POLICY NUMBER - P/123, INSURED NAME - TEST OWNER')
const order = ['Name of The Insured', 'Insured e-mail ID: NA', 'DRIVER NAME & D.L. NO.: Driver <One> / RJ14 20200000001', 'Policy Number: P/123', 'Period of Insurance: 01/04/2026 to 31/03/2027',
  'Vehicle Number: RJ14XX0001', 'Date and time of loss/accident: 20/12/2026 14:05', 'Make & Model: TATA PUNCH', 'IDV( Rs): Rs 6,50,000', 'Cause of loss', 'Place of ACCIDENT', 'Police ROJNAMCHA', 'Details of Injury',
  'Spot Surveyor', 'Estimated amount of loss: Rs 1,25,000', 'WORKSHOP DETAILS', 'WORKSHOP NAME: WORKSHOP LTD', 'WORKSHOP ADDRESS: Plot 1, JAIPUR, RAJASTHAN', 'WORKSHOP PINCODE NO.: 302022', 'Contact Name', 'Workshop Mobile Number: 9000000003',
  'Workshop Email id', 'Other Contact No.', 'Landmark: GATE', 'Loss Type: Partial Loss', 'Intimator Name & Mobile No.: Asha / 9000000002', 'Attached: Claim form, Repair estimate']
let at = -1
for (const o of order) { const i = m.text.indexOf(o); assert.ok(i > at, `order: ${o}`); at = i }
assert.ok(m.html.includes('Driver &lt;One&gt;') && m.html.includes('pole &amp; turned') && !m.html.includes('<One>'), 'escaped')
assert.deepEqual(intimationAttachments(f).map((a) => a.filename), ['RJ14XX0001-claim-form.pdf', 'RJ14XX0001-estimate.pdf'])

// reading
const c = f.card
const r = cleanReading({ dl_name: 'Test Driver', form_driver_name: 'MR. TEST DRIVER', dl_no: 'rj14 20200000001', accident_date: '2026-12-20', accident_time: '14:05', idv: 650000, insured_mobile: '90000-00001', vehicle_no: 'RJ-14-XX-0001', policy_no: 'P 123', place: 'X', cause: 'Y', dl_expiry: '2026-02-31' }, c)
assert.equal(r.notes.length, 1, 'the time is always to be checked')
assert.equal(r.fields.accident_at, '2026-12-20T14:05')
assert.equal(r.fields.insured_mobile, '9000000001')
assert.ok(!('place' in r.fields) && !('cause' in r.fields), 'place and cause are never filled from handwriting')
assert.ok(!('dl_expiry' in r.fields), 'impossible dates are dropped')
assert.equal(r.fields.dl_no, 'RJ14 20200000001')
assert.ok(r.fields.driver_name)
const r2 = cleanReading({ dl_name: 'A', form_driver_name: 'B', vehicle_no: 'RJ14ZZ9999', policy_no: 'Q9', accident_date: '2026-12-20' }, c)
assert.equal(r2.notes.length, 4)
assert.ok(!('accident_at' in r2.fields), 'no time is made up')
const timeOf = (accident_time: string, accident_ampm: string | null = null) => cleanReading({ accident_date: '2026-12-20', accident_time, accident_ampm }, c).fields.accident_at
assert.equal(timeOf('8:00', 'pm'), '2026-12-20T20:00')
assert.equal(timeOf('08:00', 'am'), '2026-12-20T08:00')
assert.equal(timeOf('12:15', 'am'), '2026-12-20T00:15')
assert.equal(timeOf('12:15', 'pm'), '2026-12-20T12:15')
assert.equal(timeOf('8:00'), undefined, 'morning or evening is not guessed')
assert.equal(timeOf('25:00', 'am'), undefined)
const odd = cleanReading({ dl_name: 'A B', dl_no: 'XX00/01/LC/00000001', dl_expiry: '2033-01-01' }, c)
assert.ok(!odd.fields.dl_no && odd.notes.some((n) => /XX00\/01/.test(n)), 'an unusual licence number is typed by a person')
assert.ok(!odd.fields.dl_expiry && !odd.fields.driver_name, 'nor is anything else taken from it')
assert.ok(!r2.fields.driver_name, 'two different drivers: nobody is chosen')
assert.match(cleanReading({ insured_name: 'Someone Else' }, c).notes[0], /Someone Else/)
assert.deepEqual(cleanReading('garbage', c), { fields: {}, notes: [] })

assert.equal(mobile10('09000000001'), '9000000001')
assert.equal(mobile10('1234567890'), '')
assert.equal(nowInIndia(new Date('2026-12-25T20:00:00Z')), '2026-12-26T01:30')
console.log('claim intimation harness: all checks passed')
