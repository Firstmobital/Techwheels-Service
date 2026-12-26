// npx tsx scripts/bodyshop-tmi-intimation.harness.ts
// TMI claim intimation (DBL-0311): only what two readings and the check agree on is used.
import assert from 'node:assert/strict'
import { clock, combine, plain, sameName, samePlate, statements } from '../supabase/functions/bodyshop-tmi-intimation/read.ts'

const card = { reg_number: 'RJ14 XX0001', policy_no: 'P/123' }
const raw = (o = {}) => ({ vehicle_no: 'RJ14XX0001', policy_no: 'P123', accident_date: '2026-12-21', accident_time: '6:30', accident_ampm: 'pm', place: 'Test Pulia', city: 'Jaipur',
  state: 'Rajasthan', pincode: '302029', cause: 'Front vehicle braked suddenly, our car touched it & a pickup hit us.', driver_name: 'Test Driver', dl_name: 'TEST DRIVER',
  damage: ['rear', 'front'], loss: 'partial', third_party: 'no', forms: 1, ...o })
const good = { description_ok: true, place_ok: true, wrong: null }

const r = combine(raw(), raw({ driver_name: 'Mr. Test Driver', place: 'TEST PULIA, near bridge' }), good, card)
assert.deepEqual(r.doubts, [])
assert.deepEqual(r.details, { accident_date: '2026-12-21', accident_time: '18:30', place: 'TEST PULIA', city: 'JAIPUR', state: 'RAJASTHAN', pincode: '302029', driver_name: 'TEST DRIVER',
  damage: ['front', 'rear'], loss: 'partial', third_party: 'no', description: 'Front vehicle braked suddenly our car touched it a pickup hit us' })

// every difference stops the car
for (const o of [{ accident_date: '2026-12-22' }, { accident_ampm: 'am' }, { place: 'Other Road' }, { city: 'Ajmer' }, { pincode: '302001' }, { driver_name: 'Somebody Else' }, 
  { cause: null }, { vehicle_no: 'RJ14ZZ4567', policy_no: null }, { forms: 2 }]) {
  assert.equal(combine(raw(), raw(o), good, card).doubts.length, 1, JSON.stringify(o))
}
assert.equal(combine(raw({ dl_name: 'Another Person' }), raw(), good, card).doubts.length, 1)
for (const c of [null, {}, { ...good, description_ok: false, wrong: 'No pickup is written.' }, { ...good, place_ok: 'yes' }]) assert.equal(combine(raw(), raw(), c, card).doubts.length, 1)

// a misread plate or name is still the same car and person; the form of another car is not
assert.deepEqual([samePlate('RJ26CB7988', 'RJ26CB7985'), samePlate('RJ14CL0479', 'RJ60CL0479'), samePlate('RJ60CC9340', 'RJ60CD3964'), samePlate('NEW', 'RJ60CD3964')], [true, true, false, false])
assert.deepEqual([sameName('RAM SINGH', 'Ram Kumar Singh'), sameName('KAILASH CHAND', 'KAILASH CHANO'), sameName('RAM KUMAR', 'RAM SINGH'), sameName('', '')], [true, true, false, false])
const near = combine(raw({ vehicle_no: 'RJ14XX0007', driver_name: 'Test Drivar' }), raw(), good, card)
assert.deepEqual([near.doubts, near.details.driver_name, near.notes.length], [[], 'TEST DRIVER', 1])
assert.deepEqual(combine(raw({ vehicle_no: 'NEW', policy_no: 'P/12345678' }), raw({ vehicle_no: null, policy_no: 'P12345678' }), good, { ...card, policy_no: 'P/12345678' }).doubts, [])
assert.equal(combine(raw({ vehicle_no: 'NEW' }), raw({ vehicle_no: 'NEW' }), good, card).doubts.length, 1)
assert.equal(combine(raw(), raw(), good, card, [], '2026-12-20').doubts.length, 1)

// sides: named on the form in both readings, or seen in two of three readings of the photos
const none = { damage: [] }
assert.deepEqual(combine(raw(none), raw(none), good, card, [{ damage: ['front', 'roof'] }, { damage: ['front', 'front_left'] }, { damage: ['front_left', 'door'] }]).details.damage, ['front', 'front_left'])
assert.equal(combine(raw(none), raw(), good, card, [{ damage: ['front'] }, none, none]).details.damage, undefined)

// missing in one reading, or not clearly said: left out, so the database rules ask for it
assert.equal(combine(raw(), raw({ accident_time: null }), good, card).details.accident_time, undefined)
assert.equal(combine(raw({ third_party: 'blank' }), raw(), good, card).details.third_party, undefined)
assert.equal(combine(raw(), raw({ third_party: 'yes' }), good, card).details.third_party, 'yes')
assert.deepEqual(combine({}, {}, null, card).details, {})

assert.deepEqual([clock('6:30', null), clock('12:05', 'am'), clock('12:05', 'pm'), clock('18:30', null), clock('25:00', 'pm'), clock('6.30', 'pm')], ['', '00:05', '12:05', '18:30', '', ''])
assert.equal(plain('a'.repeat(5) + ' ' + 'b'.repeat(10), 8), 'aaaaa')
assert.equal(statements({}), null)
console.log('ok bodyshop-tmi-intimation')
