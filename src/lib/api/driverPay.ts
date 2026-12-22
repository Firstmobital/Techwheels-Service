/**
 * driverPay.ts — driver tracker, road KM and driver payments (DRIVER-001 Phase 9, DBL-0255).
 * Every number is worked out in the database; every write goes through an RPC that checks who is asking.
 */
import { supabase } from '../supabase'
import { ok, fail, type ApiResult } from './types'
import type { DriverTripStatus, DriverTripType } from '../driverTripStatus'

export type RoadKmStatus = 'no_location' | 'no_workshop' | 'queued' | 'processing' | 'done' | 'failed' | 'manual'
export type DriverPayStatus = 'running' | 'due' | 'sent' | 'approved' | 'paid' | 'rejected' | 'reversed'
export type DriverTripFlag = 'location_reached' | 'location_address' | 'handover_far' | 'odometer_differs'

export interface DriverTrackerRow {
  code: string
  name: string
  pickups_today: number
  pickups_week: number
  pickups_month: number
  drops_today: number
  drops_week: number
  drops_month: number
  km_today: number
  km_week: number
  km_month: number
  due_trips: number
  due_amount: number
  current: { id: number; trip_type: DriverTripType; status: DriverTripStatus; reg_number: string; updated_at: string } | null
}

export interface DriverTracker {
  today: string
  week_from: string
  month_from: string
  rate_per_km: number | null
  maps_key_ready: boolean
  is_admin: boolean
  can_send: boolean
  drivers: DriverTrackerRow[]
}

export interface DriverRegisterTrip {
  trip_id: number
  done_day: string | null
  trip_type: DriverTripType
  status: DriverTripStatus
  reg_number: string
  model: string | null
  customer_name: string | null
  driver_employee_code: string
  driver_name: string
  workshop: string | null
  branch: string | null
  assigned_at: string | null
  picked_at: string | null
  completed_at: string | null
  updated_at: string
  point_lat: number | null
  point_lng: number | null
  point_source: 'gps' | 'reached' | 'address' | null
  road_km: number | null
  road_km_status: RoadKmStatus | null
  road_km_error: string | null
  amount: number | null
  pay_status: DriverPayStatus
  payment_id: number | null
  flags: DriverTripFlag[]
}

export interface DriverRegister {
  from: string
  to: string
  truncated: boolean
  trips: DriverRegisterTrip[]
}

export interface DriverPeriodRow {
  period_from: string
  period_to: string
  code: string
  name: string
  pickups: number
  drops: number
  km: number
  km_missing: number
  amount: number
  paid: number
}

export interface DriverWorkshop {
  id: number
  name: string
  branch: string
  gps_lat: number
  gps_lng: number
  is_active: boolean
  confirmed_at: string | null
}

export interface DriverPayRate {
  id: number
  rate_per_km: number
  set_by: string | null
  set_at: string
}

export interface DriverPayment {
  id: number
  branch: string
  driver_employee_code: string
  driver_name: string
  trip_count: number
  total_km: number
  rate_per_km: number
  amount: number
  status: Exclude<DriverPayStatus, 'running' | 'due'>
  sent_by: string | null
  sent_at: string
  approved_by: string | null
  approved_at: string | null
  rejected_by: string | null
  rejected_at: string | null
  reject_reason: string | null
  paid_by: string | null
  paid_at: string | null
  voucher_no: string | null
  trips: { trip_id: number; trip_type: DriverTripType; trip_date: string; reg_number: string; road_km: number; km_source: string; amount: number }[]
}

async function call<T>(fn: string, args: Record<string, unknown>, fallback: string): Promise<ApiResult<T>> {
  try {
    const { data, error } = await supabase.rpc(fn, args)
    return error ? fail(error, fallback) : ok(data as T)
  } catch (e) {
    return fail(e, fallback)
  }
}

export const loadDriverTracker = (branch: string | null) =>
  call<DriverTracker>('driver_tracker', { p_branch: branch }, 'Could not load the tracker')

/** No dates: the last 3 days and every running trip. dueOnly: all unpaid finished trips, whatever their age. */
export const loadDriverRegister = (f: { from?: string; to?: string; driverCode?: string | null; branch?: string | null; dueOnly?: boolean }) =>
  call<DriverRegister>('driver_trip_register', {
    p_from: f.from ?? null, p_to: f.to ?? null, p_driver_code: f.driverCode ?? null, p_branch: f.branch ?? null, p_due_only: f.dueOnly ?? false,
  }, 'Could not load the trips')

