import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import {
  cardInReceivedDateRange,
  cardMatchesRepairLookup,
  getAdvisorFilterKey,
} from '../../../lib/api/bodyshopRepair'
import { isPreBillingStagesWaived } from '../../../lib/bodyshopBillingStage'
import { resolveOperationalStage, type OperationalStageContext } from '../../../lib/bodyshopOperationalStage'
import {
  isCustomerRemainingPending,
  isInsuranceDuePending,
} from '../../../lib/api/bodyshopSettlement'
import {
  fetchActiveAssignmentsForReport,
  resolveAssignmentForCard,
} from '../../../lib/bodyshopTrackerStatusReport'
import { effectiveDashboardDateRange } from './dashboardFilters'
import { cardInDashboardInflowRange } from './inflowDate'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { LIVE_WIP_STAGE_MAX, LIVE_WIP_STAGE_MIN } from './liveWip'

export type DashboardAssignmentMaps = Awaited<ReturnType<typeof fetchActiveAssignmentsForReport>>

export const emptyAssignmentMaps = (): DashboardAssignmentMaps => ({ byJobCard: {}, byRepairId: {} })

function isQcPassed(card: Pick<RepairCard, 'qc_status'>): boolean {
  return String(card.qc_status ?? '').trim().toLowerCase() === 'pass'
}

function isRiCompleted(card: Pick<RepairCard, 'reinspection_status'>): boolean {
  return String(card.reinspection_status ?? '').trim().toLowerCase() === 'completed'
}

/** Same clamp as Bodyshop Repair `clampStageUntilRiComplete`. */
function clampStageUntilRiComplete(
  card: Pick<RepairCard, 'qc_status' | 'reinspection_status' | 'pre_billing_stages_waived_at'>,
  stage: number,
): number {
  if (!Number.isFinite(stage) || stage < 1) return 1
  if (isPreBillingStagesWaived(card)) return stage
  if (isQcPassed(card) && !isRiCompleted(card)) return 14
  if (!isQcPassed(card) && stage > 13) return 13
  return stage
}

function advisorFilterMatches(card: RepairCard, advisorFilter: string): boolean {
  if (advisorFilter === 'ALL' || advisorFilter === 'all') return true
  if (getAdvisorFilterKey(card) === advisorFilter) return true
  return String(card.sa_name ?? '').trim() === advisorFilter
}

export function passesDashboardCardFilters(card: RepairCard, f: DashboardFilters): boolean {
  if (f.branch !== 'all' && String(card.branch ?? '').trim() !== f.branch) return false
  if (f.status !== 'all' && card.overall_status !== f.status) return false
  if (!advisorFilterMatches(card, f.advisor)) return false
  if (f.insurer !== 'ALL') {
    const kind = card.customer_type === 'cash' || card.customer_type === 'foc' ? 'Cash' : String(card.insurance_company ?? '').trim()
    if (kind !== f.insurer) return false
  }
  const q = f.search.trim()
  if (q && !cardMatchesRepairLookup(card, q)) return false
  return true
}

/** Branch / advisor / insurer / search / status — no received-date period clamp. */
export function toolbarFilteredRepairCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  return ds.repairCards.filter((card) => passesDashboardCardFilters(card, f))
}

/** Same period + branch + advisor + search + status scope as Bodyshop Repair toolbar. */
export function trackerScopedRepairCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  const { from, to } = effectiveDashboardDateRange(f.dateRange)
  const intakeMap = ds.receptionIntakeAtById
  return toolbarFilteredRepairCards(ds, f).filter((card) =>
    intakeMap
      ? cardInDashboardInflowRange(card, from, to, intakeMap)
      : cardInReceivedDateRange(card, from, to),
  )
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
  if (Number.isFinite(op) && op >= 1 && op <= 18) {
    return clampStageUntilRiComplete(card, op)
  }
  const assignment = assignmentForCard(ds, card)
  const resolved = resolveOperationalStage(card, operationalContextForCard(assignment))
  return clampStageUntilRiComplete(card, resolved)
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

/** WIP floor split — “Assign Floor pending” row: sum of stage queues 1–10 (All toolbar scope). */
export const WIP_FLOOR_ASSIGN_PENDING_STAGE_MIN = 1
export const WIP_FLOOR_ASSIGN_PENDING_STAGE_MAX = 10

export function stageQueueBandTotal(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  minStage: number,
  maxStage: number,
): number {
  let total = 0
  for (let stage = minStage; stage <= maxStage; stage += 1) {
    total += countStageQueue(ds, f, stage)
  }
  return total
}

export function cardsInStageQueueBand(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  minStage: number,
  maxStage: number,
): RepairCard[] {
  const out: RepairCard[] = []
  for (let stage = minStage; stage <= maxStage; stage += 1) {
    out.push(...cardsInStageQueue(ds, f, stage))
  }
  return out
}

export function assignmentRowForCard(ds: AccidentalDashboardDataset, card: RepairCard): Record<string, unknown> | undefined {
  return assignmentForCard(ds, card)
}