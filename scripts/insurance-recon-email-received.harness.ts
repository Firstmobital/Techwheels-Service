import assert from 'node:assert/strict'
import {
  advisoryAgeingFromDoMailboxTouch,
  calendarAgeDaysFromEmailTouch,
  fmtInsuranceEmailReceivedIst,
  resolveMailboxEmailTouch,
} from '../src/lib/insuranceReconEmailReceived.ts'

const touch = resolveMailboxEmailTouch({
  received_at: '2026-12-04T17:06:00+05:30',
  precision: 'instant',
})
assert.equal(touch.received_date_ist, '2026-12-04')
assert.match(fmtInsuranceEmailReceivedIst(touch.received_at, 'instant', null), /IST/)

const ingestOnly = fmtInsuranceEmailReceivedIst(null, 'unknown', '2026-12-04T17:24:00+05:30')
assert.match(ingestOnly, /\(ingest\)/)

const ageing = advisoryAgeingFromDoMailboxTouch({
  received_at: '2026-11-01T10:00:00+05:30',
  received_date_ist: '2026-11-01',
  precision: 'instant',
  ingest_at: null,
})
assert.ok(ageing.days != null && ageing.days >= 30)

assert.equal(
  calendarAgeDaysFromEmailTouch({ received_at: null, received_date_ist: '2026-12-01' }),
  calendarAgeDaysFromEmailTouch({ received_at: '2026-12-01T23:59:00+05:30', received_date_ist: '2026-12-01' }),
)

console.log('insurance-recon-email-received.harness: ok')