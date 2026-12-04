/**
 * Action desk: turns the dashboard numbers into a short, ranked list of things to do now.
 * Pure rules over the dataset, so it works instantly and without any AI call.
 * The same output (counts only, no customer details) is the input for the AI coach.
 */
import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import {
  computeDueNext3,
  computeExceptions360,
  computeFloorReport,
  computeHolds,
  computeMoneyPending,
  computeParts,
  computeQuality,
  computeSaLeaderboard,
  computeStageTat,
  FLOOR_REPORT_LABELS,
  formatHours,
  type TatRow,
} from './metrics360'
import { dashboard360Period } from './dashboardFilters'

export type ActionPriority = 'now' | 'today' | 'week'
export type ActionArea = 'Floor' | 'Flow & TAT' | 'Insurance' | 'Billing & money' | 'Parts' | 'People' | 'Customer' | 'Quality'

export type ActionTask = {
  /** Stable key so "done" survives a refresh for the day. */
  key: string
  priority: ActionPriority
  area: ActionArea
  owner: string
  title: string
  why: string
  cards: RepairCard[]
  /** Higher = more urgent; drives ordering and focus areas. */
  score: number
}

export type FocusArea = { area: ActionArea; score: number; tasks: number; vehicles: number; headline: string }

const STAGE_OWNER: Record<string, string> = {
  estimate: 'Service advisors',
  intimation: 'Service advisors / insurance desk',
  survey: 'Insurance desk',
  approval: 'Bodyshop manager',
  floor: 'Floor managers',
  qc_ri: 'QC / floor managers',
  billing: 'Billing desk',
}

const STAGE_AREA: Record<string, ActionArea> = {
  estimate: 'Flow & TAT',
  intimation: 'Insurance',
  survey: 'Insurance',
  approval: 'Flow & TAT',
  floor: 'Floor',
  qc_ri: 'Quality',
  billing: 'Billing & money',
}

function prio(score: number): ActionPriority {
  return score >= 70 ? 'now' : score >= 40 ? 'today' : 'week'
}

