// npx tsx scripts/bodyshop-tmi-intimation.harness.ts
// TMI claim intimation (DBL-0311): only what two readings and the check agree on is used.
import assert from 'node:assert/strict'
import { clock, combine, plain, statements } from '../supabase/functions/bodyshop-tmi-intimation/read.ts'

const card = { reg_number: 'RJ14 XX0001', policy_no: 'P/123' }
const raw = (o = {}) => ({ vehicle_no: 'RJ14XX0001', policy_no: 'P123', accident_date: '2026-12-21', accident_time: '6:30', accident_ampm: 'pm', place: 'Test Pulia', city: 'Jaipur',
  state: 'Rajasthan', pincode: '302029', cause: 'Front vehicle braked suddenly, our car touched it & a pickup hit us.', driver_name: 'Test Driver', dl_name: 'TEST DRIVER',
  damage: ['rear', 'front'], side_only: false, loss: 'partial', third_party: 'no', forms: 1, ...o })
const good = { description_ok: true, place_ok: true, damage_ok: true, wrong: null }

const r = combine(raw(), raw({ driver_name: 'Mr. Test Driver', place: 'TEST PULIA, near bridge' }), good, card)
assert.deepEqual(r.doubts, [])
assert.deepEqual(r.details, { accident_date: '2026-12-21', accident_time: '18:30', place: 'TEST PULIA', city: 'JAIPUR', state: 'RAJASTHAN', pincode: '302029', driver_name: 'TEST DRIVER',
  damage: ['front', 'rear'], loss: 'partial', third_party: 'no', description: 'Front vehicle braked suddenly our car touched it a pickup hit us' })

// every difference stops the car
for (const o of [{ accident_date: '2026-12-22' }, { accident_ampm: 'am' }, { place: 'Other Road' }, { city: 'Ajmer' }, { pincode: '302001' }, { driver_name: 'Somebody Else' }, { damage: ['front'] },
  { side_only: true }, { cause: null }, { vehicle_no: 'RJ14XX0002' }, { forms: 2 }]) {
  assert.equal(combine(raw(), raw(o), good, card).doubts.length, 1, JSON.stringify(o))
}
assert.equal(combine(raw({ dl_name: 'Another Person' }), raw(), good, card).doubts.length, 1)
for (const c of [null, {}, { ...good, description_ok: false, wrong: 'No pickup is written.' }, { ...good, damage_ok: 'yes' }]) assert.equal(combine(raw(), raw(), c, card).doubts.length, 1)

// missing in one reading, or not clearly said: left out, so the database rules ask for it
assert.equal(combine(raw(), raw({ accident_time: null }), good, card).details.accident_time, undefined)
assert.equal(combine(raw({ third_party: 'blank' }), raw(), good, card).details.third_party, undefined)
assert.equal(combine(raw(), raw({ third_party: 'yes' }), good, card).details.third_party, 'yes')
assert.deepEqual(combine({}, {}, null, card).details, {})

assert.deepEqual([clock('6:30', null), clock('12:05', 'am'), clock('12:05', 'pm'), clock('18:30', null), clock('25:00', 'pm'), clock('6.30', 'pm')], ['', '00:05', '12:05', '18:30', '', ''])
assert.equal(plain('a'.repeat(5) + ' ' + 'b'.repeat(10), 8), 'aaaaa')
assert.equal(statements({}), null)
console.log('ok bodyshop-tmi-intimation')
