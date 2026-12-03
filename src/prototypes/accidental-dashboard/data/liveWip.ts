import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import { isLiveOnFloorRepairCard } from '../../../lib/bodyshopFloorLive'
import { classifyFloorWorkPipelineStage } from '../../../lib/bodyshopFloorWork/pipelineStageFilter'
import type { Visit } from '../types'

/** Floor Assignment live WIP: on floor / in stage 11 work, not floor-complete. */
export function isFloorAssignmentLiveWip(
  card: Pick<RepairCard, 'current_stage' | 'overall_status' | 'bodyshop_floor' | 'operational_stage'>,
  assignment: Record<string, unknown> | undefined,
  operationalStage: number,
): boolean {
  if (String(card.overall_status ?? '').toLowerCase() !== 'active') return false
  if (String(assignment?.bs_floor_completed_at ?? '').trim()) return false

  const bucket = classifyFloorWorkPipelineStage(assignment, {
    hasAssignment: Boolean(assignment),
  })
  if (bucket === 'floor_completed') return false

  const openAssignment = Boolean(assignment) && !String(assignment?.bs_floor_completed_at ?? '').trim()
  const onFloor = isLiveOnFloorRepairCard({
    current_stage: card.current_stage,
    overall_status: card.overall_status,
    bodyshop_floor: card.bodyshop_floor,
    hasOpenFloorAssignment: openAssignment,
  })

  if (onFloor) return true
  if (operationalStage === 11 || operationalStage === 10) return true
  return false
}

export function isLiveWipVisit(v: Visit): boolean {
  return v.liveWip
}