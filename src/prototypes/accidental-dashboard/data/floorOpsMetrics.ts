import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import { isLiveOnFloorRepairCard } from '../../../lib/bodyshopFloorLive'
import { normalizeBodyshopPhysicalFloor } from '../../../lib/bodyshopFloorInchargeScope'
import {
  classifyFloorWorkPipelineStage,
  emptyPipelineStageCounts,
  pipelineStageHasWorkerAssignment,
  type FloorWorkPipelineStageBucket,
} from '../../../lib/bodyshopFloorWork/pipelineStageFilter'
import {
  emptyAssignmentMaps,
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
/** Lane × floor counts for the "Floor lanes now" grid. */
export function floorLaneZoneMatrix(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
): { cells: Record<FloorWorkPipelineStageBucket, Record<FloorZone | 'none', RepairCard[]>>; byZone: Record<FloorZone | 'none', number> } {
  const cells = {} as Record<FloorWorkPipelineStageBucket, Record<FloorZone | 'none', RepairCard[]>>
  const byZone: Record<FloorZone | 'none', number> = { 'Second Floor': 0, 'Third Floor': 0, none: 0 }
  for (const card of liveOnFloorScopedCards(ds, f)) {
    const lane = pipelineStageForCard(ds, card)
    const zone = floorZoneForCard(card) ?? 'none'
    cells[lane] ??= { 'Second Floor': [], 'Third Floor': [], none: [] }
    cells[lane][zone].push(card)
    byZone[zone] += 1
  }
  return { cells, byZone }
}

const LANE_ROLE: Partial<Record<FloorWorkPipelineStageBucket, string[]>> = {
  denting: ['dentor', 'dentor_helper'],
  painting: ['painter', 'painter_helper'],
  technician: ['technician'],
  rubbing: ['rubbing'],
}

export type FloorVehicleRow = {
  card: RepairCard
  zone: FloorZone | undefined
  lane: FloorWorkPipelineStageBucket
  worker: string
  laneSince: string | null
  onFloorSince: string | null
}

/** Every live on-floor vehicle with floor, current lane, worker and times. */
export function floorVehicleRows(ds: AccidentalDashboardDataset, f: DashboardFilters): FloorVehicleRow[] {
  return liveOnFloorScopedCards(ds, f).map((card) => {
    const row = assignmentForCard(ds, card)
    const lane = pipelineStageForCard(ds, card)
    let worker = ''
    let laneSince: string | null = null
    for (const role of LANE_ROLE[lane] ?? []) {
      const name = String(row?.[`${role}_employee_name`] ?? '').trim()
      if (name && !worker) worker = name
      const inTs = String(row?.[`${role}_in_ts`] ?? '').trim()
      if (inTs && !laneSince) laneSince = inTs
    }
    if (!laneSince && lane === 'worker_qc') {
      const outs = ['rubbing', 'technician', 'painter', 'dentor'].map((r) => String(row?.[`${r}_out_ts`] ?? '').trim()).filter(Boolean)
      laneSince = outs.sort().pop() ?? null
    }
    return { card, zone: floorZoneForCard(card), lane, worker, laneSince, onFloorSince: card.bodyshop_floor_since_at ?? null }
  }).sort((a, b) => String(a.zone ?? 'z').localeCompare(String(b.zone ?? 'z')) || String(a.onFloorSince ?? '').localeCompare(String(b.onFloorSince ?? '')))
}
