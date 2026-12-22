/**
 * driverTripStatus.ts — DRIVER-001 shared trip lifecycle rules (pure, no imports).
 *
 * Mirrors the database rules in
 * supabase/migrations/20261211210000_driver_module_DBL_0197.sql:
 *   driver_trip_next_statuses()   -> NEXT_STATUSES
 *   driver_trip_booking_status()  -> bookingStatusFor()
 *   driver_trip_transition() proof gates -> proofRequiredFor()
 * The database is the authority; these copies drive the UI. Keep in sync with
 * src/lib/driverTripStatus.ts (web-mobile parity; this file is a copy) and run
 * `npm run test:driver-trip-status` after any change.
 */

export type DriverTripType = 'pickup' | 'drop'

export type DriverTripStatus =
  | 'pending'
  | 'assigned'
  | 'accepted'
  | 'en_route'
  | 'reached'
  | 'inspected'
  | 'in_transit'
  | 'completed'
  | 'cancelled'

export type DriverTripPhotoType =
  | 'front'
  | 'rear'
  | 'left'
  | 'right'
  | 'odometer'
  | 'fuel'
  | 'damage'
  | 'signature'
  | 'other'

export const DRIVER_TRIP_STATUSES: readonly DriverTripStatus[] = [
  'pending',
  'assigned',
  'accepted',
  'en_route',
  'reached',
  'inspected',
  'in_transit',
  'completed',
  'cancelled',
]

export const DRIVER_TRIP_PHOTO_TYPES: readonly DriverTripPhotoType[] = [
  'front',
  'rear',
  'left',
  'right',
  'odometer',
  'fuel',
  'damage',
  'signature',
  'other',
]

/** Four sides required before a leg can be marked `inspected`. */
export const REQUIRED_INSPECTION_PHOTOS: readonly DriverTripPhotoType[] = ['front', 'rear', 'left', 'right']

/** Max photos per trip stage (enforced in driver_trip_add_photo). */
export const MAX_TRIP_PHOTOS_PER_STAGE = 20

/**
 * Allowed next statuses. The first entry is the forward step; `pending` from
 * `assigned` is the driver declining the trip.
 *   pickup: pending > assigned > accepted > en_route > reached > inspected > in_transit > completed
 *   drop:   pending > assigned > accepted > inspected > in_transit > reached > completed
 */
export const NEXT_STATUSES: Record<DriverTripType, Partial<Record<DriverTripStatus, DriverTripStatus[]>>> = {
  pickup: {
    assigned: ['accepted', 'pending'],
    accepted: ['en_route'],
    en_route: ['reached'],
    reached: ['inspected'],
    inspected: ['in_transit'],
    in_transit: ['completed'],
  },
  drop: {
    assigned: ['accepted', 'pending'],
    accepted: ['inspected'],
    inspected: ['in_transit'],
    in_transit: ['reached'],
    reached: ['completed'],
  },
}

export function nextStatuses(tripType: DriverTripType, status: DriverTripStatus): DriverTripStatus[] {
  return [...(NEXT_STATUSES[tripType]?.[status] ?? [])]
}

export function canTransition(tripType: DriverTripType, from: DriverTripStatus, to: DriverTripStatus): boolean {
  return nextStatuses(tripType, from).includes(to)
}

/** Ordered happy path for a leg (for progress steppers). */
export function tripStatusPath(tripType: DriverTripType): DriverTripStatus[] {
  return tripType === 'pickup'
    ? ['pending', 'assigned', 'accepted', 'en_route', 'reached', 'inspected', 'in_transit', 'completed']
    : ['pending', 'assigned', 'accepted', 'inspected', 'in_transit', 'reached', 'completed']
}

/** 0..1 progress along the happy path (cancelled = 0). */
export function tripProgress(tripType: DriverTripType, status: DriverTripStatus): number {
  if (status === 'cancelled') return 0
  const path = tripStatusPath(tripType)
  const idx = path.indexOf(status)
  return idx < 0 ? 0 : idx / (path.length - 1)
}

export function isTripClosed(status: DriverTripStatus): boolean {
  return status === 'completed' || status === 'cancelled'
}

/** Leg has physically started (driver on the move or holding the vehicle). */
export function isTripUnderway(tripType: DriverTripType, status: DriverTripStatus): boolean {
  if (tripType === 'pickup') return ['en_route', 'reached', 'inspected', 'in_transit'].includes(status)
  return ['inspected', 'in_transit', 'reached'].includes(status)
}

/**
 * Coordinator may change or remove the driver until he has the car (pickup done) or
 * leaves with it (drop). Database: driver_trip_can_reassign() (DBL-0256).
 */
export function canReassign(tripType: DriverTripType, status: DriverTripStatus): boolean {
  if (status === 'pending' || status === 'assigned' || status === 'accepted' || status === 'inspected') return true
  return tripType === 'pickup' && (status === 'en_route' || status === 'reached')
}

/** Short label for a status in the context of a leg type. */
export function tripStatusLabel(tripType: DriverTripType, status: DriverTripStatus): string {
  const common: Partial<Record<DriverTripStatus, string>> = {
    pending: 'Unassigned',
    assigned: 'Assigned',
    accepted: 'Accepted',
    completed: tripType === 'pickup' ? 'At workshop' : 'Delivered',
    cancelled: 'Cancelled',
  }
  const pickup: Partial<Record<DriverTripStatus, string>> = {
    en_route: 'On the way',
    reached: 'At customer',
    inspected: 'Inspected',
    in_transit: 'Picked up',
  }
  const drop: Partial<Record<DriverTripStatus, string>> = {
    en_route: 'On the way',
    inspected: 'Ready to leave',
    in_transit: 'Out for delivery',
    reached: 'At customer',
  }
  return common[status] ?? (tripType === 'pickup' ? pickup[status] : drop[status]) ?? status
}

