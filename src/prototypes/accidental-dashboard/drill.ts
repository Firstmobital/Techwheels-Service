import type { DashboardFilters, DrillDownPayload, DrillListRow, FloorActivityEpisode, FloorLane, FloorZone, Visit, WipScope } from './types'
import type { AccidentalDashboardDataset } from './data/datasetTypes'
import {
  filteredVisits,
  passesFilters,
  recoveryRowPassesFilters,
  visitById,
  activitiesForVisit,
  primaryActivityCounts,
  visitFromRecoveryRow,
  trackerScopedVisits,
} from './data/visitQuery'
import { dashboardBillingDateRange } from './data/dashboardFilters'
import {
  floorWorkLaneCounts,
  floorZoneCountsLiveOnFloor,
  liveOnFloorCardsInWorkLane,
  liveOnFloorCardsInZone,
} from './data/floorOpsMetrics'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import { STAGE_LABELS } from '../../lib/api/bodyshopRepair'
import { normalizeBodyshopPhysicalFloor } from '../../lib/bodyshopFloorInchargeScope'
import {
  classifyFloorWorkPipelineStage,
  pipelineStageHasWorkerAssignment,
  type FloorWorkPipelineStageBucket,
} from '../../lib/bodyshopFloorWork/pipelineStageFilter'
import { resolveAssignmentForCard } from '../../lib/bodyshopTrackerStatusReport'
import { EXEC_FLOOR_WORK_LANE_LABELS } from './laneLabels'
import {
  cardsInLiveWipStageBand,
  cardsInStageQueue,
  cardsInStageQueueBand,
  operationalStageForCard,
  toolbarFilteredRepairCards,
  trackerScopedRepairCards,
  WIP_FLOOR_ASSIGN_PENDING_STAGE_MAX,
  WIP_FLOOR_ASSIGN_PENDING_STAGE_MIN,
} from './data/trackerStageQueues'
import { isCustomerRemainingPending, isInsuranceDuePending } from '../../lib/api/bodyshopSettlement'
import {
  liveWipCardsInAgeBucket,
  type LiveWipAgeBucketId,
  workshopAgeDaysForLiveWipCard,
} from './data/liveWipAgeBuckets'
import { claimIntimationOpenHours, liveWipCardsForAdvisor } from './data/advisorClaimTat'
import { holdCodeForCard } from './data/metrics360'
import { liveWipStepLabel, liveWipStepSinceIso } from './data/floorOpsMetrics'
import { inflowYmdForCard } from './data/inflowDate'
import { getCutoffIso, workshopAgeHrs, activityAgeHrs, isActivityOverdue, reportingDateFromCutoff } from './data/timeUtils'
import { inferVehicleTypeFromModel } from '../../lib/api/reception'
import { HOLD_REASON_OPTIONS, optionLabel } from '../../lib/api/bodyshopDashboard360'
import { EXEC_LANE_LABELS } from './laneLabels'
import { WORKFLOW_STAGES } from './types'

