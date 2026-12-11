/**
 * DRIVER-001 trip lifecycle harness.
 * Checks src/lib/driverTripStatus.ts against the SQL rules in the DBL-0197 migration,
 * and that the mobile copy is identical (web-mobile parity).
 * Run: npm run test:driver-trip-status
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  NEXT_STATUSES,
  DRIVER_TRIP_STATUSES,
  bookingStatusFor,
  canTransition,
  driverNextStep,
  istDateOf,
  isTripUnderway,
  minutesLate,
  missingProof,
  nextStatuses,
  proofRequiredFor,
  tripPhotoPath,
  tripProgress,
  tripStatusLabel,
  tripStatusPath,
  type DriverTripStatus,
  type DriverTripType,
} from '../src/lib/driverTripStatus.ts'
import { canMarkReadyForDrop, eventTitle, tripLabel } from '../src/lib/driverTripUi.ts'
import type { DriverTripBadge } from '../src/lib/api/driverTrips.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
let passes = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passes += 1
  } else {
    failures += 1
    console.error(`FAIL ${name}`, detail ?? '')
  }
}
function eq(name: string, a: unknown, b: unknown) {
  check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b })
}

const TYPES: DriverTripType[] = ['pickup', 'drop']

// 1. SQL parity: parse driver_trip_next_statuses() from the migration.
const migration = readFileSync(join(root, 'supabase/migrations/20261211210000_driver_module_DBL_0197.sql'), 'utf8')
const fnStart = migration.indexOf('FUNCTION public.driver_trip_next_statuses')
const fnBody = migration.slice(fnStart, migration.indexOf('$$;', fnStart))
for (const type of TYPES) {
  const start = fnBody.indexOf(`WHEN '${type}' THEN CASE p_status`)
  const end = fnBody.indexOf('ELSE ARRAY[]::text[] END', start)
  check(`sql block found for ${type}`, start >= 0 && end > start)
  const block = fnBody.slice(start, end)
  const sqlMap: Record<string, string[]> = {}
  for (const m of block.matchAll(/WHEN '(\w+)'\s+THEN ARRAY\[([^\]]*)\]/g)) {
    sqlMap[m[1]!] = [...m[2]!.matchAll(/'(\w+)'/g)].map((x) => x[1]!)
  }
  eq(`NEXT_STATUSES.${type} matches SQL`, NEXT_STATUSES[type], sqlMap)
}

// 2. SQL parity: booking status mapping.
const bsStart = migration.indexOf('FUNCTION public.driver_trip_booking_status')
const bsBody = migration.slice(bsStart, migration.indexOf('$$;', bsStart))
const sqlBooking = [...bsBody.matchAll(/p_trip_type = '(\w+)'\s+AND p_status = '(\w+)'\s+THEN '([^']+)'/g)]
check('sql booking mapping parsed', sqlBooking.length === 5, sqlBooking.length)
for (const [, type, status, label] of sqlBooking) {
  eq(`bookingStatusFor(${type},${status})`, bookingStatusFor(type as DriverTripType, status as DriverTripStatus), label)
}
for (const type of TYPES) {
  for (const s of DRIVER_TRIP_STATUSES) {
    const inSql = sqlBooking.some(([, t, st]) => t === type && st === s)
    if (!inSql) eq(`bookingStatusFor(${type},${s}) is null`, bookingStatusFor(type, s), null)
  }
}

// 3. Happy path is reachable step by step and ends in completed.
for (const type of TYPES) {
  const path = tripStatusPath(type)
  eq(`${type} path ends completed`, path[path.length - 1], 'completed')
  for (let i = 1; i < path.length - 1; i += 1) {
    const from = path[i]!
    const to = path[i + 1]!
    check(`${type}: ${from} -> ${to} allowed`, canTransition(type, from, to))
    eq(`${type}: driverNextStep(${from})`, driverNextStep(type, from), to)
  }
  eq(`${type}: pending has no driver step`, driverNextStep(type, 'pending'), null)
  eq(`${type}: completed is terminal`, nextStatuses(type, 'completed'), [])
  eq(`${type}: cancelled is terminal`, nextStatuses(type, 'cancelled'), [])
  check(`${type}: decline allowed`, canTransition(type, 'assigned', 'pending'))
  check(`${type}: no skipping`, !canTransition(type, 'assigned', 'completed'))
  eq(`${type}: progress start`, tripProgress(type, 'pending'), 0)
  eq(`${type}: progress end`, tripProgress(type, 'completed'), 1)
  for (const s of DRIVER_TRIP_STATUSES) {
    check(`${type}/${s} label`, tripStatusLabel(type, s).length > 0 && tripStatusLabel(type, s) !== s)
  }
}
check('drop skips en_route', !tripStatusPath('drop').includes('en_route'))
check('pickup underway at reached', isTripUnderway('pickup', 'reached'))
check('drop not underway when accepted', !isTripUnderway('drop', 'accepted'))

// 4. Proof gates match the SQL transition rules.
eq('pickup inspected proof', proofRequiredFor('pickup', 'inspected'), { photos: ['front', 'rear', 'left', 'right'], odometer: true, signature: false })
eq('drop inspected proof', proofRequiredFor('drop', 'inspected'), { photos: ['front', 'rear', 'left', 'right'], odometer: true, signature: false })
eq('pickup in_transit needs signature', proofRequiredFor('pickup', 'in_transit').signature, true)
eq('drop in_transit no signature', proofRequiredFor('drop', 'in_transit').signature, false)
eq('drop completed needs signature', proofRequiredFor('drop', 'completed').signature, true)
eq('pickup completed no signature', proofRequiredFor('pickup', 'completed').signature, false)
eq('missing all', missingProof('pickup', 'inspected', { photoTypes: [] }), ['front photo', 'rear photo', 'left photo', 'right photo', 'odometer reading'])
eq('missing none', missingProof('pickup', 'inspected', { photoTypes: ['front', 'rear', 'left', 'right'], odometer: 0 }), [])
eq('missing signature', missingProof('drop', 'completed', { photoTypes: [], signedName: ' ' }), ['customer signature', 'name of person signing'])
check('sql gate: four sides', /ARRAY\['front', 'rear', 'left', 'right'\]/.test(migration))
check('sql gate: signature on pickup in_transit / drop completed',
  migration.includes("(v_trip.trip_type = 'pickup' AND p_to_status = 'in_transit')")
  && migration.includes("(v_trip.trip_type = 'drop' AND p_to_status = 'completed')"))

// 5. Photo path satisfies storage RLS (first segment = dealer) and RPC path check.
const p = tripPhotoPath({ dealerCode: ' 3000840 ', tripId: 42, stage: 'drop', photoType: 'signature', ext: '.PNG', now: 1, nonce: 'abc' })
eq('photo path', p, '3000840/driver-trips/42/drop/signature_1_abc.png')
check('photo path has rpc marker', p.includes('/driver-trips/42/'))
let threw = false
try { tripPhotoPath({ dealerCode: '', tripId: 1, stage: 'pickup', photoType: 'front' }) } catch { threw = true }
check('photo path needs dealer', threw)

// 6. IST helpers.
eq('istDateOf late UTC', istDateOf('2026-12-11T20:00:00Z'), '2026-12-12')
eq('istDateOf early UTC', istDateOf('2026-12-11T10:00:00Z'), '2026-12-11')
eq('istDateOf null', istDateOf(null), null)
eq('minutesLate', minutesLate('2026-12-11T10:00:00+05:30', '2026-12-11T10:25:00+05:30'), 25)
eq('minutesLate unscheduled', minutesLate(null, '2026-12-11T10:00:00Z'), null)

// 7. Web/mobile copies identical apart from the header cross-reference.
const stripHeader = (s: string) => s.replace(/^\/\*\*[\s\S]*?\*\/\n/, '')
const web = readFileSync(join(root, 'src/lib/driverTripStatus.ts'), 'utf8')
const mobile = readFileSync(join(root, 'mobile/src/lib/driverTripStatus.ts'), 'utf8')
check('mobile copy identical to web', stripHeader(web) === stripHeader(mobile))

// 8. Web display rules (Phase 4).
const leg = (id: number, trip_type: DriverTripType, status: DriverTripStatus, extra: Partial<DriverTripBadge> = {}): DriverTripBadge => ({
  id, trip_type, status, booking_id: 1, reception_entry_id: null, driver_employee_code: null, driver_name: null,
  scheduled_at: null, ready_for_drop_at: null, completed_at: null, updated_at: '2026-12-11T00:00:00Z', ...extra,
})
check('ready: no legs', !canMarkReadyForDrop([]))
check('ready: pickup still on the road', !canMarkReadyForDrop([leg(1, 'pickup', 'in_transit'), leg(2, 'drop', 'pending')]))
check('ready: pickup done, drop waiting', canMarkReadyForDrop([leg(1, 'pickup', 'completed'), leg(2, 'drop', 'pending')]))
check('ready: pickup done, no drop leg yet', canMarkReadyForDrop([leg(1, 'pickup', 'completed')]))
check('ready: drop-only booking', canMarkReadyForDrop([leg(2, 'drop', 'pending')]))
check('ready: already released', !canMarkReadyForDrop([leg(2, 'drop', 'assigned', { ready_for_drop_at: '2026-12-11T05:00:00Z' })]))
check('ready: cancelled pickup + live drop', canMarkReadyForDrop([leg(1, 'pickup', 'cancelled'), leg(2, 'drop', 'pending')]))
check('ready: newer pickup leg wins', !canMarkReadyForDrop([leg(1, 'pickup', 'cancelled'), leg(3, 'pickup', 'en_route'), leg(2, 'drop', 'pending')]))
eq('label: drop waiting', tripLabel({ trip_type: 'drop', status: 'pending', ready_for_drop_at: null, driver_employee_code: null }), 'Waiting for vehicle')
eq('label: drop ready no driver', tripLabel({ trip_type: 'drop', status: 'pending', ready_for_drop_at: 'x', driver_employee_code: null }), 'Ready — needs driver')
eq('label: pickup on the way', tripLabel({ trip_type: 'pickup', status: 'en_route', ready_for_drop_at: null, driver_employee_code: 'D1' }), 'On the way')
eq('event: status change', eventTitle('pickup', { event_type: 'status_change', from_status: 'reached', to_status: 'inspected', metadata: {} }), 'Inspected')
eq('event: photo', eventTitle('pickup', { event_type: 'photo_added', from_status: 'reached', to_status: 'reached', metadata: { photo_type: 'front' } }), 'Photo added (front)')
eq('event: assigned', eventTitle('drop', { event_type: 'driver_assigned', from_status: 'pending', to_status: 'assigned', metadata: { driver_name: 'Ramesh' } }), 'Driver assigned: Ramesh')
const eventTypes = (migration.match(/driver_trip_events_type_chk CHECK \(event_type IN \(([^)]*)\)/) ?? [])[1] ?? ''
for (const t of ['status_change', 'photo_added', 'driver_assigned', 'driver_unassigned', 'ready_for_drop']) {
  check(`event type ${t} exists in SQL`, eventTypes.includes(`'${t}'`))
}
eq('event: ready', eventTitle('drop', { event_type: 'ready_for_drop', from_status: 'pending', to_status: 'pending', metadata: {} }), 'Vehicle ready for drop')

console.log(`driver-trip-status harness: ${passes} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
