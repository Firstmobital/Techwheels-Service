/** Gate In (DBL-0314): read the plate from a photo, look the car up, save, and list what still waits for Service Buddy. */
import { supabase } from '../supabase'
import { fail, ok, type ApiResult } from './types'

export type VehicleType = 'EV' | 'PV'
export type PlateRead = { reg_number: string | null; clear: boolean }
export type GateInLookup = { reg_number: string; known: boolean; vehicle_type: VehicleType | null; model: string | null }
export type GateInEntry = {
  id: number
  reg_number: string
  vehicle_type: VehicleType
  model: string | null
  service_buddy_status: 'pending' | 'done' | 'cancelled'
  created_at: string
  service_buddy_at: string | null
}

export async function readPlate(image: string, mime: string): Promise<ApiResult<PlateRead>> {
  const { data, error } = await supabase.functions.invoke('gate-plate-read', { body: { image, mime } })
  if (error) {
    // The function's own message is in the response body.
    const body = await (error as { context?: Response }).context?.json?.().catch(() => null)
    return fail(body?.error || 'The photo could not be read. Check the internet, or type the number.')
  }
  return ok({ reg_number: data?.reg_number ?? null, clear: data?.clear === true })
}

export async function lookupGateInCar(reg: string): Promise<ApiResult<GateInLookup>> {
  const { data, error } = await supabase.rpc('gate_in_lookup', { p_reg: reg })
  return error ? fail(error.message) : ok(data as GateInLookup)
}

export async function saveGateIn(reg: string, type: VehicleType, aiReg: string | null): Promise<ApiResult<{ already_waiting: boolean }>> {
  const { data, error } = await supabase.rpc('gate_in_save', { p_reg: reg, p_vehicle_type: type, p_ai_reg: aiReg })
  return error ? fail(error.message) : ok(data as { already_waiting: boolean })
}

export async function listGateIns(): Promise<ApiResult<GateInEntry[]>> {
  const { data, error } = await supabase.rpc('gate_in_list')
  return error ? fail(error.message) : ok((data ?? []) as GateInEntry[])
}

export async function setGateInStatus(id: number, status: 'done' | 'cancelled'): Promise<ApiResult<null>> {
  const { error } = await supabase.rpc('gate_in_set_status', { p_id: id, p_status: status })
  return error ? fail(error.message) : ok(null)
}