function fmtIst(iso?: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const MS_DAY = 86_400_000

function calendarAgeDays(fromIso: string | null | undefined, nowMs = Date.now()): number | undefined {
  const t = fromIso ? Date.parse(fromIso) : NaN
  if (!Number.isFinite(t)) return undefined
  return Math.max(0, Math.floor((nowMs - t) / MS_DAY))
}

function isEvRegistration(reg: string | null | undefined): boolean {
  const r = String(reg ?? '').replace(/\s+/g, '').toUpperCase()
  if (!r) return false
  if (r.includes('EV')) return true
  return /^\d{2}BH[A-Z0-9]/.test(r)
}

function holdLabelForCard(card: RepairCard): string | undefined {
  const code = holdCodeForCard(card)
  if (code) return optionLabel(HOLD_REASON_OPTIONS, code)
  const legacy = String(card.floor_hold_reason ?? card.survey_hold_reason ?? '').trim()
  return legacy || undefined
}

function repairCardListDrillRow(ds: AccidentalDashboardDataset, card: RepairCard): DrillListRow {
  const visitId = `RC-${card.id}`
  const v = visitById(ds, visitId)
  const model = v?.model ?? ''
  const stageName = liveWipStepLabel(ds, card)
  const intakeIso = String(card.received_at ?? card.created_at ?? v?.receivedAt ?? '')
  const stageSinceIso = liveWipStepSinceIso(ds, card)
  const stageAgeDays = calendarAgeDays(stageSinceIso ?? undefined)
  const kind = card.customer_type === 'cash' || card.customer_type === 'foc' ? 'Cash' : 'Insurance'
  const insurer =
    kind === 'Cash' ? 'Cash' : (String(card.insurance_company ?? '').trim() || v?.insurer || 'Insurance')
  const reg = String(card.reg_number ?? v?.regNumber ?? '')
  const isEv = inferVehicleTypeFromModel(model) === 'EV' || isEvRegistration(reg)
  const promised = card.promised_delivery_at ? fmtIst(card.promised_delivery_at) : undefined
  const hold = holdLabelForCard(card)

  return {
    visitId,
    regNumber: reg || '—',
    model,
    jobCard: String(card.job_card_no ?? v?.jobCard ?? '—'),
    workshop: String(card.branch ?? v?.workshop ?? '—'),
    floor: String(card.bodyshop_floor ?? v?.floor ?? '—'),
    advisor: String(card.sa_name ?? v?.advisor ?? '—'),
    insurerOrCash: insurer || 'N/A',
    intakeAt: intakeIso ? fmtIst(intakeIso) : undefined,
    stageAgeDays,
    stageSinceAt: stageSinceIso ? fmtIst(stageSinceIso) : undefined,
    currentStageLabel: stageName,
    isEv,
    nextAction: stageName,
    holdReason: hold,
    expectedCompletion: promised,
  }
}

export function activityToRow(ds: AccidentalDashboardDataset, ep: FloorActivityEpisode, cutoffIso: string): DrillListRow | null {
  const v = visitById(ds, ep.visitId)
  if (!v) return null
  const age = activityAgeHrs(ep, cutoffIso)
  const wAge = workshopAgeHrs(v, cutoffIso)
  const overdue = isActivityOverdue(ep, cutoffIso) ? Math.round((age - ep.targetHours) * 10) / 10 : undefined
  let tatResult: DrillListRow['tatResult']
  if (ep.status === 'completed' && ep.endAt) {
    const dur = activityAgeHrs(ep, ep.endAt)
    tatResult = dur <= ep.targetHours ? 'within' : 'beyond'
  }
  return {
    visitId: v.visitId,
    regNumber: v.regNumber,
    model: v.model,
    jobCard: v.jobCard,
    workshop: v.workshop,
    floor: v.floor,
    advisor: v.advisor,
    insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
    assignedTo: ep.assignedTo,
    activityStart: fmtIst(ep.startAt),
    timeInActivityHrs: age,
    workshopAgeHrs: wAge,
    targetHrs: ep.targetHours,
    overdueHrs: overdue,
    holdReason: ep.holdReason,
    nextAction: ep.nextAction,
    expectedCompletion: ep.expectedCompletion ? fmtIst(ep.expectedCompletion) : '—',
    committedDelivery: v.committedDelivery ? fmtIst(v.committedDelivery) : '—',
    tatResult,
  }
}

function openDentingActivities(ds: AccidentalDashboardDataset): FloorActivityEpisode[] {
  return ds.activities.filter(
    (a) =>
      a.lane === 'Denting Work' &&
      a.id.includes('-DENTOR-') &&
      !a.id.includes('DENTOR_HELPER') &&
      (a.status === 'active' || a.status === 'waiting' || a.status === 'reopened'),
  )
}

function dentingOverdueActivities(ds: AccidentalDashboardDataset, cutoffIso: string): FloorActivityEpisode[] {
  return openDentingActivities(ds).filter((a) => isActivityOverdue(a, cutoffIso))
}

function dentingCompletedToday(ds: AccidentalDashboardDataset, cutoffIso: string): FloorActivityEpisode[] {
  const day = reportingDateFromCutoff(cutoffIso)
  return ds.activities.filter((a) => {
    if (a.lane !== 'Denting Work' || a.status !== 'completed' || !a.endAt) return false
    return a.endAt.slice(0, 10) === day
  })
}

export function buildDentingPendingDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const open = openDentingActivities(ds).filter((a) => {
    const v = visitById(ds, a.visitId)
    return v?.physicalPresent && passesFilters(v, f, ds)
  })
  const rows = open.map((a) => activityToRow(ds, a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: 'Denting Work — Pending Vehicles',
    subtitle: 'Open denting at reporting cutoff · distinct vehicle visits',
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
    columnSet: 'denting',
    emptyExplanation: rows.length === 0 ? 'No open denting work matches the active filters.' : undefined,
  }
}

export function buildDentingOverdueDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const overdue = dentingOverdueActivities(ds, cutoff).filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  })
  const rows = overdue.map((a) => activityToRow(ds, a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: 'Denting — Overdue',
    subtitle: 'Open denting past target TAT (elapsed − target)',
    unitLabel: `${rows.length} overdue episode${rows.length === 1 ? '' : 's'}`,
    rows,
  }
}

export function buildDentingTodayCompletedDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const done = dentingCompletedToday(ds, cutoff).filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  })
  const rows = done.map((a) => activityToRow(ds, a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: 'Denting — Today Completed',
    subtitle: `Completions on ${f.reportingDate.split('-').reverse().join('-')} (IST)`,
    unitLabel: `${rows.length} completed`,
    rows,
  }
}

export function buildDentingAvgTatDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const periodFrom = dashboardBillingDateRange(f).from || '2000-01-01'
  const periodFromAt = new Date(`${periodFrom}T00:00:00+05:30`)
  const completed = ds.activities.filter(
    (a) =>
      a.lane === 'Denting Work' &&
      a.status === 'completed' &&
      a.endAt &&
      new Date(a.endAt) >= periodFromAt &&
      new Date(a.endAt) <= new Date(cutoff),
  ).filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  })
  const rows = completed.map((a) => activityToRow(ds, a, cutoff)).filter(Boolean) as DrillListRow[]
  const durations = completed.map((a) => (a.endAt ? activityAgeHrs(a, a.endAt) : 0))
  const avg = durations.length ? durations.reduce((s, x) => s + x, 0) / durations.length : 0
  return {
    title: 'Denting — average TAT (period)',
    subtitle: 'Completed denting episodes in the selected period',
    unitLabel: `${rows.length} episodes · avg ${avg.toFixed(1)} h`,
    rows,
    calculation: {
      formula: 'Sum(duration) ÷ completed episodes',
      numerator: Math.round(durations.reduce((s, x) => s + x, 0) * 10) / 10,
      denominator: durations.length,
    },
  }
}

export function buildStageDrill(ds: AccidentalDashboardDataset, stage: string, f: DashboardFilters): DrillDownPayload {
  const visits = filteredVisits(ds, f).filter((v) => v.currentStage === stage)
  const rows: DrillListRow[] = visits.map((v) => ({
    visitId: v.visitId,
    regNumber: v.regNumber,
    model: v.model,
    jobCard: v.jobCard,
    workshop: v.workshop,
    floor: v.floor,
    advisor: v.advisor,
    insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
    workshopAgeHrs: workshopAgeHrs(v, getCutoffIso(f.reportingDate)),
    nextAction: `Stage: ${v.currentStage}`,
  }))
  return {
    title: `Stage — ${stage}`,
    subtitle: 'Vehicles with this current workflow stage at cutoff',
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
    emptyExplanation: rows.length === 0 ? 'No vehicles in this stage for current filters.' : undefined,
  }
}

export function buildLiveWipDrill(ds: AccidentalDashboardDataset, f: DashboardFilters, scope: WipScope = 'physical'): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const cards = cardsInLiveWipStageBand(ds, f)
  const rows: DrillListRow[] = []
  for (const c of cards) {
    const base = cardToDrillRow(ds, c.id)
    if (!base) continue
    const v = visitById(ds, `RC-${c.id}`)
    rows.push({
      ...base,
      floor: v?.floorZone ? `${v.workshop} / ${v.floorZone}` : base.floor,
      workshopAgeHrs: v ? workshopAgeHrs(v, cutoff) : undefined,
      nextAction: v?.primaryActivity ? `Primary: ${EXEC_LANE_LABELS[v.primaryActivity]}` : (v?.currentStage ?? base.nextAction),
    })
  }
  return {
    title: 'Live WIP — stages 1–15 (pre-billing band)',
    subtitle: 'Sum of Bodyshop Repair stage queues from Vehicle Receiving through Billing',
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
    wipScope: scope,
  }
}

export function buildWipFloorAssignPendingDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const cards = cardsInStageQueueBand(
    ds,
    f,
    WIP_FLOOR_ASSIGN_PENDING_STAGE_MIN,
    WIP_FLOOR_ASSIGN_PENDING_STAGE_MAX,
  )
  const rows: DrillListRow[] = []
  for (const c of cards) {
    const base = cardToDrillRow(ds, c.id)
    if (!base) continue
    const stage = operationalStageForCard(ds, c)
    const v = visitById(ds, `RC-${c.id}`)
    rows.push({
      ...base,
      floor: v?.floorZone ? `${v.workshop} / ${v.floorZone}` : base.floor,
      workshopAgeHrs: v ? workshopAgeHrs(v, cutoff) : undefined,
      nextAction: `Stage ${stage}: ${STAGE_LABELS[stage] ?? '—'}`,
    })
  }
  return {
    title: 'Assign Floor pending — stages 1–10',
    subtitle: 'All-scope stage queue total (Vehicle Receiving through Assign Floor)',
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
  }
}

