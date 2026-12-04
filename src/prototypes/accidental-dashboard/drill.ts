import type { DashboardFilters, DrillDownPayload, DrillListRow, FloorActivityEpisode, FloorLane, FloorZone, Visit, WipScope } from './types'
import type { AccidentalDashboardDataset } from './data/datasetTypes'
import {
  filteredVisits,
  passesFilters,
  visitById,
  activitiesForVisit,
  primaryActivityCounts,
  visitFromRecoveryRow,
  trackerScopedVisits,
} from './data/visitQuery'
import {
  floorWorkLaneCounts,
  floorZoneCountsLiveOnFloor,
  liveOnFloorCardsInWorkLane,
  liveOnFloorCardsInZone,
} from './data/floorOpsMetrics'
import type { FloorWorkPipelineStageBucket } from '../../lib/bodyshopFloorWork/pipelineStageFilter'
import { EXEC_FLOOR_WORK_LANE_LABELS } from './laneLabels'
import { cardsInLiveWipStageBand, cardsInStageQueue, trackerScopedRepairCards } from './data/trackerStageQueues'
import { isCustomerRemainingPending, isInsuranceDuePending } from '../../lib/api/bodyshopSettlement'
import { getCutoffIso, workshopAgeHrs, activityAgeHrs, isActivityOverdue, reportingDateFromCutoff } from './data/timeUtils'
import { EXEC_LANE_LABELS } from './laneLabels'
import { WORKFLOW_STAGES } from './types'

function fmtIst(iso?: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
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
  const mtdStart = new Date(f.reportingDate)
  mtdStart.setDate(1)
  const completed = ds.activities.filter(
    (a) =>
      a.lane === 'Denting Work' &&
      a.status === 'completed' &&
      a.endAt &&
      new Date(a.endAt) >= mtdStart &&
      new Date(a.endAt) <= new Date(cutoff),
  ).filter((a) => {
    const v = visitById(ds, a.visitId)
    return v && passesFilters(v, f, ds)
  })
  const rows = completed.map((a) => activityToRow(ds, a, cutoff)).filter(Boolean) as DrillListRow[]
  const durations = completed.map((a) => (a.endAt ? activityAgeHrs(a, a.endAt) : 0))
  const avg = durations.length ? durations.reduce((s, x) => s + x, 0) / durations.length : 0
  return {
    title: 'Denting — MTD Actual Average TAT',
    subtitle: 'Completed denting episodes in selected month',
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

export function buildFloorWorkLaneDrill(
  ds: AccidentalDashboardDataset,
  lane: FloorWorkPipelineStageBucket,
  f: DashboardFilters,
): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const counts = floorWorkLaneCounts(ds, f)
  const label = EXEC_FLOOR_WORK_LANE_LABELS[lane]
  const cards = liveOnFloorCardsInWorkLane(ds, f, lane)
  const rows: DrillListRow[] = []
  for (const c of cards) {
    const base = cardToDrillRow(ds, c.id)
    if (!base) continue
    const v = visitById(ds, `RC-${c.id}`)
    rows.push({
      ...base,
      floor: v?.floorZone ? `${v.floor} · ${v.floorZone}` : (v?.floor ?? base.floor),
      workshopAgeHrs: v ? workshopAgeHrs(v, cutoff) : undefined,
      nextAction: label,
    })
  }
  return {
    title: `Work lane — ${label}`,
    subtitle: 'Bodyshop Floor pipeline lane (denting → painting → …)',
    unitLabel: `${rows.length} vehicles · ${counts[lane] ?? 0} on floor`,
    rows,
    emptyExplanation: rows.length === 0 ? 'No vehicles in this work lane for current filters.' : undefined,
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
  const rows: DrillListRow[] = []
  for (const c of cards) {
    const base = cardToDrillRow(ds, c.id)
    if (!base) continue
    const v = visitById(ds, `RC-${c.id}`)
    rows.push({
      ...base,
      floor: v ? `${v.floor} · ${zone}` : zone,
      workshopAgeHrs: v ? workshopAgeHrs(v, cutoff) : undefined,
      nextAction: v?.floor ?? base.nextAction,
    })
  }
  return {
    title: `On Floor — ${zone}`,
    subtitle: 'Same scope as Bodyshop Floor (live on floor, stages 11–14 / Floor 2–3)',
    unitLabel: `${rows.length} vehicles · ${floors[zone]} on floor`,
    rows,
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
  const { mtdStart } = { mtdStart: `${f.reportingDate.slice(0, 8)}01` }
  const rows: DrillListRow[] = []
  for (const r of ds.recoveryRows) {
    const invDate = String(r.invoice_date ?? '').slice(0, 10)
    if (!invDate || invDate < mtdStart || invDate > f.reportingDate) continue
    const pseudo: Visit = visitById(ds, `RC-${r.repair_card_id}`) ?? visitFromRecoveryRow(r)
    if (!passesFilters(pseudo, f, ds)) continue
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
    title: 'MTD Billing — invoice lines',
    subtitle: 'Billed invoices in selected month (DO recovery)',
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

function cardToDrillRow(ds: AccidentalDashboardDataset, cardId: number): DrillListRow | null {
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
    nextAction: v.currentStage,
  }
}

export function buildProcessFlowDrill(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  process: string,
  metric: string,
  opts?: { stage?: number; kind?: 'inflow' | 'insurance' | 'customer' },
): DrillDownPayload {
  let cards = trackerScopedRepairCards(ds, f)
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