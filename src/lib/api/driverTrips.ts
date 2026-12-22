/**
 * driverTrips.ts (web) — DRIVER-001 data layer for coordinators.
 * Tables: driver_trips, driver_trip_events, driver_trip_photos, driver_duty_log (read via RLS).
 * Writes go only through RPCs (driver_trip_assign / _transition / _cancel,
 * driver_mark_ready_for_drop); the tables reject direct writes.
 * Mobile mirror: mobile/src/lib/api/driverTrips.ts
 */
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { hasBusinessRole } from '../businessRoles'
import { ok, fail, type ApiResult } from './types'
import type { PickupLeg } from '../driverBoard'
import type { DriverTripPhotoType, DriverTripStatus, DriverTripType } from '../driverTripStatus'

export interface DriverTrip {
  id: number
  dealer_code: string | null
  trip_type: DriverTripType
  status: DriverTripStatus
  booking_id: number | null
  reception_entry_id: number | null
  reg_number: string
  reg_key: string | null
  model: string | null
  customer_name: string | null
  customer_phone: string | null
  address: string | null
  gps_lat: number | null
  gps_lng: number | null
  branch: string | null
  scheduled_at: string | null
  driver_employee_code: string | null
  driver_name: string | null
  ready_for_drop_at: string | null
  ready_for_drop_by: string | null
  odometer_start: number | null
  odometer_end: number | null
  fuel_level_start: number | null
  fuel_level_end: number | null
  customer_signed_name: string | null
  remarks: string | null
  cancel_reason: string | null
  assigned_at: string | null
  accepted_at: string | null
  started_at: string | null
  reached_at: string | null
  inspected_at: string | null
  picked_at: string | null
  completed_at: string | null
  cancelled_at: string | null
  created_by: string
  created_at: string
  updated_at: string
  /** Copied from the service booking (DBL-0252; absent before it is applied). */
  alt_phone?: string | null
  variant?: string | null
  fuel_type?: string | null
  service_type?: string | null
  complaint_description?: string | null
  special_requests?: string | null
  sa_name?: string | null
  cre_name?: string | null
  /** Pickup legs: who took the vehicle at the workshop (DBL-0254). */
  handed_over_to_name?: string | null
  /** Workshop and one-way road KM (DBL-0255; absent before it is applied). */
  workshop_id?: number | null
  road_km?: number | null
  road_km_status?: 'no_location' | 'no_workshop' | 'queued' | 'processing' | 'done' | 'failed' | 'manual' | null
  road_km_error?: string | null
  /** Added by the coordinator, not from a booking or reception entry (DBL-0256). */
  is_manual?: boolean
}

export interface DriverTripEvent {
  id: number
  trip_id: number
  event_type: string
  from_status: string | null
  to_status: string | null
  actor_id: string | null
  actor_name: string | null
  gps_lat: number | null
  gps_lng: number | null
  gps_accuracy: number | null
  metadata: Record<string, unknown>
  created_at: string
  /** DBL-0199 customer WhatsApp queue (absent before it is applied). */
  notify_kind?: string | null
  notify_status?: 'pending' | 'sending' | 'sent' | 'skipped' | 'failed' | null
  notify_error?: string | null
  notified_at?: string | null
}

export interface DriverTripPhoto {
  id: number
  trip_id: number
  stage: DriverTripType
  photo_type: DriverTripPhotoType
  storage_bucket: string
  storage_path: string
  drive_url: string | null
  file_name: string | null
  gps_lat: number | null
  gps_lng: number | null
  captured_by: string
  captured_at: string
  /** Signed URL (1h) filled by getDriverTripDetail. */
  url?: string | null
}

/** A remark the driver spoke; transcript is machine-written from the recording. */
export interface DriverTripVoiceNote {
  id: number
  trip_id: number
  stage: DriverTripType
  storage_path: string
  duration_seconds: number | null
  transcript: string | null
  transcript_status: 'queued' | 'processing' | 'done' | 'failed'
  transcript_error: string | null
  recorded_at: string
  url?: string | null
}

export interface DriverDutyLog {
  id: number
  employee_code: string
  dealer_code: string | null
  duty_date: string
  on_duty_at: string
  off_duty_at: string | null
  start_km: number | null
  end_km: number | null
}

export interface DriverEmployee {
  employee_code: string
  employee_name: string
  mobile_no: string | null
  location: string | null
  department: string | null
}

