/** driverPay.ts — free trips, workshops and the driver's own KM money (DRIVER-001 Phase 9, DBL-0255). */
import { supabase } from '../supabase'
import { ok, fail, type ApiResult } from './types'
import { normalizeDriverTrip, type DriverTrip } from './driverTrips'

export interface OpenDriverTrip {
  id: number
  trip_type: 'pickup' | 'drop'
  reg_number: string
  model: string | null
  customer_name: string | null
  address: string | null
  branch: string | null
  scheduled_at: string | null
  service_type: string | null
}

export interface DriverWorkshop {
  id: number
  name: string
  branch: string
}

/** Rupees and KM. due = finished, not yet sent for payment. */
export interface DriverMyPay {
  km: number
  due: number
  sent: number
  approved: number
  paid: number
  km_missing: number
}

export async function listOpenDriverTrips(): Promise<ApiResult<OpenDriverTrip[]>> {
  try {
    const { data, error } = await supabase.rpc('driver_open_trips')
    if (error) return fail(error)
    return ok(((data ?? []) as OpenDriverTrip[]).map((t) => ({ ...t, id: Number(t.id) })))
  } catch (e) {
    return fail(e, 'Could not load the free trips')
  }
}

/** Take a free trip. The first driver to tap gets it; the others are told it is gone. */
export async function claimDriverTrip(tripId: number): Promise<ApiResult<DriverTrip>> {
  try {
    const { data, error } = await supabase.rpc('driver_trip_claim', { p_trip_id: tripId })
    if (error) return fail(error)
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
    return row ? ok(normalizeDriverTrip(row)) : fail('Could not take this trip')
  } catch (e) {
    return fail(e, 'Could not take this trip')
  }
}

export async function listDriverWorkshops(): Promise<ApiResult<DriverWorkshop[]>> {
  try {
    const { data, error } = await supabase.from('driver_workshops').select('id, name, branch').eq('is_active', true).order('id')
    return error ? fail(error) : ok((data ?? []) as DriverWorkshop[])
  } catch (e) {
    return fail(e, 'Could not load the workshops')
  }
}

export async function getMyDriverPay(from: string, to: string): Promise<ApiResult<DriverMyPay>> {
  try {
    const { data, error } = await supabase.rpc('driver_my_pay', { p_from: from, p_to: to })
    return error ? fail(error) : ok(data as DriverMyPay)
  } catch (e) {
    return fail(e, 'Could not load your payments')
  }
}
