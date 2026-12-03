import type { DashboardFilters, DrillDownPayload, DrillListRow, FloorActivityEpisode, FloorLane, FloorZone, Visit, WipScope } from './types'
import { EXEC_LANE_LABELS } from './laneLabels'
import { floorZoneCounts, primaryActivityCounts } from './sampleData'
import {
  activityAgeHrs,
  activitiesForVisit,
  dentingCompletedToday,
  dentingOverdueActivities,
  getCutoffIso,
  isActivityOverdue,
  openDentingActivities,
  SAMPLE_ACTIVITIES,
  SAMPLE_VISITS,
  visitById,
  workshopAgeHrs,
} from './sampleData'
import { WORKFLOW_STAGES } from './types'

function fmtIst(iso?: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function passesFilters(v: Visit, f: DashboardFilters): boolean {
  if (f.workshop !== 'ALL' && v.workshop !== f.workshop) return false
  if (f.advisor !== 'ALL' && v.advisor !== f.advisor) return false
  if (f.insurer !== 'ALL') {
    const ins = v.kind === 'cash' ? 'Cash' : (v.insurer ?? '')
    if (ins !== f.insurer) return false
  }
  const q = f.search.trim().toLowerCase()
  if (q) {
    const hay = [v.regNumber, v.jobCard, v.claimNumber, v.invoiceNumber].filter(Boolean).join(' ').toLowerCase()
    if (!hay.includes(q)) return false
  }
  return true
}

export function activityToRow(ep: FloorActivityEpisode, cutoffIso: string): DrillListRow | null {
  const v = visitById(ep.visitId)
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

export function buildDentingPendingDrill(f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const open = openDentingActivities(cutoff).filter((a) => {
    const v = visitById(a.visitId)
    return v?.physicalPresent && passesFilters(v, f)
  })
  const rows = open.map((a) => activityToRow(a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: 'Denting Work — Pending Vehicles',
    subtitle: 'Open denting at reporting cutoff · distinct vehicle visits',
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
    columnSet: 'denting',
    emptyExplanation: rows.length === 0 ? 'No open denting work matches the active filters.' : undefined,
  }
}

export function buildDentingOverdueDrill(f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const overdue = dentingOverdueActivities(cutoff).filter((a) => passesFilters(visitById(a.visitId)!, f))
  const rows = overdue.map((a) => activityToRow(a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: 'Denting — Overdue',
    subtitle: 'Open denting past target TAT (elapsed − target)',
    unitLabel: `${rows.length} overdue episode${rows.length === 1 ? '' : 's'}`,
    rows,
  }
}

export function buildDentingTodayCompletedDrill(f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const done = dentingCompletedToday(cutoff).filter((a) => passesFilters(visitById(a.visitId)!, f))
  const rows = done.map((a) => activityToRow(a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: 'Denting — Today Completed',
    subtitle: `Completions on ${f.reportingDate.split('-').reverse().join('-')} (IST)`,
    unitLabel: `${rows.length} completed`,
    rows,
  }
}

export function buildDentingAvgTatDrill(f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const mtdStart = new Date(f.reportingDate)
  mtdStart.setDate(1)
  const completed = SAMPLE_ACTIVITIES.filter(
    (a) =>
      a.lane === 'Denting Work' &&
      a.status === 'completed' &&
      a.endAt &&
      new Date(a.endAt) >= mtdStart &&
      new Date(a.endAt) <= new Date(cutoff),
  ).filter((a) => passesFilters(visitById(a.visitId)!, f))
  const rows = completed.map((a) => activityToRow(a, cutoff)).filter(Boolean) as DrillListRow[]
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

export function buildStageDrill(stage: string, f: DashboardFilters): DrillDownPayload {
  const visits = SAMPLE_VISITS.filter((v) => v.currentStage === stage && passesFilters(v, f))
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
    emptyExplanation: rows.length === 0 ? 'No vehicles in this stage for current filters (count may still be 0).' : undefined,
  }
}

function openWorkflowVisits(f: DashboardFilters): Visit[] {
  return SAMPLE_VISITS.filter((v) => {
    if (!passesFilters(v, f)) return false
    if (v.physicalPresent) return true
    return v.currentStage === 'Payment' || v.currentStage === 'DO Status' || v.currentStage === 'Billing'
  })
}

export function buildLiveWipDrill(f: DashboardFilters, scope: WipScope = 'physical'): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const visits = scope === 'physical'
    ? SAMPLE_VISITS.filter((v) => v.physicalPresent && passesFilters(v, f))
    : openWorkflowVisits(f)
  const rows: DrillListRow[] = visits.map((v) => ({
    visitId: v.visitId,
    regNumber: v.regNumber,
    model: v.model,
    jobCard: v.jobCard,
    workshop: v.workshop,
    floor: v.floorZone ? `${v.workshop} / ${v.floorZone}` : v.workshop,
    advisor: v.advisor,
    insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
    workshopAgeHrs: workshopAgeHrs(v, cutoff),
    nextAction: v.primaryActivity ? `Primary: ${EXEC_LANE_LABELS[v.primaryActivity]}` : v.currentStage,
  }))
  return {
    title: scope === 'physical' ? 'Live WIP — physically in workshop' : 'Live WIP — all open workflow cases',
    subtitle: 'Use tabs in drawer for workflow stage, floor and repair activity views',
    unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
    rows,
    wipScope: scope,
  }
}

export function buildPhysicalWipDrill(f: DashboardFilters): DrillDownPayload {
  return buildLiveWipDrill(f, 'physical')
}

export function buildPrimaryActivityDrill(lane: FloorLane, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const label = EXEC_LANE_LABELS[lane]
  const visits = SAMPLE_VISITS.filter((v) => v.physicalPresent && v.primaryActivity === lane && passesFilters(v, f))
  if (lane === 'Denting Work') {
    const eps = openDentingActivities(cutoff).filter((a) => {
      const v = visitById(a.visitId)
      return v?.physicalPresent && v.primaryActivity === lane && passesFilters(v, f)
    })
    const rows = eps.map((a) => activityToRow(a, cutoff)).filter(Boolean) as DrillListRow[]
    return {
      title: 'Denting Work — Pending Vehicles',
      subtitle: 'Primary repair activity at cutoff',
      unitLabel: `${rows.length} vehicle${rows.length === 1 ? '' : 's'}`,
      rows,
      columnSet: 'denting',
    }
  }
  const rows: DrillListRow[] = visits.map((v) => {
    const ep = SAMPLE_ACTIVITIES.find((a) => a.visitId === v.visitId && a.lane === lane && a.status !== 'completed')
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
    unitLabel: `${rows.length} vehicles · ${primaryActivityCounts()[lane]} in snapshot`,
    rows,
  }
}

export function buildFloorZoneDrill(zone: FloorZone, f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const visits = SAMPLE_VISITS.filter((v) => v.physicalPresent && v.floorZone === zone && passesFilters(v, f))
  const rows: DrillListRow[] = visits.map((v) => ({
    visitId: v.visitId,
    regNumber: v.regNumber,
    model: v.model,
    jobCard: v.jobCard,
    workshop: v.workshop,
    floor: `${v.floor} · ${zone}`,
    advisor: v.advisor,
    insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
    workshopAgeHrs: workshopAgeHrs(v, cutoff),
    nextAction: v.primaryActivity ? EXEC_LANE_LABELS[v.primaryActivity] : '—',
  }))
  return {
    title: `WIP — ${zone}`,
    subtitle: 'Physically on this floor / zone',
    unitLabel: `${rows.length} vehicles · ${floorZoneCounts()[zone]} expected`,
    rows,
  }
}

export function buildVisitTimelineDrill(visitId: string): DrillDownPayload {
  const v = visitById(visitId)
  if (!v) {
    return { title: 'Visit not found', subtitle: '', unitLabel: '0', rows: [] }
  }
  const acts = activitiesForVisit(visitId)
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

export function countByStage(f: DashboardFilters): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of WORKFLOW_STAGES) out[s] = 0
  for (const v of SAMPLE_VISITS) {
    if (!passesFilters(v, f)) continue
    out[v.currentStage] = (out[v.currentStage] ?? 0) + 1
  }
  return out
}

const INSURANCE_AGEING_SAMPLE: { insurer: string; bucket: string; reg: string; openInr: number; invoice: string; days: number }[] = [
  { insurer: 'HDFC ERGO', bucket: '31-60', reg: 'RJ14DN1005', openInr: 1_24_500, invoice: 'INV-8821', days: 38 },
  { insurer: 'HDFC ERGO', bucket: '31-60', reg: 'RJ14DEL001', openInr: 68_200, invoice: 'INV-9001', days: 42 },
  { insurer: 'ICICI Lombard', bucket: '31-60', reg: 'RJ14ST802', openInr: 47_300, invoice: 'INV-7710', days: 35 },
]

export function buildInsuranceAgeingDrill(insurer: string, bucket: string, f: DashboardFilters): DrillDownPayload {
  const rows: DrillListRow[] = INSURANCE_AGEING_SAMPLE.filter(
    (x) => (insurer === 'ALL' || x.insurer === insurer) && x.bucket === bucket,
  )
    .map((x) => {
      const v = SAMPLE_VISITS.find((vi) => vi.regNumber === x.reg)
      return {
        visitId: v?.visitId ?? `X-${x.reg}`,
        regNumber: x.reg,
        model: v?.model ?? '—',
        jobCard: v?.jobCard ?? '—',
        workshop: v?.workshop ?? '—',
        floor: v?.floor ?? '—',
        advisor: v?.advisor ?? '—',
        insurerOrCash: x.insurer,
        amountInr: x.openInr,
        nextAction: `Age ${x.days} d · ${x.invoice}`,
      }
    })
    .filter((r) => {
      if (f.search.trim()) return r.regNumber.toLowerCase().includes(f.search.trim().toLowerCase())
      return true
    })
  const total = rows.reduce((s, r) => s + (r.amountInr ?? 0), 0)
  return {
    title: `${insurer === 'ALL' ? 'All insurers' : insurer} — ${bucket} days outstanding`,
    subtitle: 'Open balance from invoices minus reconciled receipts (age from invoice date)',
    unitLabel: `${rows.length} claim${rows.length === 1 ? '' : 's'} · ${total.toLocaleString('en-IN')} INR open`,
    rows,
    calculation: { formula: 'Sum(open balance) = clicked ageing segment amount (prototype)', numerator: total, denominator: rows.length || 1 },
  }
}

export function buildBillingMtdDrill(f: DashboardFilters): DrillDownPayload {
  const visits = SAMPLE_VISITS.filter((v) => v.invoiceNumber && passesFilters(v, f))
  const rows: DrillListRow[] = [
    ...visits.map((v) => ({
      visitId: v.visitId,
      regNumber: v.regNumber,
      model: v.model,
      jobCard: v.jobCard,
      workshop: v.workshop,
      floor: v.floor,
      advisor: v.advisor,
      insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
      amountInr: 48_500,
      nextAction: v.invoiceNumber ?? '—',
    })),
    { visitId: 'CR-1', regNumber: '—', model: 'Credit note', jobCard: 'CN-240', workshop: '—', floor: '—', advisor: '—', insurerOrCash: '—', amountInr: -3_200, nextAction: 'Paint rework credit' },
  ]
  const total = rows.reduce((s, r) => s + (r.amountInr ?? 0), 0)
  return {
    title: 'MTD Billing — invoice lines & credits',
    subtitle: 'Net billed revenue in selected month (prototype subset)',
    unitLabel: `${rows.length} lines · net ${total.toLocaleString('en-IN')} INR`,
    rows,
    calculation: { formula: 'Labour + parts + paint + other − credits', numerator: total, denominator: rows.length },
  }
}

export function buildTatComplianceDrill(f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const completed = SAMPLE_ACTIVITIES.filter((a) => a.status === 'completed' && a.endAt).filter((a) => passesFilters(visitById(a.visitId)!, f))
  const rows = completed.map((a) => activityToRow(a, cutoff)).filter(Boolean) as DrillListRow[]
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

export function buildProcessPlaceholderDrill(process: string, metric: string, count: number): DrillDownPayload {
  return {
    title: `${process} — ${metric}`,
    subtitle: 'Filtered queue at reporting cutoff (prototype: expand sample data in next iteration)',
    unitLabel: `${count} case${count === 1 ? '' : 's'}`,
    rows: SAMPLE_VISITS.slice(0, Math.min(count, 6)).map((v) => ({
      visitId: v.visitId,
      regNumber: v.regNumber,
      model: v.model,
      jobCard: v.jobCard,
      workshop: v.workshop,
      floor: v.floor,
      advisor: v.advisor,
      insurerOrCash: v.kind === 'cash' ? 'Cash' : (v.insurer ?? '—'),
      nextAction: `${process} · ${metric}`,
    })),
  }
}

export function buildLaneDrill(lane: string, mode: 'pending' | 'overdue', f: DashboardFilters): DrillDownPayload {
  const cutoff = getCutoffIso(f.reportingDate)
  const { pending, overdue } = laneMetrics(lane, f)
  const eps = SAMPLE_ACTIVITIES.filter((a) => a.lane === lane && (a.status === 'active' || a.status === 'waiting' || a.status === 'reopened'))
  const filtered = eps.filter((a) => {
    const v = visitById(a.visitId)
    return v && passesFilters(v, f)
  })
  const list = mode === 'overdue' ? filtered.filter((a) => isActivityOverdue(a, cutoff)) : filtered
  const rows = list.map((a) => activityToRow(a, cutoff)).filter(Boolean) as DrillListRow[]
  return {
    title: `${lane} — ${mode === 'pending' ? 'Current pending' : 'Overdue'}`,
    subtitle: mode === 'pending' ? `${pending} open activity episodes` : `${overdue} past target TAT`,
    unitLabel: `${rows.length} episode${rows.length === 1 ? '' : 's'}`,
    rows,
  }
}

export function laneMetrics(lane: string, f: DashboardFilters) {
  const cutoff = getCutoffIso(f.reportingDate)
  const eps = SAMPLE_ACTIVITIES.filter((a) => a.lane === lane)
  const open = eps.filter((a) => (a.status === 'active' || a.status === 'waiting' || a.status === 'reopened'))
  const openFiltered = open.filter((a) => {
    const v = visitById(a.visitId)
    return v && passesFilters(v, f)
  })
  const overdue = openFiltered.filter((a) => isActivityOverdue(a, cutoff))
  const uniqueVehicles = new Set(openFiltered.map((a) => a.visitId)).size
  return { pending: openFiltered.length, overdue: overdue.length, uniqueVehicles }
}