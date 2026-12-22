/**
 * driverTrips.ts (mobile) — DRIVER-001 driver app data layer.
 * The database only shows a driver the trips assigned to their own employee code.
 * Every change goes through an RPC that checks the step order and the required
 * proof (photos, odometer, signature) server-side.
 * Web mirror (coordinator side): src/lib/api/driverTrips.ts
 */
import * as FileSystem from 'expo-file-system/legacy'
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { ok, fail, type ApiResult } from './types'
import {
  tripPhotoPath,
  type DriverTripPhotoType,
  type DriverTripStatus,
  type DriverTripType,
} from '../driverTripStatus'
import { normalizeDriverTripReport, type DriverTripReport } from '../driverTripReport'
import type { DoneCounts } from '../driverTripDone'

export interface DriverTrip {
  id: number
  dealer_code: string | null
  trip_type: DriverTripType
  status: DriverTripStatus
  booking_id: number | null
  reception_entry_id: number | null
  reg_number: string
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
  odometer_start: number | null
  odometer_end: number | null
  fuel_level_start: number | null
  fuel_level_end: number | null
  customer_signed_name: string | null
  remarks: string | null
  assigned_at: string | null
  accepted_at: string | null
  started_at: string | null
  reached_at: string | null
  inspected_at: string | null
  picked_at: string | null
  completed_at: string | null
  cancelled_at: string | null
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
}

export interface HandoverReceiver {
  employee_code: string
  employee_name: string
  role: string | null
  location: string | null
}

export interface DriverTripPhoto {
  id: number
  trip_id: number
  stage: DriverTripType
  photo_type: DriverTripPhotoType
  storage_path: string
  drive_url: string | null
  captured_at: string
  url?: string | null
}

/** A remark the driver spoke; transcript is written by the server from the recording. */
export interface DriverTripVoiceNote {
  id: number
  trip_id: number
  stage: DriverTripType
  storage_path: string
  duration_seconds: number | null
  transcript: string | null
  transcript_status: 'queued' | 'processing' | 'done' | 'failed'
  recorded_at: string
  url?: string | null
}

export interface DriverTripDetail {
  trip: DriverTrip
  photos: DriverTripPhoto[]
  events: DriverTripEvent[]
  voiceNotes: DriverTripVoiceNote[]
}

export interface DriverTripEvent {
  id: number
  trip_id: number
  event_type: string
  from_status: string | null
  to_status: string | null
  actor_name: string | null
  gps_lat: number | null
  gps_lng: number | null
  metadata: Record<string, unknown>
  created_at: string
}

export interface DriverDutyLog {
  id: number
  employee_code: string
  duty_date: string
  on_duty_at: string
  off_duty_at: string | null
  start_km: number | null
  end_km: number | null
}

export interface GpsFix {
  lat: number
  lng: number
  accuracy?: number | null
}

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

/** My trips (open only unless includeClosed). Dates are IST YYYY-MM-DD, inclusive. */
export async function listMyDriverTrips(options: {
  from?: string | null
  to?: string | null
  includeClosed?: boolean
} = {}): Promise<ApiResult<DriverTrip[]>> {
  try {
    const { data, error } = await supabase.rpc('list_my_driver_trips', {
      p_from: options.from ?? null,
      p_to: options.to ?? null,
      p_include_closed: options.includeClosed ?? false,
    })
    if (error) return fail(error)
    const rows = (Array.isArray(data) ? data : data ? [data] : []) as Record<string, unknown>[]
    return ok(rows.map(normalizeDriverTrip))
  } catch (e) {
    return fail(e, 'Failed to load your trips')
  }
}

