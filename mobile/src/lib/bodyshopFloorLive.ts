import { normalizeBodyshopPhysicalFloor } from './bodyshopFloorInchargeScope'

/** Vehicles in floor ops: stage 11–14, on Floor 2/3, or open bodyshop assignment. */
export function isLiveOnFloorRepairCard(input: {
  current_stage?: number | null
  operational_stage?: number | null
  pre_billing_stages_waived_at?: string | null
  overall_status?: string | null
  bodyshop_floor?: string | null
  hasOpenFloorAssignment?: boolean
}): boolean {
  const status = String(input.overall_status ?? 'active').trim().toLowerCase()
  if (status === 'closed' || status === 'cancelled' || status === 'delivered') return false

  const stage = Number(input.operational_stage ?? input.current_stage)
  const waivedToBilling =
    Boolean(String(input.pre_billing_stages_waived_at ?? '').trim())
    && Number.isFinite(stage)
    && stage >= 15

  if (waivedToBilling && !input.hasOpenFloorAssignment) return false

  if (input.hasOpenFloorAssignment) return true
  if (normalizeBodyshopPhysicalFloor(input.bodyshop_floor)) return true
  if (!Number.isFinite(stage)) return false
  return stage >= 11 && stage <= 14
}

export type BodyshopFloorVehicleListMode = 'live_on_floor' | 'intake_period'

export const BODYSHOP_FLOOR_LIVE_LIST_LABEL = 'On Floor (Live)'
export const BODYSHOP_FLOOR_TOTAL_KPI_LABEL = 'Total On Floor'