export interface DriverTripDetail {
  trip: DriverTrip
  events: DriverTripEvent[]
  photos: DriverTripPhoto[]
  voiceNotes: DriverTripVoiceNote[]
}

export interface DriverTripFilters {
  /** IST date range on scheduled_at (falls back to created_at). Inclusive, YYYY-MM-DD. */
  from?: string | null
  to?: string | null
  tripType?: DriverTripType | 'all'
  statuses?: DriverTripStatus[]
  driverCode?: string | null
  /** Default false: hide completed/cancelled. */
  includeClosed?: boolean
  bookingIds?: number[]
  limit?: number
}

export const DRIVER_TRIP_COLUMNS = '*'

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export function normalizeDriverTrip(row: Record<string, unknown>): DriverTrip {
  const r = row as unknown as DriverTrip
  return {
    ...r,
    id: Number(row.id),
    booking_id: num(row.booking_id),
    reception_entry_id: num(row.reception_entry_id),
    gps_lat: num(row.gps_lat),
    gps_lng: num(row.gps_lng),
    odometer_start: num(row.odometer_start),
    odometer_end: num(row.odometer_end),
    fuel_level_start: num(row.fuel_level_start),
    fuel_level_end: num(row.fuel_level_end),
    road_km: num(row.road_km),
  }
}

/** IST day bounds -> ISO timestamps. */
function istDayStartIso(day: string): string {
  return new Date(`${day}T00:00:00+05:30`).toISOString()
}
function istDayEndIso(day: string): string {
  return new Date(`${day}T23:59:59.999+05:30`).toISOString()
}

/** Coordinator list (RLS: driver_management view + dealer scope, or own trips). */
export async function listDriverTrips(filters: DriverTripFilters = {}): Promise<ApiResult<DriverTrip[]>> {
  try {
    let q = supabase.from('driver_trips').select(DRIVER_TRIP_COLUMNS)

    if (filters.tripType && filters.tripType !== 'all') q = q.eq('trip_type', filters.tripType)
    if (filters.statuses && filters.statuses.length > 0) q = q.in('status', filters.statuses)
    else if (!filters.includeClosed) q = q.not('status', 'in', '(completed,cancelled)')
    if (filters.driverCode) q = q.eq('driver_employee_code', filters.driverCode)
    if (filters.bookingIds && filters.bookingIds.length > 0) q = q.in('booking_id', filters.bookingIds)

    // Unscheduled legs (e.g. drop waiting for vehicle) use created_at for the date window.
    if (filters.from && filters.to) {
      const a = istDayStartIso(filters.from)
      const b = istDayEndIso(filters.to)
      q = q.or(
        `and(scheduled_at.gte.${a},scheduled_at.lte.${b}),and(scheduled_at.is.null,created_at.gte.${a},created_at.lte.${b})`,
      )
    } else if (filters.from) {
      const a = istDayStartIso(filters.from)
      q = q.or(`scheduled_at.gte.${a},and(scheduled_at.is.null,created_at.gte.${a})`)
    } else if (filters.to) {
      const b = istDayEndIso(filters.to)
      q = q.or(`scheduled_at.lte.${b},and(scheduled_at.is.null,created_at.lte.${b})`)
    }

    const { data, error } = await q
      .order('scheduled_at', { ascending: true, nullsFirst: false })
      .order('id', { ascending: true })
      .limit(Math.min(Math.max(filters.limit ?? 1000, 1), 2000))
    if (error) return fail(error)
    return ok(((data ?? []) as Record<string, unknown>[]).map(normalizeDriverTrip))
  } catch (e) {
    return fail(e, 'Failed to load driver trips')
  }
}

/** Trips finished on one IST day, whatever day they were booked for. */
export async function listTripsFinishedOn(day: string): Promise<ApiResult<DriverTrip[]>> {
  try {
    const { data, error } = await supabase
      .from('driver_trips')
      .select(DRIVER_TRIP_COLUMNS)
      .eq('status', 'completed')
      .gte('completed_at', istDayStartIso(day))
      .lte('completed_at', istDayEndIso(day))
      .limit(1000)
    if (error) return fail(error)
    return ok(((data ?? []) as Record<string, unknown>[]).map(normalizeDriverTrip))
  } catch (e) {
    return fail(e, 'Failed to load finished trips')
  }
}