export function buildActionTasks(ds: AccidentalDashboardDataset, f: DashboardFilters): ActionTask[] {
  const out: ActionTask[] = []
  const add = (t: Omit<ActionTask, 'priority'> & { priority?: ActionPriority }) => {
    if (t.cards.length === 0 && t.score < 40) return
    out.push({ ...t, priority: t.priority ?? prio(t.score) })
  }

  // 1) Stage TAT breaches on Live WIP.
  const tat = computeStageTat(ds, f)
  for (const r of tat as TatRow[]) {
    if (r.key === 'gate_to_gate' || r.breachCards.length === 0) continue
    const share = r.pending ? r.breachCards.length / r.pending : 0
    add({
      key: `tat:${r.key}`,
      area: STAGE_AREA[r.key] ?? 'Flow & TAT',
      owner: STAGE_OWNER[r.key] ?? 'Bodyshop manager',
      title: `Clear ${r.breachCards.length} car${r.breachCards.length > 1 ? 's' : ''} stuck in ${r.label}`,
      why: `${r.breachCards.length} of ${r.pending} are over the ${formatHours(r.targetHours)} target (avg ${formatHours(r.avgHours)} so far).`,
      cards: r.breachCards,
      score: Math.min(95, 35 + r.breachCards.length * 4 + share * 30),
    })
  }

  // 2) Floor: aged cars, cars on floor waiting for a worker while staff are free, rework.
  const floor = computeFloorReport(ds, f)
  for (const c of floor.cols) {
    const fl = FLOOR_REPORT_LABELS[c.key]
    const mgr = c.manager ? `${c.manager} (${fl})` : `Floor manager (${fl})`
    if (c.key === 'none') {
      const onFloorNoFloor = c.onFloor
      if (onFloorNoFloor.length) add({ key: 'floor:none', area: 'Floor', owner: 'Bodyshop manager', title: `Set the floor on ${onFloorNoFloor.length} car${onFloorNoFloor.length > 1 ? 's' : ''} in floor work`, why: 'They are in floor stages but have no 2nd/3rd floor on the card, so no floor manager owns them.', cards: onFloorNoFloor, score: 60 + onFloorNoFloor.length * 2 })
      continue
    }
    const waiting = c.lanes.unassigned
    const free = c.staff.length - c.busyNow
    if (waiting.length) add({
      key: `floor:${c.key}:unassigned`, area: 'Floor', owner: mgr,
      title: `Assign workers to ${waiting.length} car${waiting.length > 1 ? 's' : ''} on ${fl}`,
      why: free > 0 ? `${free} of ${c.staff.length} staff are free right now.` : 'Cars are on the floor with no worker assigned.',
      cards: waiting, score: 55 + waiting.length * 4 + (free > 0 ? 10 : 0),
    })
    if (c.agedOnFloor.length) add({
      key: `floor:${c.key}:aged`, area: 'Floor', owner: mgr,
      title: `Push ${c.agedOnFloor.length} car${c.agedOnFloor.length > 1 ? 's' : ''} over ${floor.floorTargetHours} h on ${fl}`,
      why: `Over the floor time target. Done within target this period: ${c.withinTarget ?? '—'}%.`,
      cards: c.agedOnFloor, score: 50 + c.agedOnFloor.length * 3,
    })
    if (c.reworkPct != null && c.reworkPct > 5 && c.reopened.length) add({
      key: `floor:${c.key}:rework`, area: 'Quality', owner: mgr,
      title: `Review rework on ${fl} (${c.reworkPct}%)`,
      why: `${c.reopened.length} of ${c.done.length} cars done were reopened. Target is 5% or less.`,
      cards: c.reopened, score: 35 + c.reworkPct,
    })
    if (c.utilisation != null && c.utilisation > 110) add({
      key: `floor:${c.key}:over`, area: 'Floor', owner: 'Bodyshop manager',
      title: `${fl} is over capacity (${c.utilisation}%)`,
      why: `${c.onFloor.length} cars for ${c.bays} bays. Move work to the other floor or hold new floor assignments.`,
      cards: c.onFloor, score: 55,
    })
  }

  // 3) Holds by reason.
  for (const h of computeHolds(ds, f)) {
    const owner = h.code === 'parts' ? 'Parts incharge' : h.code === 'insurance_approval' || h.code === 'surveyor' ? 'Insurance desk' : h.code === 'customer_approval' ? 'Service advisors' : h.code === 'payment' ? 'Accounts' : 'Bodyshop manager'
    add({ key: `hold:${h.code}`, area: h.code === 'parts' ? 'Parts' : h.code === 'payment' ? 'Billing & money' : 'Flow & TAT', owner, title: `Release ${h.count} car${h.count > 1 ? 's' : ''} on hold — ${h.label}`, why: h.avgDays != null ? `On hold ${h.avgDays.toFixed(1)} days on average.` : 'Cars on hold block bays and TAT.', cards: h.cards, score: 30 + h.count * 4 + (h.avgDays ?? 0) * 3 })
  }

  // 4) Exceptions.
  const exOwner: Record<string, [string, ActionArea]> = {
    promise: ['Service advisors', 'Customer'],
    survey: ['Insurance desk', 'Insurance'],
    parts: ['Parts incharge', 'Parts'],
    stuck: ['Floor managers', 'Floor'],
    billed: ['Service advisors', 'Customer'],
    unpaid: ['Accounts', 'Billing & money'],
    ins30: ['Insurance desk', 'Billing & money'],
    nopromise: ['Service advisors', 'Customer'],
  }
  const exTitle: Record<string, (n: number) => string> = {
    promise: (n) => `Call ${n} customer${n > 1 ? 's' : ''} past the promised date and give a new date`,
    survey: (n) => `Chase surveyor for ${n} car${n > 1 ? 's' : ''} (survey > 24 h)`,
    parts: (n) => `Escalate parts for ${n} car${n > 1 ? 's' : ''} past ETA`,
    stuck: (n) => `Check ${n} car${n > 1 ? 's' : ''} stuck in one floor job > 48 h`,
    billed: (n) => `Get ${n} billed car${n > 1 ? 's' : ''} delivered (billed > 2 days)`,
    unpaid: (n) => `Collect balance on ${n} delivered car${n > 1 ? 's' : ''}`,
    ins30: (n) => `Follow up ${n} insurance payment${n > 1 ? 's' : ''} > 30 days`,
    nopromise: (n) => `Set a promised delivery date on ${n} car${n > 1 ? 's' : ''}`,
  }
  for (const e of computeExceptions360(ds, f)) {
    if (!e.cards.length) continue
    if (e.key === 'survey' && out.some((t) => t.key === 'tat:survey')) continue
    const [owner, area] = exOwner[e.key] ?? ['Bodyshop manager', 'Flow & TAT']
    const base = e.severity === 'high' ? 60 : e.severity === 'medium' ? 42 : 25
    add({ key: `ex:${e.key}`, area, owner, title: (exTitle[e.key] ?? ((n: number) => `${e.label} (${n})`))(e.cards.length), why: e.label, cards: e.cards, score: Math.min(90, base + e.cards.length * (e.key === 'nopromise' ? 0.3 : 2)) })
  }

  // 5) Deliveries due soon that are not ready.
  const due = computeDueNext3(ds, f)
  const atRisk = due.rows.flatMap((r) => r.atRisk)
  if (atRisk.length) add({ key: 'due:risk', area: 'Customer', owner: 'Service advisors + floor managers', title: `Protect ${atRisk.length} deliver${atRisk.length > 1 ? 'ies' : 'y'} due in 3 days that are not ready`, why: 'Promised in the next 3 days but still before QC.', cards: atRisk, score: 65 + atRisk.length * 3 })

  // 6) Money: DO pending and other pending items.
  for (const m of computeMoneyPending(ds, f, null)) {
    if (!m.cards.length) continue
    if (m.key === 'do') add({ key: 'money:do', area: 'Billing & money', owner: 'Insurance desk', title: `Get DO for ${m.cards.length} billed car${m.cards.length > 1 ? 's' : ''}`, why: `${m.label}: ${m.value}. Delivery waits on DO.`, cards: m.cards, score: 40 + m.cards.length * 2 })
  }

  // 7) Parts: vehicles waiting on ordered parts for long.
  const parts = computeParts(ds, f)
  const waiting = parts.tiles.find((t) => t.key === 'waiting')
  if (waiting && waiting.cards.length && (parts.avgWaitDays ?? 0) > 3) add({ key: 'parts:waiting', area: 'Parts', owner: 'Parts incharge', title: `Chase parts for ${waiting.cards.length} waiting car${waiting.cards.length > 1 ? 's' : ''}`, why: `Ordered parts are waiting ${parts.avgWaitDays!.toFixed(1)} days on average.`, cards: waiting.cards, score: 40 + waiting.cards.length * 2 })

  // 8) People.
  const sas = computeSaLeaderboard(ds, f)
  const noSa = sas.find((s) => s.key === '~')
  if (noSa && noSa.wipCards.length) add({ key: 'people:nosa', area: 'People', owner: 'Bodyshop manager', title: `Appoint an advisor on ${noSa.wipCards.length} Live WIP car${noSa.wipCards.length > 1 ? 's' : ''}`, why: 'No one is following up these customers.', cards: noSa.wipCards, score: 60 })
  const busiest = [...sas].filter((s) => s.key !== '~').sort((a, b) => b.liveWip - a.liveWip)
  if (busiest.length >= 2 && busiest[0].liveWip >= 2 * Math.max(1, busiest[busiest.length - 1].liveWip) && busiest[0].liveWip >= 15) {
    add({ key: 'people:sa-load', area: 'People', owner: 'Bodyshop manager', title: `Balance advisor load — ${busiest[0].name} has ${busiest[0].liveWip} Live WIP`, why: `Lightest load: ${busiest[busiest.length - 1].name} with ${busiest[busiest.length - 1].liveWip}.`, cards: busiest[0].wipCards, score: 38 })
  }
  if (ds.extras.inputsAvailable && !ds.extras.attendance.some((a) => a.attendance_date === (f.reportingDate || new Date().toISOString().slice(0, 10)))) {
    add({ key: 'people:attendance', area: 'People', owner: 'Floor managers', title: 'Mark today\'s floor attendance', why: 'Needed for present staff, efficiency and idle-time numbers.', cards: [], score: 42 })
  }

  // 9) Quality: QC first-pass.
  const q = computeQuality(ds, f)
  const qc = q.tiles.find((t) => t.key === 'qc')
  const qcPct = qc ? Number(String(qc.value).replace('%', '')) : NaN
  if (qc && Number.isFinite(qcPct) && qcPct < 85 && qc.cards.length) add({ key: 'quality:qc', area: 'Quality', owner: 'QC / floor managers', title: `QC first-time pass is ${qc.value} — review failures`, why: `${qc.cards.length} cars failed or were reworked at QC this period.`, cards: qc.cards, score: 40 + (85 - qcPct) })

  return out.sort((a, b) => b.score - a.score)
}

