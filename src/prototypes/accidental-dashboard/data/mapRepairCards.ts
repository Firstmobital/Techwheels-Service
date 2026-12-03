import {
  STAGE_LABELS,
  type RepairCard,
} from '../../../lib/api/bodyshopRepair'
import {
  fetchActiveAssignmentsForReport,
  resolveAssignmentForCard,
} from '../../../lib/bodyshopTrackerStatusReport'
import { isLiveOnFloorRepairCard } from '../../../lib/bodyshopFloorLive'
import { isFloorAssignmentLiveWip } from './liveWip'
import { resolveOperationalStage } from '../../../lib/bodyshopOperationalStage'
import { normalizeBodyshopPhysicalFloor } from '../../../lib/bodyshopFloorInchargeScope'
import {
  isBodyshopFloorRoleWorkFinished,
  resolveActivePipelineStepIndex,
} from '../../../lib/bodyshopFloorWork/pipeline'
import type { BodyshopFloorWorkLogRole } from '../../../lib/bodyshopFloorWork/roles'
import type { FloorActivityEpisode, FloorLane, FloorZone, Visit, WorkflowStage } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'

const FLOOR_LANE_TARGET_HRS: Partial<Record<FloorLane, number>> = {
  'Denting Work': 24,
  'Painting Work': 24,
  'Mechanical Work': 16,
  'Rubbing Work': 12,
}

const ROLE_TO_LANE: Record<BodyshopFloorWorkLogRole, FloorLane> = {
  DENTOR: 'Denting Work',
  DENTOR_HELPER: 'Denting Work',
  PAINTER: 'Painting Work',
  PAINTER_HELPER: 'Painting Work',
  TECHNICIAN: 'Mechanical Work',
  RUBBING: 'Rubbing Work',
}

const ROLE_EPISODE_META: Record<
  BodyshopFloorWorkLogRole,
  { codeCol: string; statusCol: string; nameCol: string; inTs: string; outTs: string }
> = {
  DENTOR: {
    codeCol: 'dentor_employee_code',
    statusCol: 'dentor_work_status',
    nameCol: 'dentor_employee_name',
    inTs: 'dentor_in_ts',
    outTs: 'dentor_out_ts',
  },
  DENTOR_HELPER: {
    codeCol: 'dentor_helper_employee_code',
    statusCol: 'dentor_helper_work_status',
    nameCol: 'dentor_helper_employee_name',
    inTs: 'dentor_helper_in_ts',
    outTs: 'dentor_helper_out_ts',
  },
  PAINTER: {
    codeCol: 'painter_employee_code',
    statusCol: 'painter_work_status',
    nameCol: 'painter_employee_name',
    inTs: 'painter_in_ts',
    outTs: 'painter_out_ts',
  },
  PAINTER_HELPER: {
    codeCol: 'painter_helper_employee_code',
    statusCol: 'painter_helper_work_status',
    nameCol: 'painter_helper_employee_name',
    inTs: 'painter_helper_in_ts',
    outTs: 'painter_helper_out_ts',
  },
  TECHNICIAN: {
    codeCol: 'technician_employee_code',
    statusCol: 'technician_work_status',
    nameCol: 'technician_employee_name',
    inTs: 'technician_in_ts',
    outTs: 'technician_out_ts',
  },
  RUBBING: {
    codeCol: 'rubbing_employee_code',
    statusCol: 'rubbing_work_status',
    nameCol: 'rubbing_employee_name',
    inTs: 'rubbing_in_ts',
    outTs: 'rubbing_out_ts',
  },
}

function stageLabel(n: number): WorkflowStage {
  const label = STAGE_LABELS[n]
  return (label ?? `Stage ${n}`) as WorkflowStage
}

function mapFloorZone(bodyshopFloor: string | null | undefined): FloorZone | undefined {
  const norm = normalizeBodyshopPhysicalFloor(bodyshopFloor)
  if (norm === 'Floor 2') return 'Second Floor'
  if (norm === 'Floor 3') return 'Third Floor'
  return undefined
}

function primaryLaneFromCard(
  card: RepairCard,
  assignment: Record<string, unknown> | undefined,
): FloorLane | undefined {
  const stage = Number(card.operational_stage ?? card.current_stage)
  if (stage === 15 || stage === 16) return 'Billing Process'
  if (stage === 13) return 'Quality Control'
  if (stage === 14) return 'Re-inspection Work'
  if (stage === 10) return 'Store Clearance'
  if (!assignment || String(assignment.bs_floor_completed_at ?? '').trim()) {
    if (stage >= 11 && stage <= 14) return 'Fitting Work'
    return undefined
  }
  const stepIdx = resolveActivePipelineStepIndex(assignment)
  if (stepIdx === 0) return 'Denting Work'
  if (stepIdx === 1) return 'Painting Work'
  if (stepIdx === 2) return 'Mechanical Work'
  if (stepIdx === 3) return 'Rubbing Work'
  return 'Quality Control'
}