/** Pickup legs of the same jobs as these drop trips (who brought the car in). */
export async function listPickupLegsFor(drops: DriverTrip[]): Promise<ApiResult<PickupLeg[]>> {
  const bookings = Array.from(new Set(drops.map((t) => t.booking_id).filter((n): n is number => n !== null)))
  const entries = Array.from(new Set(drops.map((t) => t.reception_entry_id).filter((n): n is number => n !== null)))
  const parts = [bookings.length ? `booking_id.in.(${bookings.join(',')})` : '', entries.length ? `reception_entry_id.in.(${entries.join(',')})` : ''].filter(Boolean)
  if (parts.length === 0) return ok([])
  try {
    const { data, error } = await supabase
      .from('driver_trips')
      .select('booking_id, reception_entry_id, driver_name, status')
      .eq('trip_type', 'pickup')
      .neq('status', 'cancelled')
      .or(parts.join(','))
      .limit(1000)
    if (error) return fail(error)
    return ok(((data ?? []) as Record<string, unknown>[]).map((r) => ({
      ...(r as unknown as PickupLeg), booking_id: num(r.booking_id), reception_entry_id: num(r.reception_entry_id),
    })))
  } catch (e) {
    return fail(e, 'Failed to load pickup drivers')
  }
}

export interface VehicleLookup {
  customer_name: string | null
  customer_phone: string | null
  model: string | null
  address: string | null
  branch: string | null
  in_workshop: boolean
  floor_completed: boolean
}

/** Customer details known for a registration number (null when the car is new to us). */
export async function lookupTripVehicle(regNumber: string): Promise<ApiResult<VehicleLookup | null>> {
  try {
    const { data, error } = await supabase.rpc('driver_trip_vehicle_lookup', { p_reg_number: regNumber })
    return error ? fail(error) : ok((data ?? null) as VehicleLookup | null)
  } catch (e) {
    return fail(e, 'Could not look up the vehicle')
  }
}

/** Live legs for a set of bookings (status badges on Service Booking / Reception). */
export async function listDriverTripsForBookings(bookingIds: number[]): Promise<ApiResult<DriverTrip[]>> {
  const ids = Array.from(new Set(bookingIds.filter((id) => Number.isFinite(id))))
  if (ids.length === 0) return ok([])
  return listDriverTrips({ bookingIds: ids, includeClosed: true, limit: 2000 })
}

export async function createTripPhotoSignedUrls(paths: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(paths.filter(Boolean)))
  if (unique.length === 0) return {}
  const { data, error } = await supabase.storage.from(AUTODOC_BUCKET).createSignedUrls(unique, 3600)
  if (error || !data) return {}
  const out: Record<string, string> = {}
  for (const item of data) {
    if (item.path && item.signedUrl) out[item.path] = item.signedUrl
  }
  return out
}

/** Ask the server to write a failed recording as text again. */
export async function retryDriverTripVoiceNote(noteId: number): Promise<ApiResult<boolean>> {
  try {
    const { error } = await supabase.rpc('driver_trip_retry_voice_note', { p_note_id: noteId })
    return error ? fail(error) : ok(true)
  } catch (e) {
    return fail(e, 'Could not try again')
  }
}

/** Trip + timeline + photos + voice notes (with signed URLs). */
export async function getDriverTripDetail(tripId: number): Promise<ApiResult<DriverTripDetail>> {
  try {
    const [tripRes, eventsRes, photosRes, voiceRes] = await Promise.all([
      supabase.from('driver_trips').select(DRIVER_TRIP_COLUMNS).eq('id', tripId).maybeSingle(),
      supabase.from('driver_trip_events').select('*').eq('trip_id', tripId).order('created_at', { ascending: true }),
      supabase.from('driver_trip_photos').select('*').eq('trip_id', tripId).order('captured_at', { ascending: true }),
      supabase.from('driver_trip_voice_notes').select('*').eq('trip_id', tripId).order('recorded_at', { ascending: true }),
    ])
    if (tripRes.error) return fail(tripRes.error)
    if (!tripRes.data) return fail('Trip not found or not visible to you')
    if (eventsRes.error) return fail(eventsRes.error)
    if (photosRes.error) return fail(photosRes.error)

    const photos = (photosRes.data ?? []) as DriverTripPhoto[]
    // Voice notes are an extra: a failure here never hides the trip.
    const voiceNotes = (voiceRes.error ? [] : voiceRes.data ?? []) as DriverTripVoiceNote[]
    const urls = await createTripPhotoSignedUrls([...photos, ...voiceNotes].map((p) => p.storage_path))
    return ok({
      trip: normalizeDriverTrip(tripRes.data as Record<string, unknown>),
      events: ((eventsRes.data ?? []) as DriverTripEvent[]).map((e) => ({
        ...e,
        gps_lat: num(e.gps_lat),
        gps_lng: num(e.gps_lng),
        gps_accuracy: num(e.gps_accuracy),
        metadata: (e.metadata ?? {}) as Record<string, unknown>,
      })),
      photos: photos.map((p) => ({ ...p, url: urls[p.storage_path] ?? p.drive_url ?? null })),
      voiceNotes: voiceNotes.map((v) => ({ ...v, url: urls[v.storage_path] ?? null })),
    })
  } catch (e) {
    return fail(e, 'Failed to load trip')
  }
}

