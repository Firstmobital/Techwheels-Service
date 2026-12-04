import { normalizeBodyshopPhysicalFloor } from './bodyshopFloorInchargeScope'

function isBillingRecordedForWaiver(card: {
  parts_entry_status?: string | null
  billed_amount?: number | null
}): boolean {
  if (card.billed_amount != null) return true
  return String(card.parts_entry_status ?? '').trim().toLowerCase() === 'billed'
}

export type BodyshopFloorCardInput = {
  current_stage?: number | null
  operational_stage?: number | null
  pre_billing_stages_waived_at?: string | null
  parts_entry_status?: string | null
  billed_amount?: number | null
  overall_status?: string | null
  bodyshop_floor?: string | null
  hasOpenFloorAssignment?: boolean
}

export function isPreBillingWaivedOffFloorOps(
  input: Pick<
    BodyshopFloorCardInput,
    'pre_billing_stages_waived_at' | 'parts_entry_status' | 'billed_amount'
  >,
): boolean {
  if (!String(input.pre_billing_stages_waived_at ?? '').trim()) return false
  return isBillingRecordedForWaiver(input)
}

export function isLiveOnFloorRepairCard(input: BodyshopFloorCardInput): boolean {
  const status = String(input.overall_status ?? 'active').trim().toLowerCase()
  if (status === 'closed' || status === 'cancelled' || status === 'delivered') return false

  if (isPreBillingWaivedOffFloorOps(input) && !input.hasOpenFloorAssignment) return false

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