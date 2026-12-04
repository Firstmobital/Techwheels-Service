/** Bodyshop Floor page: active repair cards on operational stages 11–14 only. */

export type BodyshopFloorStageCardInput = {
  current_stage?: number | null
  operational_stage?: number | null
  overall_status?: string | null
}

export function bodyshopFloorStageNumber(
  input: Pick<BodyshopFloorStageCardInput, 'current_stage' | 'operational_stage'>,
): number {
  return Number(input.operational_stage ?? input.current_stage)
}

export function isBodyshopFloorStageRepairCard(input: BodyshopFloorStageCardInput): boolean {
  const status = String(input.overall_status ?? 'active').trim().toLowerCase()
  if (status === 'closed' || status === 'cancelled' || status === 'delivered') return false
  const stage = bodyshopFloorStageNumber(input)
  return Number.isFinite(stage) && stage >= 11 && stage <= 14
}

/** @deprecated Use isBodyshopFloorStageRepairCard */
export const isLiveOnFloorRepairCard = isBodyshopFloorStageRepairCard

export const BODYSHOP_FLOOR_TOTAL_KPI_LABEL = 'Total On Floor'

export const BODYSHOP_FLOOR_STAGES_LABEL = 'Stages 11–14'