export const loadDriverPeriods = (period: 'week' | 'month', branch: string | null) =>
  call<DriverPeriodRow[]>('driver_period_summary', { p_period: period, p_branch: branch }, 'Could not load the summary')

export const setTripWorkshop = (tripId: number, workshopId: number) =>
  call<null>('driver_trip_set_workshop', { p_trip_id: tripId, p_workshop_id: workshopId }, 'Could not change the workshop')

/** km null = forget the typed KM and ask Google again. */
export const setTripKm = (tripId: number, km: number | null, reason?: string) =>
  call<null>('driver_trip_set_km', { p_trip_id: tripId, p_km: km, p_reason: reason ?? null }, 'Could not save the KM')

export const setDriverPayRate = (rate: number) => call<null>('driver_pay_rate_set', { p_rate: rate }, 'Could not save the rate')
export const setDriverMapsKey = (key: string) => call<null>('driver_maps_key_set', { p_key: key }, 'Could not save the key')

export const saveDriverWorkshop = (w: { id: number | null; name: string; branch: string; lat: number; lng: number; isActive: boolean }) =>
  call<number>('driver_workshop_save', {
    p_id: w.id, p_name: w.name, p_branch: w.branch, p_lat: w.lat, p_lng: w.lng, p_is_active: w.isActive,
  }, 'Could not save the workshop')

/** expected = the total on screen; the server refuses if it has changed. */
export const sendDriverPayment = (tripIds: number[], expected: number) =>
  call<DriverPayment>('driver_payment_send', { p_trip_ids: tripIds, p_expected: expected }, 'Could not send the payment')

export const listDriverPayments = (branch: string, open: boolean) =>
  call<DriverPayment[]>('driver_payments_list', { p_branch: branch, p_open: open }, 'Could not load driver payments')

export const decideDriverPayment = (id: number, approve: boolean, reason?: string) =>
  call<DriverPayment>('driver_payment_decide', { p_payment_id: id, p_approve: approve, p_reason: reason ?? null }, 'Could not save the decision')

export const payDriverPayment = (id: number) =>
  call<{ voucher_no: string | null; cash_in_hand?: number }>('driver_payment_pay', { p_payment_id: id }, 'Could not pay')

export async function listDriverWorkshops(): Promise<ApiResult<DriverWorkshop[]>> {
  try {
    const { data, error } = await supabase.from('driver_workshops')
      .select('id, name, branch, gps_lat, gps_lng, is_active, confirmed_at').order('id')
    if (error) return fail(error)
    return ok(((data ?? []) as DriverWorkshop[]).map((w) => ({ ...w, gps_lat: Number(w.gps_lat), gps_lng: Number(w.gps_lng) })))
  } catch (e) {
    return fail(e, 'Could not load the workshops')
  }
}

export async function listDriverPayRates(): Promise<ApiResult<DriverPayRate[]>> {
  try {
    const { data, error } = await supabase.from('driver_pay_rates').select('id, rate_per_km, set_by, set_at').order('id', { ascending: false }).limit(5)
    return error ? fail(error) : ok((data ?? []) as DriverPayRate[])
  } catch (e) {
    return fail(e, 'Could not load the rate')
  }
}

export const PAY_STATUS_LABEL: Record<DriverPayStatus, string> = {
  running: 'Trip running',
  due: 'To send',
  sent: 'Waiting for approval',
  approved: 'Approved, to pay',
  paid: 'Paid',
  rejected: 'Rejected',
  reversed: 'Voucher reversed',
}

export const TRIP_FLAG_LABEL: Record<DriverTripFlag, string> = {
  location_reached: 'No GPS at the last step; the "reached" location is used',
  location_address: 'No GPS from the phone; the booking address pin is used',
  handover_far: 'Handover was pressed more than 1 km from the workshop',
  odometer_differs: 'Odometer KM is far from the road KM',
}

/** What to show in place of a missing road KM. */
export function roadKmText(t: Pick<DriverRegisterTrip, 'road_km' | 'road_km_status'>, keyReady: boolean): string {
  if (t.road_km !== null && t.road_km !== undefined) return `${Number(t.road_km).toFixed(1)} km`
  switch (t.road_km_status) {
    case 'queued':
    case 'processing':
      return keyReady ? 'Working out…' : 'Waiting for Google key'
    case 'no_location':
      return 'No location'
    case 'no_workshop':
      return 'No workshop'
    case 'failed':
      return 'Failed'
    default:
      return '—'
  }
}
