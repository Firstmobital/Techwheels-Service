/**
 * driverTripUi.ts — display helpers for driver trip screens on the web (DRIVER-001 Phase 4).
 */
import type { DriverTrip, DriverTripBadge } from './api/driverTrips'
import { dropWaitingLabel, isTripClosed, tripStatusLabel, type DriverTripStatus } from './driverTripStatus'

export function formatIst(iso: string | null | undefined): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' })
}

/** One-line title for a timeline event. */
export function eventTitle(
  tripType: DriverTrip['trip_type'],
  e: { event_type: string; from_status: string | null; to_status: string | null; metadata: Record<string, unknown> },
): string {
  const to = e.to_status ? tripStatusLabel(tripType, e.to_status as DriverTripStatus) : ''
  if (e.metadata?.voice_note_id) return 'Spoken remark'
  switch (e.event_type) {
    case 'status_change':
      return to
    case 'photo_added':
      return `Photo added${e.metadata?.photo_type ? ` (${String(e.metadata.photo_type)})` : ''}`
    case 'driver_assigned':
      return `Driver assigned${e.metadata?.driver_name ? `: ${String(e.metadata.driver_name)}` : ''}${e.metadata?.source === 'pickup_driver' ? ' (did the pickup)' : ''}`
    case 'driver_unassigned':
      return e.from_status === 'assigned' && !e.metadata?.driver_employee_code ? 'Driver removed / declined' : 'Driver removed'
    case 'ready_for_drop':
      return e.metadata?.source === 'mechanical_floor' ? 'Vehicle ready for drop (work completed on floor)' : 'Vehicle ready for drop'
    case 'synced':
      return e.metadata?.inward ? 'Reception entry done' : 'Synced'
    default: {
      if (e.metadata?.work_opened_again) return 'Work opened again on floor, drop waits'
      const name = e.event_type.replace(/_/g, ' ')
      return `${name.charAt(0).toUpperCase()}${name.slice(1)}${to && e.from_status !== e.to_status ? ` → ${to}` : ''}`
    }
  }
}

export function tripLabel(trip: Pick<DriverTrip, 'trip_type' | 'status' | 'ready_for_drop_at' | 'driver_employee_code'>): string {
  if (trip.trip_type === 'drop' && trip.status === 'pending') return dropWaitingLabel(trip.ready_for_drop_at, !!trip.driver_employee_code)
  return tripStatusLabel(trip.trip_type, trip.status)
}

/** Newest non-cancelled leg of each type (cancelled only if nothing else). */
export function currentLegs(legs: DriverTripBadge[]): DriverTripBadge[] {
  const out: DriverTripBadge[] = []
  for (const type of ['pickup', 'drop'] as const) {
    const ofType = legs.filter((l) => l.trip_type === type).sort((a, b) => b.id - a.id)
    const live = ofType.find((l) => l.status !== 'cancelled') ?? ofType[0]
    if (live) out.push(live)
  }
  return out
}

export function legLabel(leg: DriverTripBadge): string {
  if (leg.trip_type === 'drop' && leg.status === 'pending') return dropWaitingLabel(leg.ready_for_drop_at, !!leg.driver_employee_code)
  return tripStatusLabel(leg.trip_type, leg.status)
}

/**
 * "Ready for drop" applies once the vehicle is at the workshop (pickup leg
 * completed, or no pickup leg) and the drop leg is not yet released.
 */
export function canMarkReadyForDrop(legs: DriverTripBadge[] | undefined): boolean {
  if (!legs || legs.length === 0) return false
  const current = currentLegs(legs)
  const pickup = current.find((l) => l.trip_type === 'pickup')
  const drop = current.find((l) => l.trip_type === 'drop')
  if (drop && (drop.ready_for_drop_at || drop.status === 'cancelled' || isTripClosed(drop.status))) return false
  if (pickup && pickup.status !== 'completed' && pickup.status !== 'cancelled') return false
  return Boolean(drop || pickup?.status === 'completed')
}