export function buildLiveWipAgeBucketDrill(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  bucketId: LiveWipAgeBucketId,
  bucketLabel: string,
): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const ids = liveWipCardsInAgeBucket(ds, f, bucketId)
  const rows: DrillListRow[] = []
  for (const id of ids) {
    const base = cardToDrillRow(ds, id)
    if (!base) continue
    const v = visitById(ds, `RC-${id}`)
    const days = workshopAgeDaysForLiveWipCard(ds, id, cutoff)
    rows.push({
      ...base,
      floor: v?.floorZone ? `${v.workshop} / ${v.floorZone}` : base.floor,
      workshopAgeHrs: v ? workshopAgeHrs(v, cutoff) : undefined,
      nextAction: days != null ? `Workshop age: ${days} day${days === 1 ? '' : 's'}` : base.nextAction,
    })
  }
  return {
    title: `Live WIP — ${bucketLabel}`,
    subtitle: 'Stages 1–15 queue band · workshop age since received (All scope)',
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
  }
}

function repairCardInDataset(ds: AccidentalDashboardDataset, cardId: number): RepairCard | undefined {
  return ds.floorOpsRepairCards?.find((c) => c.id === cardId) ?? ds.repairCards.find((c) => c.id === cardId)
}

function floorAssignmentRow(ds: AccidentalDashboardDataset, card: RepairCard): Record<string, unknown> | undefined {
  const maps = ds.floorOpsAssignmentMaps ?? ds.assignmentMaps
  return resolveAssignmentForCard(card, maps) as Record<string, unknown> | undefined
}

const FLOOR_ROLE_ASSIGNMENT_COLS: ReadonlyArray<readonly [string, string, string]> = [
  ['dentor_work_status', 'dentor_employee_name', 'dentor_in_ts'],
  ['dentor_helper_work_status', 'dentor_helper_employee_name', 'dentor_helper_in_ts'],
  ['painter_work_status', 'painter_employee_name', 'painter_in_ts'],
  ['painter_helper_work_status', 'painter_helper_employee_name', 'painter_helper_in_ts'],
  ['technician_work_status', 'technician_employee_name', 'technician_in_ts'],
  ['rubbing_work_status', 'rubbing_employee_name', 'rubbing_in_ts'],
]

function activeFloorWorker(row: Record<string, unknown> | undefined): { name?: string; startedAt?: string } {
  if (!row) return {}
  for (const [statusCol, nameCol, inCol] of FLOOR_ROLE_ASSIGNMENT_COLS) {
    const st = String(row[statusCol] ?? '').toLowerCase().replace(/\s+/g, '_')
    if (st === 'in_progress' || st === 'started' || st === 'working') {
      const name = String(row[nameCol] ?? '').trim()
      if (name) return { name, startedAt: String(row[inCol] ?? '').trim() || undefined }
    }
  }
  for (const [, nameCol, inCol] of FLOOR_ROLE_ASSIGNMENT_COLS) {
    const name = String(row[nameCol] ?? '').trim()
    if (name) return { name, startedAt: String(row[inCol] ?? '').trim() || undefined }
  }
  return {}
}

function floorZoneLabel(card: RepairCard): FloorZone | undefined {
  const norm = normalizeBodyshopPhysicalFloor(card.bodyshop_floor)
  if (norm === 'Floor 2') return 'Second Floor'
  if (norm === 'Floor 3') return 'Third Floor'
  return undefined
}

