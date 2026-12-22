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
import { canMoveTrip, groupOf, isReadyDrop, moveBlocked, openTripCount, pickupNote } from '../src/lib/driverBoard.ts'
import { canMarkReadyForDrop, eventTitle, tripLabel } from '../src/lib/driverTripUi.ts'
import type { DriverTripBadge } from '../src/lib/api/driverTrips.ts'
import {
  DRIVER_TRIP_TEMPLATES,
  buildTemplateParams,
  formatIstSlot,
  notifyKindFor,
  renderTemplateBody,
  templateParamCount,
  toWhatsAppTo,
} from '../supabase/functions/driver-trip-notify/messages.ts'
import { DRIVER_TRIP_WA_TEMPLATES } from '../src/lib/api/driverTripWhatsApp.ts'
import {
  DRIVER_ON_TIME_GRACE_MINUTES,
  formatMinutes,
  formatPct,
  incentiveRows,
  istMonthRange,
  istRangeForPreset,
  normalizeDriverTripReport,
  onTimePct,
} from '../src/lib/driverTripReport.ts'
import { readRoute } from '../supabase/functions/driver-route-distance/route.ts'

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

// 9. Customer WhatsApp (Phase 5, DBL-0199).
const waSql = readFileSync(join(root, 'supabase/migrations/20261211230000_driver_trip_whatsapp_DBL_0199.sql'), 'utf8')
const sqlMap = [...waSql.matchAll(/WHEN p_trip_type = '(\w+)' AND p_event_type = '(\w+)' AND p_to_status = '(\w+)'\s*THEN '(\w+)'/g)]
eq('SQL maps 5 events', sqlMap.length, 5)
for (const [, tt, et, ts, kind] of sqlMap) eq(`TS mapping = SQL for ${tt}/${et}/${ts}`, notifyKindFor(tt!, et!, ts!), kind)
const allEventTypes = ['created', 'status_change', 'driver_assigned', 'driver_unassigned', 'scheduled', 'ready_for_drop', 'photo_added', 'cancelled', 'synced', 'note']
let extra = 0
for (const tt of ['pickup', 'drop']) for (const et of allEventTypes) for (const st of DRIVER_TRIP_STATUSES) {
  const k = notifyKindFor(tt, et, st)
  if (k && !sqlMap.some(([, a, b, c]) => a === tt && b === et && c === st)) extra++
}
eq('TS maps nothing the SQL does not', extra, 0)

