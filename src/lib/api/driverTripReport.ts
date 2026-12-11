/**
 * driverTripReport.ts (web API) — DRIVER-001 Phase 6.
 * Reports > Drivers reads one RPC: driver_trip_report (admin or driver_management view,
 * dealer-scoped server-side). Calculation lives in SQL driver_trip_report_core (DBL-0201).
 */
import { supabase } from '../supabase'
import { ok, fail, type ApiResult } from './types'
import { DRIVER_ON_TIME_GRACE_MINUTES, normalizeDriverTripReport, type DriverTripReport } from '../driverTripReport'

export async function loadDriverTripReport(input: {
  from: string
  to: string
  branch?: string | null
  graceMinutes?: number
}): Promise<ApiResult<DriverTripReport>> {
  try {
    const branch = input.branch && input.branch !== 'ALL' ? input.branch : null
    const { data, error } = await supabase.rpc('driver_trip_report', {
      p_from: input.from,
      p_to: input.to,
      p_branch: branch,
      p_grace_minutes: input.graceMinutes ?? DRIVER_ON_TIME_GRACE_MINUTES,
    })
    if (error) return fail(error)
    return ok(normalizeDriverTripReport(data))
  } catch (e) {
    return fail(e, 'Failed to load the driver report')
  }
}