function floorDrillRowFromCard(ds: AccidentalDashboardDataset, card: RepairCard, cutoff: string): DrillListRow {
  const visitId = `RC-${card.id}`
  const v = visitById(ds, visitId)
  const assignment = floorAssignmentRow(ds, card)
  const bucket = classifyFloorWorkPipelineStage(assignment, {
    hasAssignment: pipelineStageHasWorkerAssignment(assignment),
  })
  const laneLabel = EXEC_FLOOR_WORK_LANE_LABELS[bucket]
  const zone = floorZoneLabel(card)
  const floorRaw = String(card.bodyshop_floor ?? v?.floor ?? '')
  const receivedAt = v?.receivedAt ?? String(card.received_at ?? card.created_at ?? new Date().toISOString())
  const visitForAge: Visit =
    v ??
    ({
      visitId,
      regNumber: String(card.reg_number ?? ''),
      model: '',
      jobCard: String(card.job_card_no ?? ''),
      workshop: String(card.branch ?? ''),
      floor: floorRaw,
      advisor: String(card.sa_name ?? ''),
      kind: card.customer_type === 'cash' || card.customer_type === 'foc' ? 'cash' : 'insurance',
      currentStage: 'Floor Assignment',
      operationalStageNo: Number(card.operational_stage ?? card.current_stage) || 11,
      overallStatus: card.overall_status ?? 'active',
      receivedAt,
      physicalPresent: true,
      liveWip: true,
    } as Visit)
  const worker = activeFloorWorker(assignment)
  const op = Number(card.operational_stage ?? card.current_stage)
  const stageName = STAGE_LABELS[op] ?? `Stage ${op}`
  const kind = card.customer_type === 'cash' || card.customer_type === 'foc' ? 'Cash' : 'Insurance'
  const insurer =
    kind === 'Cash' ? 'Cash' : (String(card.insurance_company ?? '').trim() || (v?.insurer ?? ''))

  return {
    visitId,
    regNumber: String(card.reg_number ?? v?.regNumber ?? ''),
    model: v?.model ?? '',
    jobCard: String(card.job_card_no ?? v?.jobCard ?? ''),
    workshop: String(card.branch ?? v?.workshop ?? ''),
    floor: zone ? `${floorRaw} · ${zone}` : floorRaw,
    advisor: String(card.sa_name ?? v?.advisor ?? ''),
    insurerOrCash: insurer || 'N/A',
    assignedTo: worker.name,
    activityStart: worker.startedAt ? fmtIst(worker.startedAt) : undefined,
    workshopAgeHrs: workshopAgeHrs(visitForAge, cutoff),
    nextAction: `${laneLabel} · ${stageName}`,
  }
}

export function buildAdvisorClaimTatDrill(
  ds: AccidentalDashboardDataset,
  advisorKey: string,
  f: DashboardFilters,
): DrillDownPayload {
  const now = Date.now()
  const rows = liveWipCardsForAdvisor(ds, f, advisorKey).map((card) => {
    const received = String(card.received_at ?? card.created_at ?? '')
    const hours = claimIntimationOpenHours(card, now)
    const kind = card.customer_type === 'cash' || card.customer_type === 'foc' ? 'Cash' : 'Insurance'
    return {
      visitId: `RC-${card.id}`,
      regNumber: String(card.reg_number ?? ''),
      model: '',
      jobCard: String(card.job_card_no ?? ''),
      workshop: String(card.branch ?? ''),
      floor: String(card.bodyshop_floor ?? '—'),
      advisor: String(card.sa_name ?? '—'),
      insurerOrCash: kind === 'Cash' ? 'Cash' : (String(card.insurance_company ?? '').trim() || 'Insurance'),
      assignedTo: String(card.sa_name ?? '—'),
      activityStart: received ? fmtIst(received) : undefined,
      workshopAgeHrs: hours ?? undefined,
      nextAction: STAGE_LABELS[Number(card.operational_stage ?? card.current_stage)] ?? 'Live WIP',
    }
  })
  const label = rows[0]?.advisor || 'Advisor'
  return {
    title: `${label} · Live WIP`,
    subtitle: 'Same vehicles as the Live WIP count. Open TAT is time since the vehicle was received.',
    unitLabel: `${rows.length} vehicles`,
    rows,
    columnSet: 'floor',
    emptyExplanation: rows.length === 0 ? 'This advisor has no vehicles in Live WIP.' : undefined,
  }
}

export function buildFloorWorkLaneDrill(
  ds: AccidentalDashboardDataset,
  lane: FloorWorkPipelineStageBucket,
  f: DashboardFilters,
): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const counts = floorWorkLaneCounts(ds, f)
  const label = EXEC_FLOOR_WORK_LANE_LABELS[lane]
  const cards = liveOnFloorCardsInWorkLane(ds, f, lane)
  const rows = cards.map((c) => floorDrillRowFromCard(ds, c, cutoff))
  return {
    title: `Work lane: ${label}`,
    subtitle: 'Bodyshop Floor pipeline (same scope as floor panels)',
    unitLabel: `${rows.length} vehicles · panel count ${counts[lane] ?? 0}`,
    rows,
    columnSet: 'floor',
    emptyExplanation: rows.length === 0 ? 'No vehicles in this work lane for current branch/status filters.' : undefined,
  }
}

export function buildPhysicalWipDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  return buildLiveWipDrill(ds, f, 'physical')
}

