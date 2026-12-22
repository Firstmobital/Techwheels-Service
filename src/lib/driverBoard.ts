/**
 * driverBoard.ts — rules for the pickup & drop board (DRIVER-001 Phase 10). Pure, no imports with side effects.
 * The database enforces the same rules (DBL-0256): driver_max_open_trips(), driver_trip_can_reassign().
 */
import type { DriverTrip } from './api/driverTrips'
import { canReassign, isTripClosed } from './driverTripStatus'

/** Open trips one driver may hold at a time. */
export const MAX_OPEN_TRIPS = 2

export type TripGroup = 'unassigned' | 'to_start' | 'on_road' | 'waiting' | 'arrived' | 'done' | 'cancelled'

type BoardTrip = Pick<DriverTrip, 'id' | 'trip_type' | 'status' | 'ready_for_drop_at' | 'reception_entry_id' | 'driver_employee_code'>

/** Reception already has this car, so its pickup is over. */
export function carAtReception(t: Pick<DriverTrip, 'trip_type' | 'reception_entry_id'>): boolean {
  return t.trip_type === 'pickup' && t.reception_entry_id !== null
}

export function groupOf(t: BoardTrip): TripGroup {
  if (t.status === 'completed') return 'done'
  if (t.status === 'cancelled') return 'cancelled'
  if (carAtReception(t)) {
    // Driver was on the way with it: his task is done. Never started: the car came, the trip was not closed.
    return canReassign(t.trip_type, t.status) ? 'arrived' : 'done'
  }
  if (t.status === 'pending') return t.trip_type === 'drop' && !t.ready_for_drop_at ? 'waiting' : 'unassigned'
  if (t.status === 'assigned' || t.status === 'accepted') return 'to_start'
  return 'on_road'
}

/** Work is complete and the car waits to go home: shown as a green card. */
export function isReadyDrop(t: BoardTrip): boolean {
  return t.trip_type === 'drop' && !!t.ready_for_drop_at && !isTripClosed(t.status)
}

/** Trips that keep a driver busy (same count as the database). */
export function openTripCount(trips: readonly BoardTrip[], driverCode: string): number {
  return trips.filter((t) => t.driver_employee_code === driverCode && t.status !== 'pending' && !isTripClosed(t.status) && !carAtReception(t)).length
}

/** The card may be moved: driver not fixed yet and the trip still matters. */
export function canMoveTrip(t: BoardTrip): boolean {
  const g = groupOf(t)
  return g !== 'done' && g !== 'cancelled' && g !== 'arrived' && canReassign(t.trip_type, t.status)
}

/** Why this card cannot go to that driver ('' = the Unassigned column); null when it can. */
export function moveBlocked(t: BoardTrip, toCode: string, openOfDriver: number, driverName = 'This driver'): string | null {
  if (!canMoveTrip(t)) return t.trip_type === 'pickup' ? 'Pickup is done — the driver cannot be changed or removed' : 'The driver cannot be changed or removed any more'
  if (toCode === (t.driver_employee_code ?? '')) return 'Already here'
  // A drop whose car is not ready yet is only planned; it does not count.
  const counts = t.trip_type === 'pickup' || !!t.ready_for_drop_at
  if (toCode && counts && openOfDriver >= MAX_OPEN_TRIPS) return `${driverName} already has ${openOfDriver} open trips. Finish or remove one first.`
  return null
}

/** Pickup leg of the same job, for the name on the drop card. */
export type PickupLeg = { booking_id: number | null; reception_entry_id: number | null; driver_name: string | null; status: DriverTrip['status'] }

export function pickupNote(t: Pick<DriverTrip, 'booking_id' | 'reception_entry_id' | 'is_manual'>, legs: readonly PickupLeg[]): string {
  const same = legs.filter((l) => (t.booking_id !== null && l.booking_id === t.booking_id)
    || (t.reception_entry_id !== null && l.reception_entry_id === t.reception_entry_id))
  const named = same.find((l) => l.driver_name && l.status === 'completed') ?? same.find((l) => l.driver_name)
  if (named) return `Picked up by ${named.driver_name}`
  if (same.length === 0 && (t.is_manual || t.booking_id !== null)) return 'Drop only'
  return 'Pickup driver not recorded'
}
