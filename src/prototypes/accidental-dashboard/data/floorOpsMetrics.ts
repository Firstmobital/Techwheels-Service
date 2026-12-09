import { STAGE_LABELS, type RepairCard } from '../../../lib/api/bodyshopRepair'
import { PIPELINE_STAGE_FILTER_BUCKETS, PIPELINE_STAGE_FILTER_LABELS } from '../../../lib/bodyshopFloorWork/pipelineStageFilter'
import { isLiveOnFloorRepairCard } from '../../../lib/bodyshopFloorLive'
import { normalizeBodyshopPhysicalFloor } from '../../../lib/bodyshopFloorInchargeScope'
import {
  classifyFloorWorkPipelineStage,
  emptyPipelineStageCounts,
  pipelineStageHasWorkerAssignment,
  type FloorWorkPipelineStageBucket,
} from '../../../lib/bodyshopFloorWork/pipelineStageFilter'
import {
  cardsInLiveWipStageBand,
  emptyAssignmentMaps,
  operationalStageForCard,
  passesDashboardCardFilters,
  stageQueueBandTotal,
  WIP_FLOOR_ASSIGN_PENDING_STAGE_MAX,
  WIP_FLOOR_ASSIGN_PENDING_STAGE_MIN,
  type DashboardAssignmentMaps,
} from './trackerStageQueues'
import { dashboardLiveSnapshotFilters } from './dashboardFilters'
import { resolveAssignmentForCard } from '../../../lib/bodyshopTrackerStatusReport'
import type { DashboardFilters } from '../types'
import type { FloorZone } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'

/** Likely on-floor before assignments load (supplement fetch). */
export function cardLikelyOnFloorOps(card: RepairCard): boolean {
  if (String(card.overall_status ?? 'active').toLowerCase() === 'delivered') return false
  if (String(card.overall_status ?? '').toLowerCase() === 'cancelled') return false
  const stage = Number(card.operational_stage ?? card.current_stage)
  return Number.isFinite(stage) && stage >= 11 && stage <= 14
}

function floorOpsCards(ds: AccidentalDashboardDataset): RepairCard[] {
  return ds.floorOpsRepairCards?.length ? ds.floorOpsRepairCards : ds.repairCards
}

function assignmentMaps(ds: AccidentalDashboardDataset): DashboardAssignmentMaps {
  return ds.floorOpsAssignmentMaps ?? ds.assignmentMaps ?? emptyAssignmentMaps()
}

function assignmentForCard(ds: AccidentalDashboardDataset, card: RepairCard): Record<string, unknown> | undefined {
  return resolveAssignmentForCard(card, assignmentMaps(ds)) as Record<string, unknown> | undefined
}

/** Bodyshop Floor list scope: branch/status/advisor/search — not received-date period. */
export function liveOnFloorScopedCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  const out: RepairCard[] = []
  for (const card of floorOpsCards(ds)) {
    if (!passesDashboardCardFilters(card, f)) continue
    if (
      !isLiveOnFloorRepairCard({
        current_stage: card.current_stage,
        operational_stage: card.operational_stage,
        overall_status: card.overall_status,
      })
    ) {
      continue
    }
    out.push(card)
  }
  return out
}

export function totalLiveOnFloor(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  return liveOnFloorScopedCards(ds, f).length
}

/** Sum of stage queues 1–10 — same All-scope as stage ribbon (one card at its queue stage). */
export function countAssignFloorPending(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  return stageQueueBandTotal(
    ds,
    dashboardLiveSnapshotFilters(f),
    WIP_FLOOR_ASSIGN_PENDING_STAGE_MIN,
    WIP_FLOOR_ASSIGN_PENDING_STAGE_MAX,
  )
}

export function floorZoneForCard(card: RepairCard): FloorZone | undefined {
  const norm = normalizeBodyshopPhysicalFloor(card.bodyshop_floor)
  if (norm === 'Floor 2') return 'Second Floor'
  if (norm === 'Floor 3') return 'Third Floor'
  return undefined
}

export function floorZoneCountsLiveOnFloor(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
): Record<FloorZone, number> {
  const out: Record<FloorZone, number> = { 'Second Floor': 0, 'Third Floor': 0 }
  for (const card of liveOnFloorScopedCards(ds, f)) {
    const zone = floorZoneForCard(card)
    if (!zone) continue
    out[zone] += 1
  }
  return out
}