/** Label for the drop leg while waiting for the vehicle (pending, not yet ready). */
export function dropWaitingLabel(readyForDropAt: string | null | undefined, hasDriver: boolean): string {
  if (readyForDropAt) return hasDriver ? 'Assigned' : 'Ready — needs driver'
  return hasDriver ? 'Driver pre-assigned (vehicle not ready)' : 'Waiting for vehicle'
}

/** Button text for moving to `to` (driver app). */
export function transitionActionLabel(tripType: DriverTripType, to: DriverTripStatus): string {
  switch (to) {
    case 'accepted':
      return 'Accept trip'
    case 'pending':
      return 'Decline trip'
    case 'en_route':
      return 'Start — going to customer'
    case 'reached':
      return tripType === 'pickup' ? 'Reached customer' : 'Reached customer'
    case 'inspected':
      return tripType === 'pickup' ? 'Inspection done' : 'Pre-drop check done'
    case 'in_transit':
      return tripType === 'pickup' ? 'Vehicle picked up' : 'Leaving workshop'
    case 'completed':
      return tripType === 'pickup' ? 'Handed over at workshop' : 'Delivered to customer'
    default:
      return to
  }
}

/** The forward step a driver should take next (null when nothing to do). */
export function driverNextStep(tripType: DriverTripType, status: DriverTripStatus): DriverTripStatus | null {
  const next = nextStatuses(tripType, status).filter((s) => s !== 'pending')
  return next[0] ?? null
}

export type ProofRequirement = {
  /** Photo types that must already be uploaded for this leg's stage. */
  photos: DriverTripPhotoType[]
  /** Odometer reading must be sent in metadata.odometer. */
  odometer: boolean
  /** Signature photo + metadata.customer_signed_name (or stored name). */
  signature: boolean
}

/** What the database will demand before moving a leg to `to` (without coordinator override). */
export function proofRequiredFor(tripType: DriverTripType, to: DriverTripStatus): ProofRequirement {
  const req: ProofRequirement = { photos: [], odometer: false, signature: false }
  if (to === 'inspected') {
    req.photos = [...REQUIRED_INSPECTION_PHOTOS]
    req.odometer = true
  }
  if ((tripType === 'pickup' && to === 'in_transit') || (tripType === 'drop' && to === 'completed')) {
    req.signature = true
  }
  return req
}

/** Missing proof for a planned transition, given what is already captured. */
export function missingProof(
  tripType: DriverTripType,
  to: DriverTripStatus,
  captured: {
    photoTypes: readonly DriverTripPhotoType[]
    odometer?: number | null
    signedName?: string | null
  },
): string[] {
  const req = proofRequiredFor(tripType, to)
  const have = new Set(captured.photoTypes)
  const missing: string[] = req.photos.filter((p) => !have.has(p)).map((p) => `${p} photo`)
  if (req.odometer && (captured.odometer === null || captured.odometer === undefined || !Number.isFinite(captured.odometer))) {
    missing.push('odometer reading')
  }
  if (req.signature) {
    if (!have.has('signature')) missing.push('customer signature')
    if (!String(captured.signedName ?? '').trim()) missing.push('name of person signing')
  }
  return missing
}

/** Trip status -> legacy service_bookings.status (null = unchanged). */
export function bookingStatusFor(tripType: DriverTripType, status: DriverTripStatus): string | null {
  if (tripType === 'pickup') {
    if (status === 'en_route') return 'Out for Pickup'
    if (status === 'in_transit') return 'Vehicle Picked Up'
    if (status === 'completed') return 'Arrived'
    return null
  }
  if (status === 'in_transit') return 'Out for Drop'
  if (status === 'completed') return 'Completed'
  return null
}

/**
 * Storage path for a trip photo. First segment must equal my_dealer_code() (autodoc
 * storage RLS) and the path must contain `/driver-trips/{tripId}/` (RPC check).
 */
export function tripPhotoPath(input: {
  dealerCode: string
  tripId: number
  stage: DriverTripType
  photoType: DriverTripPhotoType
  ext?: string
  now?: number
  nonce?: string
}): string {
  const dealer = input.dealerCode.trim()
  if (!dealer) throw new Error('Dealer code is required for photo upload')
  const ext = (input.ext ?? 'jpg').replace(/^\./, '').toLowerCase() || 'jpg'
  const stamp = input.now ?? Date.now()
  const nonce = input.nonce ?? Math.random().toString(36).slice(2, 7)
  return `${dealer}/driver-trips/${input.tripId}/${input.stage}/${input.photoType}_${stamp}_${nonce}.${ext}`
}

/** IST calendar date (YYYY-MM-DD) for a timestamp, matching DB `AT TIME ZONE 'Asia/Kolkata'`. */
export function istDateOf(iso: string | null | undefined): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t + 330 * 60_000).toISOString().slice(0, 10)
}

/** Minutes late vs schedule (positive = late) at `atIso`, or null when unscheduled. */
export function minutesLate(scheduledAt: string | null | undefined, atIso: string | null | undefined): number | null {
  if (!scheduledAt || !atIso) return null
  const s = Date.parse(scheduledAt)
  const a = Date.parse(atIso)
  if (!Number.isFinite(s) || !Number.isFinite(a)) return null
  return Math.round((a - s) / 60_000)
}