async function rpcTrip(fn: string, args: Record<string, unknown>): Promise<ApiResult<DriverTrip>> {
  try {
    const { data, error } = await supabase.rpc(fn, args)
    if (error) return fail(error)
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
    if (!row) return fail(`${fn} returned no row`)
    return ok(normalizeDriverTrip(row))
  } catch (e) {
    return fail(e)
  }
}

/** Assign / reassign (employeeCode) or unassign (null). Optional new schedule. */
export function assignDriverTrip(
  tripId: number,
  employeeCode: string | null,
  scheduledAt?: string | null,
): Promise<ApiResult<DriverTrip>> {
  return rpcTrip('driver_trip_assign', {
    p_trip_id: tripId,
    p_employee_code: employeeCode,
    p_scheduled_at: scheduledAt ?? null,
  })
}

export interface NewDriverTrip {
  tripType: DriverTripType
  regNumber: string
  customerName: string
  customerPhone: string
  address: string
  model: string
  branch: string
  scheduledAt: string | null
  driverCode: string | null
  /** Drop only: false waits until the floor marks the car completed. */
  carReady: boolean
  remarks: string
}

/** Pickup or drop added by hand in Driver Management. */
export function createDriverTrip(t: NewDriverTrip): Promise<ApiResult<DriverTrip>> {
  return rpcTrip('driver_trip_create', {
    p_trip_type: t.tripType,
    p_reg_number: t.regNumber,
    p_customer_name: t.customerName,
    p_customer_phone: t.customerPhone,
    p_address: t.address,
    p_model: t.model || null,
    p_branch: t.branch || null,
    p_scheduled_at: t.scheduledAt,
    p_employee_code: t.driverCode,
    p_car_ready: t.carReady,
    p_remarks: t.remarks || null,
  })
}

export function cancelDriverTrip(tripId: number, reason: string): Promise<ApiResult<DriverTrip>> {
  return rpcTrip('driver_trip_cancel', { p_trip_id: tripId, p_reason: reason })
}

/** SA / coordinator: vehicle ready, open the drop leg. */
export function markReadyForDrop(target: { bookingId?: number | null; receptionEntryId?: number | null }): Promise<ApiResult<DriverTrip>> {
  return rpcTrip('driver_mark_ready_for_drop', {
    p_booking_id: target.bookingId ?? null,
    p_reception_entry_id: target.receptionEntryId ?? null,
  })
}

/**
 * Coordinator move (e.g. fix a stuck trip). Proof gates apply unless
 * metadata.override_reason is given — the reason is stored in the audit trail.
 */
export function transitionDriverTrip(
  tripId: number,
  toStatus: DriverTripStatus,
  metadata: Record<string, unknown> = {},
): Promise<ApiResult<DriverTrip>> {
  return rpcTrip('driver_trip_transition', {
    p_trip_id: tripId,
    p_to_status: toStatus,
    p_gps_lat: null,
    p_gps_lng: null,
    p_gps_accuracy: null,
    p_metadata: metadata,
  })
}

/**
 * Active employees with the DRIVER business role — the same rule the database uses
 * to accept an assignment (employee_has_business_role(role, 'DRIVER')).
 */
