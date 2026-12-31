// npx tsx scripts/bodyshop-tmi-intimation.harness.ts
// TMI claim intimation (DBL-0311, DBL-0312): only what both readings agree on is used.
import assert from 'node:assert/strict'
import { clock, combine, plain, sameName, samePlate, setPincode } from '../supabase/functions/bodyshop-tmi-intimation/read.ts'

const card = { reg_number: 'RJ14 XX0001', policy_no: 'P/123' }
const raw = (o = {}) => ({ vehicle_no: 'RJ14XX0001', policy_no: 'P123', accident_date: '2026-12-21', accident_time: '6:30', accident_ampm: 'pm', place: 'Test Pulia', city: 'Jaipur',
  state: 'Rajasthan', pincode: '302029', pincode_written: true, cause: 'Front vehicle braked suddenly, our car touched it & a pickup hit us.', driver_name: 'Test Driver', dl_name: 'TEST DRIVER',
  damage: ['rear', 'front'], loss: 'partial', third_party: 'no', forms: 1, ...o })
const good = { same: true, wrong: null }

const r = combine(raw(), raw({ driver_name: 'Mr. Test Driver', place: 'TEST PULIA, near bridge' }), good, card)
assert.deepEqual(r.doubts, [])
assert.deepEqual(r.details, { accident_date: '2026-12-21', accident_time: '18:30', place: 'TEST PULIA', city: 'JAIPUR', state: 'RAJASTHAN', pincode: '302029', driver_name: 'TEST DRIVER',
  damage: ['front', 'rear'], loss: 'partial', third_party: 'no', description: 'Front vehicle braked suddenly our car touched it a pickup hit us' })

// every difference stops the car
for (const o of [{ accident_date: '2026-12-22' }, { accident_ampm: 'am' }, { place: 'Other Pulia' }, { city: 'Ajmer' }, { pincode: '302001' }, { driver_name: 'Somebody Else' }, 
  { cause: null }, { vehicle_no: 'RJ14ZZ4567', policy_no: null }, { forms: 2 }]) {
  assert.equal(combine(raw(), raw(o), good, card).doubts.length, 1, JSON.stringify(o))
}
assert.equal(combine(raw({ dl_name: 'Another Person' }), raw(), good, card).doubts.length, 1)
for (const c of [null, {}, { same: false, wrong: 'No pickup in the second.' }, { same: 'yes' }]) assert.equal(combine(raw(), raw(), c, card).doubts.length, 1)

// a misread plate or name is still the same car and person; the form of another car is not
assert.deepEqual([samePlate('RJ26CB7988', 'RJ26CB7985'), samePlate('RJ14CL0479', 'RJ60CL0479'), samePlate('RJ60CC9340', 'RJ60CD3964'), samePlate('NEW', 'RJ60CD3964')], [true, true, false, false])
assert.deepEqual([sameName('RAM SINGH', 'Ram Kumar Singh'), sameName('KAILASH CHAND', 'KAILASH CHANO'), sameName('RAM KUMAR', 'RAM SINGH'), sameName('', '')], [true, true, false, false])
const near = combine(raw({ vehicle_no: 'RJ14XX0007', driver_name: 'Test Drivar' }), raw(), good, card)
assert.deepEqual([near.doubts, near.details.driver_name, near.notes.length], [[], 'TEST DRIVER', 1])
assert.deepEqual(combine(raw({ vehicle_no: 'NEW', policy_no: 'P/12345678' }), raw({ vehicle_no: null, policy_no: 'P12345678' }), good, { ...card, policy_no: 'P/12345678' }).doubts, [])
assert.equal(combine(raw({ vehicle_no: 'NEW' }), raw({ vehicle_no: 'NEW' }), good, card).doubts.length, 1)
assert.equal(combine(raw(), raw(), good, card, '2026-12-20').doubts.length, 1)

// sides: only what both readings name; the other ones are told
const some = combine(raw({ damage: ['front', 'roof'] }), raw({ damage: ['front', 'front_left'] }), good, card)
assert.deepEqual([some.details.damage, some.doubts, some.notes.length], [['front'], [], 1])
assert.equal(combine(raw({ damage: ['front'] }), raw({ damage: ['rear'] }), good, card).doubts.length, 1)
// no driver on the form: the licence, told to staff
const lic = combine(raw({ driver_name: null, pincode_written: false }), raw({ driver_name: null }), good, card)
assert.deepEqual([lic.details.driver_name, lic.doubts, lic.notes.length, lic.details.pincode], ['TEST DRIVER', [], 1, undefined])
// a pincode that is not on the form: two of three must agree, and what the reader remembered never counts alone
const pin = (found: unknown[], a = {}, b = {}) => {
  const [x, y] = [raw({ pincode: '302001', pincode_written: false, ...a }), raw({ pincode: '302001', pincode_written: false, ...b })]
  const res = combine(x, y, good, card)
  setPincode(res, x, y, found)
  return [res.details.pincode, res.doubts.length, res.notes.length]
}
assert.deepEqual(pin(['303012', '303012']), ['303012', 0, 1])
assert.deepEqual(pin(['303012', '302017']), [undefined, 1, 0])
assert.deepEqual(pin(['303012', null]), [undefined, 0, 0])
assert.deepEqual(pin([]), [undefined, 0, 0])
assert.deepEqual(pin([null, null]), [undefined, 0, 0])
assert.deepEqual(pin(['302001', '303012']), ['302001', 0, 1])
assert.deepEqual(pin(['302001', null], { pincode: '302017' }), [undefined, 0, 0])
assert.deepEqual(pin(['303012', '303012'], { pincode: '302029', pincode_written: true }), [undefined, 1, 0])

// a time at night is checked by staff: a mark on am / pm is easily read the wrong way round
const at = (t: string, m: string) => combine(raw({ accident_time: t, accident_ampm: m }), raw({ accident_time: t, accident_ampm: m }), good, card).doubts.length
assert.deepEqual([at('2:50', 'am'), at('2:50', 'pm'), at('11:00', 'pm'), at('10:59', 'pm'), at('5:59', 'am'), at('6:00', 'am')], [1, 0, 1, 0, 1, 0])

// missing in one reading, or not clearly said: left out, so the database rules ask for it
assert.equal(combine(raw(), raw({ accident_time: null }), good, card).details.accident_time, undefined)
assert.equal(combine(raw({ third_party: 'blank' }), raw(), good, card).details.third_party, undefined)
assert.equal(combine(raw(), raw({ third_party: 'yes' }), good, card).details.third_party, 'yes')
assert.deepEqual(combine({}, {}, null, card).details, {})

assert.deepEqual([clock('6:30', null), clock('12:05', 'am'), clock('12:05', 'pm'), clock('18:30', null), clock('25:00', 'pm'), clock('6.30', 'pm')], ['', '00:05', '12:05', '18:30', '', ''])
assert.equal(plain('a'.repeat(5) + ' ' + 'b'.repeat(10), 8), 'aaaaa')
console.log('ok bodyshop-tmi-intimation')
