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

export type BodyshopFloorStageCardRow = BodyshopFloorStageCardInput & {
  job_card_no?: string | null
  updated_at?: string | null
  created_at?: string | null
}

function repairCardRowUpdatedAtMs(row: BodyshopFloorStageCardRow): number {
  const updated = String(row.updated_at ?? '').trim()
  if (updated) {
    const t = new Date(updated).getTime()
    if (Number.isFinite(t)) return t
  }
  const created = String(row.created_at ?? '').trim()
  const t = new Date(created).getTime()
  return Number.isFinite(t) ? t : 0
}

/** Stages 11–14, active, one row per JC (latest updated) — Bodyshop Floor list scope. */
export function filterLatestBodyshopFloorStageCards<T extends BodyshopFloorStageCardRow>(rows: T[]): T[] {
  const latestByJc = new Map<string, T>()
  for (const row of rows) {
    if (!isBodyshopFloorStageRepairCard(row)) continue
    const jc = String(row.job_card_no ?? '').trim().toUpperCase()
    if (!jc) continue
    const prev = latestByJc.get(jc)
    if (!prev || repairCardRowUpdatedAtMs(row) >= repairCardRowUpdatedAtMs(prev)) {
      latestByJc.set(jc, row)
    }
  }
  return Array.from(latestByJc.values())
}