export function focusAreas(tasks: ActionTask[]): FocusArea[] {
  const by = new Map<ActionArea, FocusArea>()
  for (const t of tasks) {
    const a = by.get(t.area) ?? { area: t.area, score: 0, tasks: 0, vehicles: 0, headline: t.title }
    a.score += t.score
    a.tasks += 1
    a.vehicles += t.cards.length
    by.set(t.area, a)
  }
  return [...by.values()].sort((a, b) => b.score - a.score).slice(0, 3)
}

/** Counts-only snapshot for the AI coach: no customer names, phone numbers or registration numbers. */
export function buildAiSnapshot(ds: AccidentalDashboardDataset, f: DashboardFilters, tasks: ActionTask[]) {
  const p = dashboard360Period(f)
  const tat = computeStageTat(ds, f).map((r) => ({ stage: r.label, vehicles: r.pending, target_h: r.targetHours, avg_h_so_far: r.avgHours == null ? null : Math.round(r.avgHours), within_target_pct: r.compliance, status: r.status }))
  const floor = computeFloorReport(ds, f).cols.map((c) => ({
    floor: FLOOR_REPORT_LABELS[c.key],
    manager: c.manager || null,
    staff: c.staff.length,
    staff_by_role: c.staffByGroup,
    busy_now: c.busyNow,
    live_wip: c.wip.length,
    on_floor: c.onFloor.length,
    lanes: Object.fromEntries(Object.entries(c.lanes).map(([k, v]) => [k, v.length])),
    over_floor_target: c.agedOnFloor.length,
    on_hold: c.onHold.length,
    bay_utilisation_pct: c.utilisation,
    done_in_period: c.done.length,
    avg_floor_hours: c.avgFloorHours == null ? null : Math.round(c.avgFloorHours),
    done_within_target_pct: c.withinTarget,
    rework_pct: c.reworkPct,
    qc_first_pass_pct: c.qcFirstPass,
    labour_billed_inr: Math.round(c.labour),
  }))
  const sas = computeSaLeaderboard(ds, f).map((s) => ({ advisor: s.name, inflow: s.inflow, live_wip: s.liveWip, completed: s.completed, avg_days_to_complete: s.avgDays == null ? null : Math.round(s.avgDays * 10) / 10, billing_inr: Math.round(s.billing) }))
  return {
    period: { from: p.from, to: p.to, label: p.isAll ? 'All time' : `${p.from} to ${p.to}` },
    branch: f.branch,
    stage_tat_live_wip: tat,
    floors: floor,
    advisors: sas,
    exceptions: computeExceptions360(ds, f).map((e) => ({ issue: e.label, vehicles: e.cards.length })),
    holds: computeHolds(ds, f).map((h) => ({ reason: h.label, vehicles: h.count, avg_days: h.avgDays })),
    rule_tasks: tasks.slice(0, 20).map((t) => ({ priority: t.priority, area: t.area, owner: t.owner, task: t.title, why: t.why, vehicles: t.cards.length })),
  }
}
