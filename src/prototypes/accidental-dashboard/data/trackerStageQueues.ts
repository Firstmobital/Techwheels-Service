import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import { cardInReceivedDateRange, cardMatchesRepairLookup } from '../../../lib/api/bodyshopRepair'
import { resolveOperationalStage, type OperationalStageContext } from '../../../lib/bodyshopOperationalStage'
import {
  isCustomerRemainingPending,
  isInsuranceDuePending,
} from '../../../lib/api/bodyshopSettlement'
import {
  fetchActiveAssignmentsForReport,
  resolveAssignmentForCard,
} from '../../../lib/bodyshopTrackerStatusReport'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { LIVE_WIP_STAGE_MAX, LIVE_WIP_STAGE_MIN } from './liveWip'

export type DashboardAssignmentMaps = Awaited<ReturnType<typeof fetchActiveAssignmentsForReport>>

export const emptyAssignmentMaps = (): DashboardAssignmentMaps => ({ byJobCard: {}, byRepairId: {} })

function passesDashboardCardFilters(card: RepairCard, f: DashboardFilters): boolean {
  if (f.branch !== 'all' && String(card.branch ?? '').trim() !== f.branch) return false
  if (f.status !== 'all' && card.overall_status !== f.status) return false
  if (f.advisor !== 'ALL' && String(card.sa_name ?? '').trim() !== f.advisor) return false
  if (f.insurer !== 'ALL') {
    const kind = card.customer_type === 'cash' || card.customer_type === 'foc' ? 'Cash' : String(card.insurance_company ?? '').trim()
    if (kind !== f.insurer) return false
  }
  const q = f.search.trim()
  if (q && !cardMatchesRepairLookup(card, q)) return false
  return true
}

/** Same period + branch + advisor + search + status scope as Bodyshop Repair toolbar. */
export function trackerScopedRepairCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  const { from, to } = f.dateRange
  return ds.repairCards.filter((card) => {
    if (!passesDashboardCardFilters(card, f)) return false
    if (!cardInReceivedDateRange(card, from, to)) return false
    return true
  })
}

function assignmentForCard(ds: AccidentalDashboardDataset, card: RepairCard): Record<string, unknown> | undefined {
  const maps = ds.assignmentMaps ?? emptyAssignmentMaps()
  return resolveAssignmentForCard(card, maps) as Record<string, unknown> | undefined
}

function operationalContextForCard(
  assignment: Record<string, unknown> | undefined,
): OperationalStageContext {
  const floorCompleted = Boolean(String(assignment?.bs_floor_completed_at ?? '').trim())
  return { floorCompleted }
}

export function operationalStageForCard(ds: AccidentalDashboardDataset, card: RepairCard): number {
  const op = Number(card.operational_stage)
  if (Number.isFinite(op) && op >= 1 && op <= 18) return op
  const assignment = assignmentForCard(ds, card)
  return resolveOperationalStage(card, operationalContextForCard(assignment))
}

/** Bodyshop Repair `isCardInStageQueue` — active card’s earliest incomplete stage. */
export function isCardInStageQueue(ds: AccidentalDashboardDataset, card: RepairCard, stage: number): boolean {
  if (card.overall_status !== 'active') return false
  return operationalStageForCard(ds, card) === stage
}

export function countStageQueue(ds: AccidentalDashboardDataset, f: DashboardFilters, stage: number): number {
  let n = 0
  for (const card of trackerScopedRepairCards(ds, f)) {
    if (isCardInStageQueue(ds, card, stage)) n += 1
  }
  return n
}

export function countTrackerInflow(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  return trackerScopedRepairCards(ds, f).length
}

export function countInsurancePaymentPending(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  let n = 0
  for (const card of trackerScopedRepairCards(ds, f)) {
    if (isInsuranceDuePending(card)) n += 1
  }
  return n
}

export function countCustomerPaymentPending(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  let n = 0
  for (const card of trackerScopedRepairCards(ds, f)) {
    if (isCustomerRemainingPending(card)) n += 1
  }
  return n
}

export function cardsInStageQueue(ds: AccidentalDashboardDataset, f: DashboardFilters, stage: number): RepairCard[] {
  return trackerScopedRepairCards(ds, f).filter((c) => isCardInStageQueue(ds, c, stage))
}

/** Sum of stage-queue counts 1–15 (one card = one stage; matches tracker WIP band). */
export function liveWipStageQueueTotal(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  let total = 0
  for (let stage = LIVE_WIP_STAGE_MIN; stage <= LIVE_WIP_STAGE_MAX; stage += 1) {
    total += countStageQueue(ds, f, stage)
  }
  return total
}

export function cardsInLiveWipStageBand(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  const out: RepairCard[] = []
  for (let stage = LIVE_WIP_STAGE_MIN; stage <= LIVE_WIP_STAGE_MAX; stage += 1) {
    out.push(...cardsInStageQueue(ds, f, stage))
  }
  return out
}

export function assignmentRowForCard(ds: AccidentalDashboardDataset, card: RepairCard): Record<string, unknown> | undefined {
  return assignmentForCard(ds, card)
}