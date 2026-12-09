import assert from 'node:assert/strict'
import {
  advisoryAgeingFromDoMailboxTouch,
  calendarAgeDaysFromEmailTouch,
  fmtMailboxIngestLabel,
  fmtMailboxReceivedLabel,
  resolveMailboxEmailTouch,
} from '../src/lib/insuranceReconEmailReceived.ts'

const touch = resolveMailboxEmailTouch({
  received_at: '2026-12-04T17:06:00+05:30',
  precision: 'instant',
})
assert.equal(touch.received_date_ist, '2026-12-04')
assert.match(fmtMailboxReceivedLabel(touch), /IST/)

assert.equal(fmtMailboxReceivedLabel(resolveMailboxEmailTouch({})), 'Unknown')
assert.match(fmtMailboxIngestLabel('2026-12-04T17:24:00+05:30') ?? '', /\(ingest\)/)

const dayOnly = fmtMailboxReceivedLabel({
  received_at: '2026-10-01T12:00:00+05:30',
  precision: 'date_only',
  received_date_ist: '2026-10-01',
  ingest_at: null,
})
assert.match(dayOnly, /date only/)
assert.doesNotMatch(dayOnly, /12:00/)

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