export function buildPrimaryActivityDrill(ds: AccidentalDashboardDataset, lane: FloorLane, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const label = EXEC_LANE_LABELS[lane]
  const counts = primaryActivityCounts(ds, f)
  const liveIds = new Set(cardsInLiveWipStageBand(ds, f).map((c) => `RC-${c.id}`))
  const visits = trackerScopedVisits(ds, f).filter(
    (v) => liveIds.has(v.visitId) && v.primaryActivity === lane && lane !== 'Store Clearance',
  )
  if (lane === 'Denting Work') {
    return buildDentingPendingDrill(ds, f)
  }
  const rows: DrillListRow[] = visits.map((v) => {
    const ep = ds.activities.find((a) => a.visitId === v.visitId && a.lane === lane && a.status !== 'completed')
    return {
      visitId: v.visitId,
      regNumber: v.regNumber,
      model: v.model,
      jobCard: v.jobCard,
      workshop: v.workshop,
      floor: v.floorZone ? `${v.floor} · ${v.floorZone}` : v.floor,
      advisor: v.advisor,
      insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
      assignedTo: ep?.assignedTo,
      activityStart: ep ? fmtIst(ep.startAt) : undefined,
      timeInActivityHrs: ep ? activityAgeHrs(ep, cutoff) : undefined,
      workshopAgeHrs: workshopAgeHrs(v, cutoff),
      holdReason: ep?.holdReason,
      nextAction: ep?.nextAction,
    }
  })
  return {
    title: `${label} — vehicles`,
    subtitle: 'Primary activity · physical WIP scope',
    unitLabel: `${rows.length} vehicles · ${counts[lane] ?? 0} live`,
    rows,
  }
}

export function buildFloorZoneDrill(ds: AccidentalDashboardDataset, zone: FloorZone, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const floors = floorZoneCountsLiveOnFloor(ds, f)
  const cards = liveOnFloorCardsInZone(ds, f, zone)
  const rows = cards.map((c) => floorDrillRowFromCard(ds, c, cutoff))
  return {
    title: `On floor: ${zone}`,
    subtitle: 'Live on floor · stages 11-14 · Bodyshop Floor scope',
    unitLabel: `${rows.length} vehicles · panel count ${floors[zone] ?? 0}`,
    rows,
    columnSet: 'floor',
    emptyExplanation: rows.length === 0 ? 'No vehicles on this floor for current branch/status filters.' : undefined,
  }
}

export function buildVisitTimelineDrill(ds: AccidentalDashboardDataset, visitId: string): DrillDownPayload {
  const v = visitById(ds, visitId)
  if (!v) {
    return { title: 'Visit not found', subtitle: '', unitLabel: '0', rows: [] }
  }
  const acts = activitiesForVisit(ds, visitId)
  const rows: DrillListRow[] = acts.map((a) => ({
    visitId: v.visitId,
    regNumber: v.regNumber,
    model: v.model,
    jobCard: v.jobCard,
    workshop: v.workshop,
    floor: v.floor,
    advisor: v.advisor,
    insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
    assignedTo: a.assignedTo,
    activityStart: fmtIst(a.startAt),
    timeInActivityHrs: a.endAt ? activityAgeHrs(a, a.endAt) : undefined,
    targetHrs: a.targetHours,
    holdReason: a.holdReason,
    nextAction: `${a.lane} · ${a.status}`,
  }))
  return {
    title: `${v.regNumber} — full visit`,
    subtitle: `${v.jobCard} · Advisor ${v.advisor} · Stage ${v.currentStage}`,
    unitLabel: `${acts.length} activity episode(s)`,
    rows,
  }
}

export function countByStage(ds: AccidentalDashboardDataset, f: DashboardFilters): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of WORKFLOW_STAGES) out[s] = 0
  for (const v of filteredVisits(ds, f)) {
    out[v.currentStage] = (out[v.currentStage] ?? 0) + 1
  }
  return out
}