export async function listDrivers(): Promise<ApiResult<DriverEmployee[]>> {
  try {
    const { data, error } = await supabase
      .from('employee_master')
      .select('employee_code, employee_name, role, mobile_no, location, department')
      .eq('is_active', true)
      .order('employee_name')
    if (error) return fail(error)
    const rows = (data ?? []) as (DriverEmployee & { role: string | null })[]
    return ok(
      rows
        .filter((r) => {
          const name = String(r.employee_name ?? '').trim().toLowerCase()
          return name && name !== 'admin' && name !== 'administrator' && hasBusinessRole(r.role, 'DRIVER')
        })
        .map((r) => ({
          employee_code: r.employee_code,
          employee_name: String(r.employee_name).trim(),
          mobile_no: r.mobile_no ?? null,
          location: r.location ?? null,
          department: r.department ?? null,
        })),
    )
  } catch (e) {
    return fail(e, 'Failed to load drivers')
  }
}

/** Duty logs for one IST date (all drivers visible to the coordinator). */
export async function listDriverDutyLogs(dutyDate: string): Promise<ApiResult<DriverDutyLog[]>> {
  try {
    const { data, error } = await supabase
      .from('driver_duty_log')
      .select('id, employee_code, dealer_code, duty_date, on_duty_at, off_duty_at, start_km, end_km')
      .eq('duty_date', dutyDate)
      .order('on_duty_at', { ascending: true })
    if (error) return fail(error)
    return ok((data ?? []) as DriverDutyLog[])
  } catch (e) {
    return fail(e, 'Failed to load duty log')
  }
}

/** Latest GPS ping per trip from the audit trail (driver board). */
export async function listLatestTripPings(
  tripIds: number[],
): Promise<ApiResult<Record<number, { lat: number; lng: number; at: string }>>> {
  const ids = Array.from(new Set(tripIds))
  if (ids.length === 0) return ok({})
  try {
    const { data, error } = await supabase
      .from('driver_trip_events')
      .select('trip_id, gps_lat, gps_lng, created_at')
      .in('trip_id', ids)
      .not('gps_lat', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1000)
    if (error) return fail(error)
    const out: Record<number, { lat: number; lng: number; at: string }> = {}
    for (const r of (data ?? []) as { trip_id: number; gps_lat: unknown; gps_lng: unknown; created_at: string }[]) {
      if (out[r.trip_id]) continue
      const lat = num(r.gps_lat)
      const lng = num(r.gps_lng)
      if (lat !== null && lng !== null) out[r.trip_id] = { lat, lng, at: r.created_at }
    }
    return ok(out)
  } catch (e) {
    return fail(e, 'Failed to load GPS pings')
  }
}

/** Status-only view of a leg (driver_trip_badges, DBL-0198) for booking / SA / reception screens. */
export interface DriverTripBadge {
  id: number
  trip_type: DriverTripType
  status: DriverTripStatus
  booking_id: number | null
  reception_entry_id: number | null
  driver_employee_code: string | null
  driver_name: string | null
  scheduled_at: string | null
  ready_for_drop_at: string | null
  completed_at: string | null
  updated_at: string
}

/**
 * Pickup/drop legs for the given bookings and/or reception entries. Works for
 * Service Booking, SA, Reception and coordinator users (no full trip access needed).
 */
export async function listDriverTripBadges(input: {
  bookingIds?: number[]
  receptionEntryIds?: number[]
}): Promise<ApiResult<DriverTripBadge[]>> {
  const bookingIds = Array.from(new Set((input.bookingIds ?? []).filter((n) => Number.isFinite(n))))
  const receptionIds = Array.from(new Set((input.receptionEntryIds ?? []).filter((n) => Number.isFinite(n))))
  if (bookingIds.length === 0 && receptionIds.length === 0) return ok([])
  try {
    const { data, error } = await supabase.rpc('driver_trip_badges', {
      p_booking_ids: bookingIds.length > 0 ? bookingIds.slice(0, 1000) : null,
      p_reception_entry_ids: receptionIds.length > 0 ? receptionIds.slice(0, 1000) : null,
    })
    if (error) return fail(error)
    return ok(
      ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        ...(r as unknown as DriverTripBadge),
        id: Number(r.id),
        booking_id: num(r.booking_id),
        reception_entry_id: num(r.reception_entry_id),
      })),
    )
  } catch (e) {
    return fail(e, 'Failed to load trip status')
  }
}
