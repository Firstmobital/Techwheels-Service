/**
 * receptionPickups.ts — vehicles a driver picked up that still need a reception
 * entry ("pickup cars, inward due", DRIVER-001 / DBL-0254). Same file on web and mobile.
 */
import { supabase } from '../supabase'
import { ok, fail, type ApiResult } from './types'

export interface ReceptionPickupDue {
  trip_id: number
  /** in_transit = driver has the vehicle; completed = handed over at the workshop. */
  status: 'in_transit' | 'completed'
  reg_number: string
  model: string | null
  fuel_type: string | null
  customer_name: string | null
  customer_phone: string | null
  branch: string | null
  service_type: string | null
  complaint_description: string | null
  remarks: string | null
  odometer: number | null
  driver_name: string | null
  handed_over_to_name: string | null
  picked_at: string | null
  handed_over_at: string | null
}

export async function listReceptionPickupsDue(): Promise<ApiResult<ReceptionPickupDue[]>> {
  try {
    const { data, error } = await supabase.rpc('list_reception_pickup_due')
    return error ? fail(error) : ok((data ?? []) as ReceptionPickupDue[])
  } catch (e) {
    return fail(e, 'Could not load pickup cars')
  }
}

/** The part of the reception form the driver's trip already answers. */
export function pickupPrefill(trip: ReceptionPickupDue, modelOptions: string[]) {
  const key = (v: string | null) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  const model = modelOptions.find((m) => key(m) === key(trip.model)) ?? ''
  const fuel = String(trip.fuel_type ?? '').trim().toUpperCase()
  const digits = String(trip.customer_phone ?? '').replace(/\D/g, '')
  return {
    reg_number: trip.reg_number.replace(/\s+/g, '').toUpperCase(),
    km_reading: trip.odometer == null ? '' : String(trip.odometer),
    model,
    fuel_type: (fuel === 'EV' || fuel === 'PV' ? fuel : '') as 'EV' | 'PV' | '',
    owner_name: String(trip.customer_name ?? '').trim(),
    owner_phone: digits.length >= 10 ? digits.slice(-10) : '',
    source: 'Driver Pickup',
  }
}
