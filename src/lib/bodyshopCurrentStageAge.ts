import type { RepairCard } from './api/bodyshopRepair'

function pickIso(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    const s = String(c ?? '').trim()
    if (s) return s
  }
  return null
}

function surveyDoneAt(card: Pick<RepairCard, 'bodyshop_survey_manager_verified_at' | 'survey_date' | 'customer_survey_decided_at'>): string | null {
  return pickIso(card.customer_survey_decided_at, card.bodyshop_survey_manager_verified_at, card.survey_date)
}

/**
 * When the vehicle likely entered its current operational stage (matches dashboard WIP / floorOpsMetrics).
 */
export function operationalStageSinceIso(card: RepairCard, effectiveStage: number): string | null {
  const op = Math.max(1, Math.min(18, Math.floor(Number(effectiveStage) || 1)))
  const received = pickIso(card.received_at, card.created_at)
  const surveyDone = surveyDoneAt(card)

  if (op >= 1 && op <= 6) return received
  if (op === 7 || op === 8) return pickIso(card.estimation_at) ?? received
  if (op === 9) {
    return pickIso(card.claim_intimated_at, card.survay_info_at, card.survay_info_updated_at, card.estimation_at) ?? received
  }
  if (op === 10) return pickIso(surveyDone, card.estimation_at) ?? received
  if (op === 11 || op === 12) return pickIso(card.bodyshop_floor_since_at, surveyDone) ?? received
  if (op === 13) return pickIso(card.qc_checked_at, card.bodyshop_floor_since_at) ?? received
  if (op === 14) return pickIso(card.qc_passed_at, card.qc_checked_at, card.bodyshop_floor_since_at) ?? received
  if (op === 15) return pickIso(card.reinspection_at, card.qc_passed_at) ?? received
  if (op === 16) return pickIso(card.updated_at, card.reinspection_at, card.qc_passed_at) ?? received
  if (op === 17) return pickIso(card.updated_at, card.reinspection_at) ?? received
  return pickIso(card.updated_at, card.delivery_marked_at) ?? received
}

/** Short label for tracker cards: "2d 5h" or "3h 12m". */
export function formatStageStandingDuration(sinceIso: string | null | undefined, now = new Date()): string | null {
  const raw = String(sinceIso ?? '').trim()
  if (!raw) return null
  const start = new Date(raw)
  if (Number.isNaN(start.getTime())) return null
  const ms = now.getTime() - start.getTime()
  if (ms < 0) return null
  const totalMins = Math.floor(ms / 60_000)
  const days = Math.floor(totalMins / (60 * 24))
  const hours = Math.floor((totalMins % (60 * 24)) / 60)
  const mins = totalMins % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${Math.max(1, mins)}m`
}

export function activeStageStandingLine(card: RepairCard, effectiveStage: number): string | null {
  if (String(card.overall_status ?? '') !== 'active') return null
  const since = operationalStageSinceIso(card, effectiveStage)
  return formatStageStandingDuration(since)
}