function activityStatus(raw: unknown): FloorActivityEpisode['status'] {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'completed' || s === 'not_required') return 'completed'
  if (s === 'hold' || s === 'on_hold') return 'waiting'
  if (s === 'reopened') return 'reopened'
  return 'active'
}

function buildActivitiesForVisit(
  visitId: string,
  assignment: Record<string, unknown> | undefined,
  card: RepairCard,
): FloorActivityEpisode[] {
  if (!assignment) return []
  const out: FloorActivityEpisode[] = []
  let seq = 0
  const roles = Object.keys(ROLE_EPISODE_META) as BodyshopFloorWorkLogRole[]
  for (const role of roles) {
    const meta = ROLE_EPISODE_META[role]
    const code = String(assignment[meta.codeCol] ?? '').trim()
    const assignedName = String(assignment[meta.nameCol] ?? '').trim()
    if (!code && !assignedName) continue
    const lane = ROLE_TO_LANE[role]
    const status = activityStatus(assignment[meta.statusCol])
    const startAt =
      String(assignment[meta.inTs] ?? '').trim()
      || String(card.bodyshop_floor_since_at ?? card.received_at ?? card.created_at)
    const endAt = String(assignment[meta.outTs] ?? '').trim() || undefined
    if (!startAt) continue
    out.push({
      id: `${visitId}-${role}-${seq++}`,
      visitId,
      lane,
      status,
      assignedTo: assignedName || code,
      startAt,
      endAt,
      targetHours: FLOOR_LANE_TARGET_HRS[lane] ?? 24,
      holdReason: String(card.floor_hold_reason ?? '').trim() || undefined,
      nextAction: isBodyshopFloorRoleWorkFinished(assignment[meta.statusCol]) ? 'Completed' : 'In progress',
    })
  }
  return out
}

function visitId(card: RepairCard): string {
  return `RC-${card.id}`
}

export function mapRepairCardsToDataset(
  cards: RepairCard[],
  assignmentMaps: Awaited<ReturnType<typeof fetchActiveAssignmentsForReport>>,
  modelByJc: Record<string, string>,
): Pick<AccidentalDashboardDataset, 'visits' | 'activities'> {
  const visits: Visit[] = []
  const activities: FloorActivityEpisode[] = []

  for (const card of cards) {
    const assignment = resolveAssignmentForCard(card, assignmentMaps)
    const openAssignment = assignment && !String(assignment.bs_floor_completed_at ?? '').trim()
    const physicalPresent = isLiveOnFloorRepairCard({
      current_stage: card.current_stage,
      overall_status: card.overall_status,
      bodyshop_floor: card.bodyshop_floor,
      hasOpenFloorAssignment: Boolean(openAssignment),
    })
    const floorCompleted = Boolean(String(assignment?.bs_floor_completed_at ?? '').trim())
    const opRaw = Number(card.operational_stage)
    const op = Number.isFinite(opRaw) && opRaw >= 1 && opRaw <= 18
      ? opRaw
      : resolveOperationalStage(card, { floorCompleted })
    const liveWip = isFloorAssignmentLiveWip(
      card,
      assignment as Record<string, unknown> | undefined,
      op,
    )
    const jc = String(card.job_card_no ?? '').trim()
    const receivedAt = String(card.received_at ?? card.created_at ?? new Date().toISOString())
    const kind: Visit['kind'] =
      card.customer_type === 'cash' || card.customer_type === 'foc' ? 'cash' : 'insurance'

    const v: Visit = {
      visitId: visitId(card),
      regNumber: String(card.reg_number ?? '—'),
      model: modelByJc[jc.toUpperCase()] ?? '—',
      jobCard: jc || '—',
      workshop: String(card.branch ?? '—'),
      floor: String(card.bodyshop_floor ?? '—'),
      floorZone: mapFloorZone(card.bodyshop_floor),
      advisor: String(card.sa_name ?? '—'),
      insurer: kind === 'cash' ? undefined : String(card.insurance_company ?? '').trim() || undefined,
      kind,
      currentStage: stageLabel(Number(card.operational_stage ?? card.current_stage)),
      operationalStageNo: Number(card.operational_stage ?? card.current_stage),
      overallStatus: card.overall_status ?? 'active',
      receivedAt,
      committedDelivery: undefined,
      physicalPresent,
      liveWip,
      deliveredAt: card.delivered_at ?? (card.overall_status === 'delivered' ? card.delivery_marked_at ?? undefined : undefined),
      claimNumber: card.claim_intimation_no ?? undefined,
      invoiceNumber: undefined,
      primaryActivity: physicalPresent ? primaryLaneFromCard(card, assignment) : undefined,
    }
    visits.push(v)
  }

  for (const card of cards) {
    const assignment = resolveAssignmentForCard(card, assignmentMaps)
    const vid = visitId(card)
    activities.push(...buildActivitiesForVisit(vid, assignment, card))
  }

  return { visits, activities }
}