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
  type DashboardAssignmentMaps,
} from './trackerStageQueues'
import { resolveAssignmentForCard } from '../../../lib/bodyshopTrackerStatusReport'
import type { DashboardFilters } from '../types'
import type { FloorZone } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'

/** Likely on-floor before assignments load (supplement fetch). */
export function cardLikelyOnFloorOps(card: RepairCard): boolean {
  if (String(card.overall_status ?? 'active').toLowerCase() === 'delivered') return false
  if (String(card.overall_status ?? '').toLowerCase() === 'cancelled') return false
  if (normalizeBodyshopPhysicalFloor(card.bodyshop_floor)) return true
  const stage = Number(card.current_stage)
  if (Number.isFinite(stage) && stage >= 10 && stage <= 14) return true
  return false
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
    const assignment = assignmentForCard(ds, card)
    const openAssignment = Boolean(
      assignment && !String(assignment.bs_floor_completed_at ?? '').trim(),
    )
    if (
      !isLiveOnFloorRepairCard({
        current_stage: card.current_stage,
        overall_status: card.overall_status,
        bodyshop_floor: card.bodyshop_floor,
        hasOpenFloorAssignment: openAssignment,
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

function floorZoneForCard(card: RepairCard): FloorZone | undefined {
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

function pipelineStageForCard(ds: AccidentalDashboardDataset, card: RepairCard): FloorWorkPipelineStageBucket {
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