export function buildInsuranceAgeingDrill(ds: AccidentalDashboardDataset, insurer: string, bucket: string, f: DashboardFilters): DrillDownPayload {
  const cutoff = new Date(getCutoffIso(f.reportingDate))
  const rows: DrillListRow[] = []
  for (const r of ds.recoveryRows) {
    const due = Number(r.insurance_due_amount ?? 0)
    if (due <= 0) continue
    if (insurer !== 'ALL' && (r.insurance_company ?? '') !== insurer) continue
    const pseudo: Visit = visitById(ds, `RC-${r.repair_card_id}`) ?? visitFromRecoveryRow(r)
    if (!passesFilters(pseudo, f, ds)) continue
    const inv = r.invoice_date ? new Date(r.invoice_date) : null
    if (!inv && bucket !== 'ALL') continue
    const days = inv ? Math.floor((cutoff.getTime() - inv.getTime()) / 86_400_000) : null
    let key = '90+'
    if (days != null) {
      if (days <= 15) key = '0-15'
      else if (days <= 30) key = '16-30'
      else if (days <= 60) key = '31-60'
      else if (days <= 90) key = '61-90'
    }
    if (bucket !== 'ALL' && key !== bucket) continue
    rows.push({
      visitId: pseudo.visitId,
      regNumber: pseudo.regNumber,
      model: pseudo.model,
      jobCard: pseudo.jobCard,
      workshop: pseudo.workshop,
      floor: pseudo.floor,
      advisor: pseudo.advisor,
      insurerOrCash: r.insurance_company ?? '—',
      amountInr: due,
      nextAction: days == null ? `Invoice date missing · ${r.invoice_number ?? '—'}` : `Age ${days} d · ${r.invoice_number ?? '—'}`,
    })
  }
  const total = rows.reduce((s, r) => s + (r.amountInr ?? 0), 0)
  return {
    title: bucket === 'ALL'
      ? `${insurer === 'ALL' ? 'All insurers' : insurer} — open insurance due`
      : `${insurer === 'ALL' ? 'All insurers' : insurer} — ${bucket} days outstanding`,
    subtitle: 'Open insurance balance from DO recovery',
    unitLabel: `${rows.length} claim${rows.length === 1 ? '' : 's'} · ${total.toLocaleString('en-IN')} INR open`,
    rows,
    calculation: { formula: 'Sum(insurance_due_amount)', numerator: total, denominator: rows.length || 1 },
  }
}

export function buildBillingMtdDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  const { from, to } = dashboardBillingDateRange(f)
  const periodTo = to || f.reportingDate
  const periodFrom = from || '2000-01-01'
  const rows: DrillListRow[] = []
  for (const r of ds.recoveryRows) {
    const invDate = String(r.invoice_date ?? '').slice(0, 10)
    if (!invDate || invDate < periodFrom || invDate > periodTo) continue
    if (!recoveryRowPassesFilters(r, f, ds)) continue
    const pseudo: Visit = visitById(ds, `RC-${r.repair_card_id}`) ?? visitFromRecoveryRow(r)
    rows.push({
      visitId: pseudo.visitId,
      regNumber: pseudo.regNumber,
      model: pseudo.model,
      jobCard: pseudo.jobCard,
      workshop: pseudo.workshop,
      floor: pseudo.floor,
      advisor: pseudo.advisor,
      insurerOrCash: pseudo.kind === 'cash' ? 'Cash' : (r.insurance_company ?? '—'),
      amountInr: Number(r.invoice_amount ?? 0),
      nextAction: r.invoice_number ?? '—',
    })
  }
  const total = rows.reduce((s, r) => s + (r.amountInr ?? 0), 0)
  return {
    title: 'Billing — invoice lines',
    subtitle: 'Billed invoices in the selected period (DO recovery)',
    unitLabel: `${rows.length} lines · net ${total.toLocaleString('en-IN')} INR`,
    rows,
    calculation: { formula: 'Sum(invoice_amount)', numerator: total, denominator: rows.length },
  }
}

export function buildTatComplianceDrill(ds: AccidentalDashboardDataset, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const completed = ds.activities.filter((a) => a.status === 'completed' && a.endAt).filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  })
  const rows = completed.map((a) => activityToRow(ds, a, cutoff)).filter(Boolean) as DrillListRow[]
  const within = completed.filter((a) => a.endAt && activityAgeHrs(a, a.endAt) <= a.targetHours).length
  return {
    title: 'Overall TAT compliance — eligible completions',
    subtitle: 'Within target ÷ eligible completed episodes',
    unitLabel: `${within} / ${completed.length} within target`,
    rows,
    calculation: {
      formula: 'Compliance % = within ÷ eligible × 100',
      numerator: within,
      denominator: completed.length || 0,
    },
    emptyExplanation: completed.length === 0 ? 'N/A — no eligible completions' : undefined,
  }
}