export function pipelineStageForCard(ds: AccidentalDashboardDataset, card: RepairCard): FloorWorkPipelineStageBucket {
  const row = assignmentForCard(ds, card)
  return classifyFloorWorkPipelineStage(row, {
    hasAssignment: pipelineStageHasWorkerAssignment(row),
  })
}

export function floorWorkLaneCounts(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
): Record<FloorWorkPipelineStageBucket, number> {
  const out = emptyPipelineStageCounts()
  for (const card of liveOnFloorScopedCards(ds, f)) {
    const bucket = pipelineStageForCard(ds, card)
    out[bucket] += 1
  }
  return out
}

export function liveOnFloorCardsInZone(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  zone: FloorZone,
): RepairCard[] {
  return liveOnFloorScopedCards(ds, f).filter((c) => floorZoneForCard(c) === zone)
}

export function liveOnFloorCardsInWorkLane(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  bucket: FloorWorkPipelineStageBucket,
): RepairCard[] {
  return liveOnFloorScopedCards(ds, f).filter((c) => pipelineStageForCard(ds, c) === bucket)
}
export type WipZone = FloorZone | 'none'

export type WipGridRow = {
  key: string
  label: string
  group: 'before' | 'floor' | 'after'
  cells: Record<WipZone, RepairCard[]>
}

const BEFORE_FLOOR: { key: string; label: string; stages: number[] }[] = [
  { key: 'pre_estimate', label: 'Receiving → estimate', stages: [1, 2, 3, 4, 5, 6] },
  { key: 'pre_approval', label: 'Estimate approval + intimation', stages: [7, 8] },
  { key: 'pre_survey', label: 'Survey', stages: [9] },
  { key: 'pre_assign', label: 'Waiting to assign floor', stages: [10] },
]
const AFTER_FLOOR: { key: string; label: string; stages: number[] }[] = [
  { key: 'post_billing', label: 'Billing', stages: [15] },
]

function liveWipScoped(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  const snap = { ...dashboardLiveSnapshotFilters(f), branch: f.branch, advisor: f.advisor, insurer: f.insurer, search: f.search }
  return cardsInLiveWipStageBand(ds, snap)
}

function emptyCells(): Record<WipZone, RepairCard[]> {
  return { 'Second Floor': [], 'Third Floor': [], none: [] }
}

/**
 * All Live WIP cars (stages 1–15) by where they are: rows = stage before floor / floor lane / after floor,
 * columns = 2nd floor, 3rd floor, floor not assigned.
 */
export function wipFloorGrid(ds: AccidentalDashboardDataset, f: DashboardFilters): { rows: WipGridRow[]; byZone: Record<WipZone, number>; total: number } {
  const onFloorIds = new Set(liveOnFloorScopedCards(ds, f).map((c) => c.id))
  const rows: WipGridRow[] = [
    ...BEFORE_FLOOR.map((r) => ({ key: r.key, label: r.label, group: 'before' as const, cells: emptyCells() })),
    ...PIPELINE_STAGE_FILTER_BUCKETS.map((b) => ({ key: b, label: `Floor · ${PIPELINE_STAGE_FILTER_LABELS[b]}`, group: 'floor' as const, cells: emptyCells() })),
    ...AFTER_FLOOR.map((r) => ({ key: r.key, label: r.label, group: 'after' as const, cells: emptyCells() })),
  ]
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const byZone: Record<WipZone, number> = { 'Second Floor': 0, 'Third Floor': 0, none: 0 }
  const cards = liveWipScoped(ds, f)
  for (const card of cards) {
    const zone: WipZone = floorZoneForCard(card) ?? 'none'
    byZone[zone] += 1
    let key: string
    if (onFloorIds.has(card.id)) key = pipelineStageForCard(ds, card)
    else {
      const st = operationalStageForCard(ds, card)
      key = [...BEFORE_FLOOR, ...AFTER_FLOOR].find((r) => r.stages.includes(st))?.key
        ?? (st >= 11 && st <= 14 ? pipelineStageForCard(ds, card) : 'pre_estimate')
    }
    byKey.get(key)?.cells[zone].push(card)
  }
  return { rows, byZone, total: cards.length }
}

const LANE_ROLE: Partial<Record<FloorWorkPipelineStageBucket, string[]>> = {
  denting: ['dentor', 'dentor_helper'],
  painting: ['painter', 'painter_helper'],
  technician: ['technician'],
  rubbing: ['rubbing'],
}

function surveyDoneAt(card: RepairCard): string | null {
  return card.bodyshop_survey_manager_verified_at ?? card.survey_date ?? null
}