/** The driver's latest finished and cancelled trips, and how many there are, by the day they were finished. */
export async function listMyDoneTrips(
  userId: string,
  monthFrom: string,
): Promise<ApiResult<{ trips: DriverTrip[]; counts: DoneCounts }>> {
  try {
    const links = await supabase.from('user_employee_links').select('employee_code').eq('user_id', userId).eq('is_active', true)
    if (links.error) return fail(links.error)
    const codes = (links.data ?? []).map((l) => String(l.employee_code))
    if (codes.length === 0) return ok({ trips: [], counts: { month: 0, total: 0, cancelled: 0 } })
    const [done, month, cancelled] = await Promise.all([
      supabase.from('driver_trips').select('*', { count: 'exact' })
        .in('driver_employee_code', codes).eq('status', 'completed')
        .order('completed_at', { ascending: false, nullsFirst: false }).limit(200),
      supabase.from('driver_trips').select('id', { count: 'exact', head: true })
        .in('driver_employee_code', codes).eq('status', 'completed').gte('completed_at', `${monthFrom}T00:00:00+05:30`),
      supabase.from('driver_trips').select('*', { count: 'exact' })
        .in('driver_employee_code', codes).eq('status', 'cancelled')
        .order('updated_at', { ascending: false }).limit(50),
    ])
    const error = done.error ?? month.error ?? cancelled.error
    if (error) return fail(error)
    return ok({
      trips: [...(done.data ?? []), ...(cancelled.data ?? [])].map((r) => normalizeDriverTrip(r as Record<string, unknown>)),
      counts: { month: month.count ?? 0, total: done.count ?? 0, cancelled: cancelled.count ?? 0 },
    })
  } catch (e) {
    return fail(e, 'Failed to load your finished trips')
  }
}

export async function getMyDriverTripDetail(
  tripId: number,
): Promise<ApiResult<DriverTripDetail>> {
  try {
    const [tripRes, photosRes, eventsRes, voiceRes] = await Promise.all([
      supabase.from('driver_trips').select('*').eq('id', tripId).maybeSingle(),
      supabase.from('driver_trip_photos').select('id, trip_id, stage, photo_type, storage_path, drive_url, captured_at')
        .eq('trip_id', tripId).order('captured_at', { ascending: true }),
      supabase.from('driver_trip_events').select('id, trip_id, event_type, from_status, to_status, actor_name, gps_lat, gps_lng, metadata, created_at')
        .eq('trip_id', tripId).order('created_at', { ascending: true }),
      supabase.from('driver_trip_voice_notes')
        .select('id, trip_id, stage, storage_path, duration_seconds, transcript, transcript_status, recorded_at')
        .eq('trip_id', tripId).order('recorded_at', { ascending: true }),
    ])
    if (tripRes.error) return fail(tripRes.error)
    if (!tripRes.data) return fail('Trip not found')
    if (photosRes.error) return fail(photosRes.error)
    if (eventsRes.error) return fail(eventsRes.error)

    const photos = (photosRes.data ?? []) as DriverTripPhoto[]
    // Voice notes are an extra: a failure here never hides the trip.
    const voiceNotes = (voiceRes.error ? [] : voiceRes.data ?? []) as DriverTripVoiceNote[]
    const paths = [...photos, ...voiceNotes].map((p) => p.storage_path).filter(Boolean)
    const urlMap: Record<string, string> = {}
    if (paths.length > 0) {
      const { data: signed } = await supabase.storage.from(AUTODOC_BUCKET).createSignedUrls(paths, 3600)
      for (const s of signed ?? []) if (s.path && s.signedUrl) urlMap[s.path] = s.signedUrl
    }
    return ok({
      trip: normalizeDriverTrip(tripRes.data as Record<string, unknown>),
      photos: photos.map((p) => ({ ...p, url: urlMap[p.storage_path] ?? p.drive_url ?? null })),
      voiceNotes: voiceNotes.map((v) => ({ ...v, duration_seconds: num(v.duration_seconds), url: urlMap[v.storage_path] ?? null })),
      events: ((eventsRes.data ?? []) as DriverTripEvent[]).map((e) => ({
        ...e,
        gps_lat: num(e.gps_lat),
        gps_lng: num(e.gps_lng),
        metadata: (e.metadata ?? {}) as Record<string, unknown>,
      })),
    })
  } catch (e) {
    return fail(e, 'Failed to load trip')
  }
}

/** Reception, advisors and floor in-charges a vehicle can be handed to. */
export async function listHandoverReceivers(): Promise<ApiResult<HandoverReceiver[]>> {
  try {
    const { data, error } = await supabase.rpc('driver_handover_receivers')
    return error ? fail(error) : ok((data ?? []) as HandoverReceiver[])
  } catch (e) {
    return fail(e, 'Could not load the workshop staff list')
  }
}