export function cardToDrillRow(ds: AccidentalDashboardDataset, cardId: number, _cutoff?: string): DrillListRow | null {
  const card = repairCardInDataset(ds, cardId)
  if (card) return repairCardListDrillRow(ds, card)
  const v = visitById(ds, `RC-${cardId}`)
  if (!v) return null
  return {
    visitId: v.visitId,
    regNumber: v.regNumber,
    model: v.model,
    jobCard: v.jobCard,
    workshop: v.workshop,
    floor: v.floor,
    advisor: v.advisor,
    insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
    intakeAt: v.receivedAt ? fmtIst(v.receivedAt) : undefined,
    isEv: inferVehicleTypeFromModel(v.model) === 'EV' || isEvRegistration(v.regNumber),
    nextAction: v.currentStage,
    currentStageLabel: v.currentStage,
  }
}

export function buildProcessFlowDrill(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  process: string,
  metric: string,
  opts?: { stage?: number; kind?: 'inflow' | 'insurance' | 'customer'; receivedOnYmd?: string },
): DrillDownPayload {
  let cards =
    opts?.receivedOnYmd != null
      ? toolbarFilteredRepairCards(ds, f).filter(
          (c) => inflowYmdForCard(c, ds.receptionIntakeAtById) === String(opts.receivedOnYmd).trim(),
        )
      : trackerScopedRepairCards(ds, f)
  if (opts?.stage != null) {
    cards = cardsInStageQueue(ds, f, opts.stage)
  } else if (opts?.kind === 'insurance') {
    cards = cards.filter((c) => isInsuranceDuePending(c))
  } else if (opts?.kind === 'customer') {
    cards = cards.filter((c) => isCustomerRemainingPending(c))
  }

  const rows = cards.map((c) => cardToDrillRow(ds, c.id)).filter(Boolean) as DrillListRow[]
  return {
    title: `${process} — ${metric}`,
    subtitle: 'Same period / branch / advisor / status scope as Bodyshop Repair tracker',
    unitLabel: `${rows.length} case${rows.length === 1 ? '' : 's'}`,
    rows,
    emptyExplanation: rows.length === 0 ? 'No cards match this queue under current filters.' : undefined,
  }
}

export function buildProcessPlaceholderDrill(ds: AccidentalDashboardDataset, f: DashboardFilters, process: string, metric: string, _count: number): DrillDownPayload {
  return buildProcessFlowDrill(ds, f, process, metric)
}

export function buildLaneDrill(ds: AccidentalDashboardDataset, lane: string, mode: 'pending' | 'overdue', f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const { pending, overdue } = laneMetrics(ds, lane, f)
  const eps = ds.activities.filter((a) => a.lane === lane && (a.status === 'active' || a.status === 'waiting' || a.status === 'reopened'))
  const filtered = eps.filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  })
  const list = mode === 'overdue' ? filtered.filter((a) => isActivityOverdue(a, cutoff)) : filtered
  const rows = list.map((a) => activityToRow(ds, a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: `${lane} — ${mode === 'pending' ? 'Current pending' : 'Overdue'}`,
    subtitle: mode === 'pending' ? `${pending} open activity episodes` : `${overdue} past target TAT`,
    unitLabel: `${rows.length} episode${rows.length === 1 ? '' : 's'}`,
    rows,
  }
}

export function laneMetrics(ds: AccidentalDashboardDataset, lane: string, f: DashboardFilters) {
  const cutoff = getCutoffIso(f.reportingDate)
  const eps = ds.activities.filter((a) => a.lane === lane)
  const open = eps.filter((a) => (a.status === 'active' || a.status === 'waiting' || a.status === 'reopened'))
  const openFiltered = open.filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  })
  const overdue = openFiltered.filter((a) => isActivityOverdue(a, cutoff))
  const uniqueVehicles = new Set(openFiltered.map((a) => a.visitId)).size
  return { pending: openFiltered.length, overdue: overdue.length, uniqueVehicles }
}

export function countDentingOverdue(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  const cutoff = getCutoffIso(f.reportingDate)
  return dentingOverdueActivities(ds, cutoff).filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  }).length
}
/** Generic vehicle list drill for 360° tiles (exceptions, ageing, holds, parts…). */
export function buildCardListDrill(
  ds: AccidentalDashboardDataset,
  title: string,
  subtitle: string,
  cards: RepairCard[],
  emptyExplanation = 'No vehicles match under current filters.',
): DrillDownPayload {
  const seen = new Set<number>()
  const rows: DrillListRow[] = []
  for (const c of cards) {
    if (seen.has(c.id)) continue
    seen.add(c.id)
    const row = cardToDrillRow(ds, c.id)
    if (row) rows.push(row)
  }
  return {
    title,
    subtitle,
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
    emptyExplanation: rows.length === 0 ? emptyExplanation : undefined,
  }
}