/** Workflow queue stage — survey, billing, etc. (not floor lane in/out timestamps). */
export function operationalStageSinceIso(ds: AccidentalDashboardDataset, card: RepairCard): string | null {
  const op = operationalStageForCard(ds, card)
  const surveyDone = surveyDoneAt(card)
  const assignment = assignmentForCard(ds, card)
  const floorDone = assignment?.bs_floor_completed_at ? String(assignment.bs_floor_completed_at) : null
  const received = card.received_at ?? card.created_at ?? null
  if (op >= 1 && op <= 6) return received
  if (op === 7 || op === 8) return card.estimation_at ?? received
  if (op === 9) return card.claim_intimated_at ?? card.survay_info_at ?? card.estimation_at ?? received
  if (op === 10) return surveyDone ?? card.estimation_at ?? received
  if (op === 11 || op === 12) return card.bodyshop_floor_since_at ?? surveyDone ?? received
  if (op === 13 || op === 14) return floorDone ?? card.bodyshop_floor_since_at ?? received
  if (op === 15) return card.reinspection_at ?? card.qc_passed_at ?? received
  return received
}

/**
 * When the car entered its *current* step for the WIP location view:
 * on the floor → denting/painting in_ts (or floor-since); otherwise operational stage since.
 */
export function liveWipStepSinceIso(ds: AccidentalDashboardDataset, card: RepairCard): string | null {
  const onFloor = isLiveOnFloorRepairCard({
    current_stage: card.current_stage,
    operational_stage: card.operational_stage,
    overall_status: card.overall_status,
  })
  if (onFloor) {
    const lane = pipelineStageForCard(ds, card)
    const row = assignmentForCard(ds, card)
    for (const role of LANE_ROLE[lane] ?? []) {
      const inTs = String(row?.[`${role}_in_ts`] ?? '').trim()
      if (inTs) return inTs
    }
    return card.bodyshop_floor_since_at ?? card.received_at ?? card.created_at ?? null
  }
  return operationalStageSinceIso(ds, card)
}

export function liveWipStepLabel(ds: AccidentalDashboardDataset, card: RepairCard): string {
  const onFloor = isLiveOnFloorRepairCard({
    current_stage: card.current_stage,
    operational_stage: card.operational_stage,
    overall_status: card.overall_status,
  })
  const lane = onFloor ? pipelineStageForCard(ds, card) : null
  const st = operationalStageForCard(ds, card)
  if (lane) return `Floor · ${PIPELINE_STAGE_FILTER_LABELS[lane]}`
  return `${st}. ${STAGE_LABELS[st] ?? 'Stage ' + st}`
}

export type WipVehicleRow = {
  card: RepairCard
  zone: FloorZone | undefined
  onFloor: boolean
  lane: FloorWorkPipelineStageBucket | null
  stageLabel: string
  worker: string
  stageSince: string | null
  inWorkshopSince: string | null
}

/** Every Live WIP vehicle: floor (or not assigned), current stage, worker and times. */
export function wipVehicleRows(ds: AccidentalDashboardDataset, f: DashboardFilters): WipVehicleRow[] {
  const onFloorIds = new Set(liveOnFloorScopedCards(ds, f).map((c) => c.id))
  const zoneOrder = (z: FloorZone | undefined) => (z === 'Second Floor' ? 0 : z === 'Third Floor' ? 1 : 2)
  return liveWipScoped(ds, f).map((card) => {
    const onFloor = onFloorIds.has(card.id)
    const row = assignmentForCard(ds, card)
    const lane = onFloor ? pipelineStageForCard(ds, card) : null
    let worker = ''
    if (lane) {
      for (const role of LANE_ROLE[lane] ?? []) {
        const name = String(row?.[`${role}_employee_name`] ?? '').trim()
        if (name && !worker) worker = name
      }
    }
    const stageLabel = liveWipStepLabel(ds, card)
    const stageSince = liveWipStepSinceIso(ds, card)
    return { card, zone: floorZoneForCard(card), onFloor, lane, stageLabel, worker, stageSince, inWorkshopSince: card.received_at ?? card.created_at ?? null }
  }).sort((a, b) => {
    const za = zoneOrder(a.zone) - zoneOrder(b.zone)
    if (za !== 0) return za
    const ta = a.stageSince ? Date.parse(a.stageSince) : Infinity
    const tb = b.stageSince ? Date.parse(b.stageSince) : Infinity
    return ta - tb
  })
}