/**
 * Move my trip to the next step. metadata keys understood by the server:
 *   odometer (number), fuel_level (0-100), customer_signed_name, remarks,
 *   handed_over_to_code / handed_over_to_name (pickup, at the workshop),
 *   workshop_id (pickup done: where the car is going).
 */
export async function transitionMyDriverTrip(
  tripId: number,
  toStatus: DriverTripStatus,
  gps: GpsFix | null,
  metadata: Record<string, unknown> = {},
): Promise<ApiResult<DriverTrip>> {
  try {
    const { data, error } = await supabase.rpc('driver_trip_transition', {
      p_trip_id: tripId,
      p_to_status: toStatus,
      p_gps_lat: gps?.lat ?? null,
      p_gps_lng: gps?.lng ?? null,
      p_gps_accuracy: gps?.accuracy ?? null,
      p_metadata: metadata,
    })
    if (error) return fail(error)
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
    if (!row) return fail('Update returned no trip')
    return ok(normalizeDriverTrip(row))
  } catch (e) {
    return fail(e, 'Failed to update trip')
  }
}

async function readPhotoBytesFromUri(uri: string): Promise<Uint8Array> {
  try {
    const res = await fetch(uri)
    if (res.ok) return new Uint8Array(await res.arrayBuffer())
  } catch {
    /* fall back to FileSystem */
  }
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' })
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

let cachedDealerCode: string | null = null

/** my_dealer_code() — first storage path segment must match it exactly. */
export async function getMyDealerCode(): Promise<string> {
  if (cachedDealerCode) return cachedDealerCode
  const { data, error } = await supabase.rpc('my_dealer_code')
  if (error) throw new Error(error.message)
  const code = String(data ?? '').trim()
  if (!code) throw new Error('Your login has no dealer code. Ask an admin to link your employee account.')
  cachedDealerCode = code
  return code
}

/** Upload one file. A copy already there means an earlier try got through but its reply was lost. */
async function putFile(path: string, uri: string, contentType: string): Promise<{ size: number; error: unknown }> {
  const bytes = await readPhotoBytesFromUri(uri)
  if (bytes.byteLength === 0) throw new Error('Could not read the file from the phone')
  const { error } = await supabase.storage.from(AUTODOC_BUCKET).upload(path, bytes, { contentType, upsert: false })
  const exists = !!error && /already exists|duplicate/i.test(error.message)
  return { size: bytes.byteLength, error: exists ? null : error }
}

/**
 * Upload a photo (camera/signature) and register it on the trip.
 * The path is built from clientId, so sending the same photo again never makes a second one.
 */
export async function uploadDriverTripPhoto(input: {
  trip: Pick<DriverTrip, 'id' | 'trip_type'>
  photoType: DriverTripPhotoType
  uri: string
  mimeType?: string | null
  gps?: GpsFix | null
  clientId: string
  capturedAt: string
}): Promise<ApiResult<DriverTripPhoto>> {
  try {
    const mime = input.mimeType || (input.photoType === 'signature' ? 'image/png' : 'image/jpeg')
    const ext = mime.includes('png') ? 'png' : mime.includes('svg') ? 'svg' : 'jpg'
    const path = tripPhotoPath({
      dealerCode: await getMyDealerCode(),
      tripId: input.trip.id,
      stage: input.trip.trip_type,
      photoType: input.photoType,
      ext,
      now: Date.parse(input.capturedAt),
      nonce: input.clientId,
    })
    const file = await putFile(path, input.uri, mime)
    if (file.error) return fail(file.error)

    const { data, error } = await supabase.rpc('driver_trip_add_photo', {
      p_trip_id: input.trip.id,
      p_photo_type: input.photoType,
      p_storage_path: path,
      p_file_name: path.split('/').pop() ?? null,
      p_content_type: mime,
      p_file_size_bytes: file.size,
      p_gps_lat: input.gps?.lat ?? null,
      p_gps_lng: input.gps?.lng ?? null,
      p_drive_url: null,
      p_drive_file_id: null,
      p_captured_at: input.capturedAt,
    })
    // The file stays in storage on an error: the next try uses the same path.
    if (error) return fail(error)
    const row = (Array.isArray(data) ? data[0] : data) as DriverTripPhoto | null
    if (!row) return fail('Photo was not saved')
    return ok(row)
  } catch (e) {
    return fail(e, 'Photo upload failed')
  }
}

/** Upload a recording and register it; the server then writes down what was said. */
export async function uploadDriverTripVoiceNote(input: {
  trip: Pick<DriverTrip, 'id' | 'trip_type'>
  uri: string
  mimeType: string
  durationSeconds: number
  clientId: string
  recordedAt: string
}): Promise<ApiResult<DriverTripVoiceNote>> {
  try {
    // Builds without the audio module record a small video; only its sound is used.
    const ext = input.mimeType === 'video/mp4' ? 'mp4' : 'm4a'
    const path = `${await getMyDealerCode()}/driver-trips/${input.trip.id}/${input.trip.trip_type}/voice_${Date.parse(input.recordedAt)}_${input.clientId}.${ext}`
    const file = await putFile(path, input.uri, input.mimeType)
    if (file.error) return fail(file.error)
    const { data, error } = await supabase.rpc('driver_trip_add_voice_note', {
      p_trip_id: input.trip.id,
      p_storage_path: path,
      p_duration_seconds: input.durationSeconds,
      p_content_type: input.mimeType,
      p_file_size_bytes: file.size,
      p_recorded_at: input.recordedAt,
    })
    if (error) return fail(error)
    const row = (Array.isArray(data) ? data[0] : data) as DriverTripVoiceNote | null
    if (!row) return fail('Voice note was not saved')
    return ok(row)
  } catch (e) {
    return fail(e, 'Voice note upload failed')
  }
}

/** Ask the server to write a failed recording as text again. */
export async function retryDriverTripVoiceNote(noteId: number): Promise<ApiResult<DriverTripVoiceNote>> {
  try {
    const { data, error } = await supabase.rpc('driver_trip_retry_voice_note', { p_note_id: noteId })
    if (error) return fail(error)
    const row = (Array.isArray(data) ? data[0] : data) as DriverTripVoiceNote | null
    return row ? ok(row) : fail('Voice note not found')
  } catch (e) {
    return fail(e, 'Could not try again')
  }
}

/** My open duty session, if any. */
export async function getMyOpenDuty(): Promise<ApiResult<DriverDutyLog | null>> {
  try {
    const { data: code, error: codeErr } = await supabase.rpc('my_employee_code')
    if (codeErr) return fail(codeErr)
    const employeeCode = String(code ?? '').trim()
    if (!employeeCode) return ok(null)
    const { data, error } = await supabase
      .from('driver_duty_log')
      .select('id, employee_code, duty_date, on_duty_at, off_duty_at, start_km, end_km')
      .eq('employee_code', employeeCode)
      .is('off_duty_at', null)
      .maybeSingle()
    if (error) return fail(error)
    return ok((data as DriverDutyLog | null) ?? null)
  } catch (e) {
    return fail(e, 'Failed to load duty status')
  }
}

/** Go on duty (start KM) or off duty (end KM). */
export async function toggleMyDuty(on: boolean, km: number | null, gps: GpsFix | null): Promise<ApiResult<DriverDutyLog>> {
  try {
    const { data, error } = await supabase.rpc('driver_duty_toggle', {
      p_on: on,
      p_km: km,
      p_gps_lat: gps?.lat ?? null,
      p_gps_lng: gps?.lng ?? null,
    })
    if (error) return fail(error)
    const row = (Array.isArray(data) ? data[0] : data) as DriverDutyLog | null
    if (!row) return fail('Duty update returned nothing')
    return ok(row)
  } catch (e) {
    return fail(e, 'Failed to update duty')
  }
}

/** My own trip summary for a date range (same SQL as the web Reports > Drivers report). */
export async function getMyTripSummary(from: string, to: string): Promise<ApiResult<DriverTripReport>> {
  try {
    const { data, error } = await supabase.rpc('driver_my_trip_summary', { p_from: from, p_to: to })
    if (error) return fail(error)
    return ok(normalizeDriverTripReport(data))
  } catch (e) {
    return fail(e, 'Failed to load your summary')
  }
}