const seeded = [...waSql.matchAll(/\(\s*'(driver_\w+_v1)', '[^']*', 'UTILITY', 'en', 'draft', NULL,\s*\$b\$([\s\S]*?)\$b\$/g)]
eq('SQL seeds 5 templates', seeded.length, 5)
const seededNames = seeded.map((m) => m[1]).sort()
eq('edge template names = SQL seed', DRIVER_TRIP_TEMPLATES.map((t) => t.name).sort(), seededNames)
eq('web template names = SQL seed', DRIVER_TRIP_WA_TEMPLATES.map((t) => t.name).sort(), seededNames)
eq('SQL mapping targets = seeded names', [...new Set(sqlMap.map((m) => m[4]))].sort(), seededNames)
const ctx = { customerName: 'Rahul Sharma', regNumber: 'RJ14AB1234', driverName: 'Ramesh Kumar', driverMobile: '+91 98765 43210', fallbackPhone: '0141-2345678', scheduledAt: '2026-12-12T05:00:00Z', signedName: 'Anita' }
for (const [, name, body] of seeded) {
  const params = buildTemplateParams(name as Parameters<typeof buildTemplateParams>[0], ctx)
  eq(`${name}: params = {{n}} count`, params.length, templateParamCount(body!))
  check(`${name}: renders without leftovers`, !/\{\{\d+\}\}/.test(renderTemplateBody(body!, params)))
  check(`${name}: no empty params`, params.every((p) => p.trim().length > 0))
}
eq('assigned params', buildTemplateParams('driver_pickup_assigned_v1', ctx), ['Rahul Sharma', 'RJ14AB1234', 'Ramesh Kumar', '9876543210', '12 Dec, 10:30 am'])
eq('driver mobile missing -> service centre number', buildTemplateParams('driver_pickup_on_the_way_v1', { ...ctx, driverMobile: null })[3], '0141-2345678')
eq('no numbers at all', buildTemplateParams('driver_pickup_on_the_way_v1', { ...ctx, driverMobile: null, fallbackPhone: null })[3], 'service centre')
eq('delivered signer fallback', buildTemplateParams('driver_drop_delivered_v1', { ...ctx, signedName: null })[2], 'Rahul Sharma')
eq('unscheduled pickup time', formatIstSlot(null), 'time to be confirmed')
eq('phone +91 spaced', toWhatsAppTo('+91 98765 43210'), '919876543210')
eq('phone leading 0', toWhatsAppTo('09876543210'), '919876543210')
eq('phone landline rejected', toWhatsAppTo('01412345678'), null)
eq('phone short rejected', toWhatsAppTo('98765'), null)

// ── Phase 6: driver reports (DBL-0201) ──
const reportWeb = readFileSync(join(root, 'src/lib/driverTripReport.ts'), 'utf8')
const reportMobile = readFileSync(join(root, 'mobile/src/lib/driverTripReport.ts'), 'utf8')
eq('driverTripReport.ts web = mobile', reportWeb === reportMobile, true)
const reportSql = readFileSync(join(root, 'supabase/migrations/20261212100000_driver_trip_report_DBL_0201.sql'), 'utf8')
const sqlGraceDefaults = [...reportSql.matchAll(/p_grace_minutes integer DEFAULT (\d+)/g)].map((m) => Number(m[1]))
check('SQL declares a grace default', sqlGraceDefaults.length >= 2, sqlGraceDefaults)
check('SQL grace defaults = TS default', sqlGraceDefaults.every((n) => n === DRIVER_ON_TIME_GRACE_MINUTES), sqlGraceDefaults)
const mySummaryGrace = reportSql.match(/driver_trip_report_core\(p_from, p_to, NULL, (\d+), v_code, false\)/)
eq('driver_my_trip_summary grace = TS default', Number(mySummaryGrace?.[1]), DRIVER_ON_TIME_GRACE_MINUTES)

// 2026-12-11 20:00 UTC is already 12 Dec in IST (Saturday)
const late = new Date('2026-12-11T20:00:00Z')
eq('today preset uses IST date', istRangeForPreset('today', late), { from: '2026-12-12', to: '2026-12-12' })
eq('this-week starts Monday', istRangeForPreset('this-week', late), { from: '2026-12-07', to: '2026-12-12' })
eq('this-week on a Sunday', istRangeForPreset('this-week', new Date('2026-12-13T06:00:00Z')), { from: '2026-12-07', to: '2026-12-13' })
eq('this-week on a Monday', istRangeForPreset('this-week', new Date('2026-12-07T06:00:00Z')), { from: '2026-12-07', to: '2026-12-07' })
eq('this-month runs to today', istRangeForPreset('this-month', late), { from: '2026-12-01', to: '2026-12-12' })
eq('last-month is whole month', istRangeForPreset('last-month', late), { from: '2026-11-01', to: '2026-11-30' })
eq('last-month across a year', istRangeForPreset('last-month', new Date('2027-01-05T06:00:00Z')), { from: '2026-12-01', to: '2026-12-31' })
eq('custom ok', istRangeForPreset('custom', late, '2026-12-01', '2026-12-05'), { from: '2026-12-01', to: '2026-12-05' })
eq('custom reversed -> null', istRangeForPreset('custom', late, '2026-12-05', '2026-12-01'), null)
eq('custom incomplete -> null', istRangeForPreset('custom', late, '2026-12-05', null), null)
eq('Feb month range (leap)', istMonthRange(new Date('2028-02-10T06:00:00Z')), { from: '2028-02-01', to: '2028-02-29' })
eq('onTimePct none eligible', onTimePct(0, 0), null)
eq('onTimePct rounds', onTimePct(2, 3), 67)
eq('formatPct null', formatPct(null), '—')
eq('formatPct value', formatPct(67), '67%')
eq('formatMinutes null', formatMinutes(null), '—')
eq('formatMinutes short', formatMinutes(45), '45m')
eq('formatMinutes hours', formatMinutes(125), '2h 05m')
const emptyReport = normalizeDriverTripReport(null)
eq('normalize null -> zero summary', [emptyReport.summary.trips, emptyReport.summary.avg_pickup_tat_min, emptyReport.by_driver.length], [0, null, 0])
const sampleReport = normalizeDriverTripReport({
  from: '2026-12-01', to: '2026-12-10', grace_minutes: 30,
  summary: { trips: '7', completed: 4 },
  by_driver: [{ code: 'DRV1', name: 'Ramesh Kumar', trips: 3, completed: 2, pickups_completed: 1, drops_completed: 1, cancelled: 0, on_time_eligible: 2, on_time: 1, duty_days: 2, duty_km: 60, trip_km: 30, missing_proof: 1 }],
})
eq('normalize coerces numeric strings', sampleReport.summary.trips, 7)
const inc = incentiveRows(sampleReport)
eq('incentive rows', inc, [{ period_from: '2026-12-01', period_to: '2026-12-10', employee_code: 'DRV1', driver_name: 'Ramesh Kumar', trips_completed: 2, pickups_completed: 1, drops_completed: 1, cancelled: 0, on_time_eligible: 2, on_time: 1, on_time_pct: 50, duty_days: 2, duty_km: 60, trip_km: 30, missing_proof_trips: 1 }])
check('incentive export has no payout column', !Object.keys(inc[0]!).some((k) => /pay|amount|incentive_rs|rupee/i.test(k)))

// Google road KM answers (DBL-0255)
eq('route metres', readRoute(200, { routes: [{ distanceMeters: 12340 }] }), { status: 'done', metres: 12340 })
eq('route of zero metres (Google leaves the field out)', readRoute(200, { routes: [{}] }), { status: 'done', metres: 0 })
eq('no road found', readRoute(200, {}).status, 'failed')
eq('wrong key is not retried', readRoute(403, { error: { message: 'denied' } }), { status: 'failed', error: 'Google 403: denied' })
eq('Google busy is retried', [readRoute(429, null).status, readRoute(503, null).status], ['retry', 'retry'])

// Pickup & drop board (DBL-0256)
{
  const b = (o: object) => ({ id: 1, trip_type: 'pickup', status: 'pending', ready_for_drop_at: null, reception_entry_id: null, driver_employee_code: null, ...o }) as Parameters<typeof groupOf>[0]
  eq('board groups', [
    b({}), b({ trip_type: 'drop' }), b({ trip_type: 'drop', ready_for_drop_at: 'x' }), b({ status: 'assigned' }), b({ status: 'in_transit' }),
    b({ status: 'completed' }), b({ reception_entry_id: 5 }), b({ status: 'in_transit', reception_entry_id: 5 }),
  ].map(groupOf), ['unassigned', 'waiting', 'unassigned', 'to_start', 'on_road', 'done', 'arrived', 'done'])
  eq('green card', [b({ trip_type: 'drop', ready_for_drop_at: 'x' }), b({ trip_type: 'drop' }), b({ trip_type: 'drop', status: 'completed', ready_for_drop_at: 'x' })].map(isReadyDrop), [true, false, false])
  eq('movable until pickup done', ['assigned', 'en_route', 'inspected', 'in_transit', 'completed'].map((s) => canMoveTrip(b({ status: s, driver_employee_code: 'A' }))), [true, true, true, false, false])
  const held = [b({ status: 'assigned', driver_employee_code: 'A' }), b({ status: 'in_transit', driver_employee_code: 'A' }),
    b({ trip_type: 'drop', driver_employee_code: 'A' }), b({ status: 'assigned', driver_employee_code: 'A', reception_entry_id: 5 }), b({ status: 'completed', driver_employee_code: 'A' })]
  eq('open trips of a driver', openTripCount(held, 'A'), 2)
  check('third trip blocked', /already has 2/.test(moveBlocked(b({}), 'A', 2) ?? ''))
  eq('second trip allowed, removal allowed', [moveBlocked(b({}), 'A', 1), moveBlocked(b({ status: 'assigned', driver_employee_code: 'A' }), '', 9)], [null, null])
  check('no removal after pickup', /Pickup is done/.test(moveBlocked(b({ status: 'in_transit', driver_employee_code: 'A' }), '', 0) ?? ''))
  const leg = { booking_id: null, reception_entry_id: 5, driver_name: 'VIKAS', status: 'completed' as const }
  eq('pickup name on the drop card', [
    pickupNote({ booking_id: null, reception_entry_id: 5 }, [leg]), pickupNote({ booking_id: 7, reception_entry_id: null }, [leg]), pickupNote({ booking_id: null, reception_entry_id: 6 }, [leg]),
  ], ['Picked up by VIKAS', 'Drop only', 'Pickup driver not recorded'])
}

console.log(`driver-trip-status harness: ${passes} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
