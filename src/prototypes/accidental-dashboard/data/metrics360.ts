/**
 * Bodyshop 360° dashboard calculations.
 * Every metric works from data already in the dataset (repair cards, assignments, settlements)
 * plus `ds.extras` (parts requests, attendance, targets, complaints, feedback).
 */
import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import {
  DEFAULT_TAT_TARGETS,
  FLOOR_ROLE_PREFIXES,
  HOLD_REASON_OPTIONS,
  QC_DEFECT_OPTIONS,
  type AssignmentWorkRow,
  type PartsRequest,
} from '../../../lib/api/bodyshopDashboard360'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { dashboard360Period, dashboardLiveSnapshotFilters, type Period360 } from './dashboardFilters'
import {
  cardsInLiveWipStageBand,
  operationalStageForCard,
  passesDashboardCardFilters,
} from './trackerStageQueues'
import { recoveryRowPassesFilters } from './visitQuery'
import { floorZoneForCard, liveOnFloorScopedCards, pipelineStageForCard } from './floorOpsMetrics'
import { PIPELINE_STAGE_FILTER_BUCKETS, PIPELINE_STAGE_FILTER_LABELS, type FloorWorkPipelineStageBucket } from '../../../lib/bodyshopFloorWork/pipelineStageFilter'
import { todayIstYmd } from './timeUtils'

const HOUR = 3_600_000
const DAY = 86_400_000

/* ------------------------------ helpers ------------------------------ */

export function istYmd(iso: string | null | undefined): string {
  if (!iso) return ''
  const s = String(iso)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const t = Date.parse(s)
  if (!Number.isFinite(t)) return ''
  return new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null
  const s = String(iso)
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T13:00:00+05:30` : s)
  return Number.isFinite(t) ? t : null
}

function inRange(ymd: string, from: string, to: string): boolean {
  return Boolean(ymd) && ymd >= from && ymd <= to
}

function shiftYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function avg(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
}

function pct(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null
}

export function formatInr(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const a = Math.abs(v)
  if (a >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`
  if (a >= 1e5) return `₹${(v / 1e5).toFixed(1)} L`
  if (a >= 1e3) return `₹${(v / 1e3).toFixed(0)}k`
  return `₹${Math.round(v)}`
}

export function formatHours(h: number | null | undefined): string {
  if (h == null || !Number.isFinite(h)) return '—'
  if (h >= 48) return `${(h / 24).toFixed(1)} d`
  return `${h.toFixed(1)} h`
}

export function formatPct(p: number | null | undefined): string {
  return p == null ? '—' : `${p % 1 === 0 ? p.toFixed(0) : p.toFixed(1)}%`
}

function isCash(c: RepairCard): boolean {
  return c.customer_type === 'cash' || c.customer_type === 'foc'
}

function isActive(c: RepairCard): boolean {
  return c.overall_status === 'active'
}

/** Cards matching toolbar filters other than the period (branch/advisor/insurer/status/search). */
function scopedCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  const seen = new Set<number>()
  const out: RepairCard[] = []
  for (const c of [...ds.repairCards, ...(ds.settlementSupplementCards ?? [])]) {
    if (seen.has(c.id)) continue
    seen.add(c.id)
    if (passesDashboardCardFilters(c, f)) out.push(c)
  }
  return out
}

/** Live views (WIP, holds, exceptions) ignore status filter but keep branch/advisor/insurer/search. */
function liveScopedCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  return scopedCards(ds, { ...f, status: 'all' }).filter(isActive)
}

type CardIndex = {
  floorDoneAt: Map<number, string>
  reopenCount: Map<number, number>
  invoiceDate: Map<number, string>
  workByCard: Map<number, AssignmentWorkRow>
}

function buildIndex(ds: AccidentalDashboardDataset): CardIndex {
  const floorDoneAt = new Map<number, string>()
  const reopenCount = new Map<number, number>()
  const workByCard = new Map<number, AssignmentWorkRow>()
  const fromMaps = Object.values(ds.assignmentMaps?.byRepairId ?? {}) as Record<string, unknown>[]
  for (const raw of [...fromMaps, ...ds.extras.assignmentWork]) {
    const row = raw as AssignmentWorkRow
    const id = num(row.repair_card_id)
    if (!id) continue
    const prev = workByCard.get(id)
    if (!prev || (row.is_active && !prev.is_active)) workByCard.set(id, row)
    if (row.bs_floor_completed_at) floorDoneAt.set(id, String(row.bs_floor_completed_at))
    if (num(row.bs_floor_reopen_count) > 0) reopenCount.set(id, Math.max(reopenCount.get(id) ?? 0, num(row.bs_floor_reopen_count)))
  }
  const invoiceDate = new Map<number, string>()
  for (const r of ds.recoveryRows) if (r.invoice_date) invoiceDate.set(r.repair_card_id, String(r.invoice_date))
  for (const r of ds.extras.settlementSplit) if (r.invoice_date) invoiceDate.set(r.repair_card_id, String(r.invoice_date))
  return { floorDoneAt, reopenCount, invoiceDate, workByCard }
}

/* ------------------------------ KPIs ------------------------------ */

export type Kpi360 = { key: string; label: string; value: string; note: string; tone: 'good' | 'warn' | 'bad' | 'neutral' }

export function computeHeadlineKpis(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  base: { todayInflow: number; mtdInflow: number; physicalWip: number; todayDelivery: number; mtdDelivery: number; mtdBillingInr: number; customerOutstandingInr: number | null; insuranceOutstandingInr: number },
): Kpi360[] {
  const p = dashboard360Period(f)
  const cards = scopedCards(ds, f)
  const today = f.reportingDate || todayIstYmd()

  // previous equivalent period for comparison
  let prevInflow: number | null = null
  let prevDelivered: number | null = null
  if (!p.isAll) {
    const len = Math.round((Date.parse(`${p.to}T00:00:00Z`) - Date.parse(`${p.from}T00:00:00Z`)) / DAY) + 1
    const pTo = shiftYmd(p.from, -1)
    const pFrom = shiftYmd(pTo, -(len - 1))
    prevInflow = cards.filter((c) => inRange(istYmd(c.received_at ?? c.created_at), pFrom, pTo)).length
    prevDelivered = cards.filter((c) => inRange(istYmd(c.delivered_at), pFrom, pTo)).length
  }
  const delta = (cur: number, prev: number | null): { note: string; tone: Kpi360['tone'] } => {
    if (prev == null || prev === 0) return { note: p.isAll ? 'All time' : 'No previous period data', tone: 'neutral' }
    const d = Math.round(((cur - prev) / prev) * 100)
    return { note: `${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}% vs previous period`, tone: d >= 0 ? 'good' : 'bad' }
  }

  const delivered = cards.filter((c) => inRange(istYmd(c.delivered_at), p.from, p.to))
  const withPromise = delivered.filter((c) => ms(c.promised_delivery_at) != null)
  const onTime = withPromise.filter((c) => istYmd(c.delivered_at) <= istYmd(c.promised_delivery_at)).length
  const onTimePct = pct(onTime, withPromise.length)
  const g2g = avg(delivered.map((c) => {
    const a = ms(c.received_at); const b = ms(c.delivered_at)
    return a != null && b != null && b >= a ? (b - a) / DAY : NaN
  }).filter(Number.isFinite))

  const target = billingTargetFor(ds, f)
  const achieved = pct(base.mtdBillingInr, target ?? 0)

  const holdCount = liveScopedCards(ds, f).filter((c) => holdCodeForCard(c) != null).length
  const dueToday = liveScopedCards(ds, f).filter((c) => istYmd(c.promised_delivery_at) === today).length
  const customerCases = ds.recoveryRows.filter((r) => recoveryRowPassesFilters(r, dashboardLiveSnapshotFilters(f), ds) && num(r.customer_remaining_amount) > 0).length
  const insOver60 = ds.recoveryRows
    .filter((r) => num(r.insurance_due_amount) > 0 && r.invoice_date && (Date.now() - (ms(r.invoice_date) ?? Date.now())) / DAY > 60)
    .reduce((s, r) => s + num(r.insurance_due_amount), 0)

  const inflowD = delta(base.mtdInflow, prevInflow)
  const delD = delta(base.mtdDelivery, prevDelivered)
  return [
    { key: 'in1', label: 'Inflow today', value: String(base.todayInflow), note: today, tone: 'neutral' },
    { key: 'in2', label: p.isAll ? 'Inflow (all)' : 'Inflow in period', value: String(base.mtdInflow), ...inflowD },
    { key: 'wip', label: 'Live WIP', value: String(base.physicalWip), note: `${holdCount} on hold`, tone: holdCount > 0 ? 'warn' : 'neutral' },
    { key: 'del1', label: 'Delivered today', value: String(base.todayDelivery), note: dueToday ? `${dueToday} promised today` : 'No promise dates today', tone: 'neutral' },
    { key: 'del2', label: p.isAll ? 'Delivered (all)' : 'Delivered in period', value: String(base.mtdDelivery), ...delD },
    {
      key: 'bill', label: 'Billing in period', value: formatInr(base.mtdBillingInr),
      note: target ? `${formatPct(achieved)} of ${formatInr(target)} target` : 'Set monthly target in Inputs',
      tone: target ? ((achieved ?? 0) >= 90 ? 'good' : (achieved ?? 0) >= 70 ? 'warn' : 'bad') : 'neutral',
    },
    {
      key: 'otd', label: 'On-time delivery', value: formatPct(onTimePct),
      note: withPromise.length ? `${onTime} of ${withPromise.length} with promise date` : 'Promise date not captured yet',
      tone: onTimePct == null ? 'neutral' : onTimePct >= 90 ? 'good' : onTimePct >= 75 ? 'warn' : 'bad',
    },
    { key: 'g2g', label: 'Avg gate-in → out', value: g2g == null ? '—' : `${g2g.toFixed(1)} d`, note: `${delivered.length} delivered`, tone: 'neutral' },
    { key: 'cus', label: 'Customer O/s', value: base.customerOutstandingInr == null ? '…' : formatInr(base.customerOutstandingInr), note: `${customerCases} cases`, tone: customerCases > 0 ? 'warn' : 'neutral' },
    { key: 'ins', label: 'Insurance O/s', value: formatInr(base.insuranceOutstandingInr), note: insOver60 > 0 ? `${formatInr(insOver60)} over 60 days` : 'Nothing over 60 days', tone: insOver60 > 0 ? 'bad' : 'good' },
  ]
}

export function billingTargetFor(ds: AccidentalDashboardDataset, f: DashboardFilters): number | null {
  const rows = ds.extras.billingTargets.filter((t) => f.branch === 'all' || t.branch === f.branch)
  if (!rows.length) return null
  return rows.reduce((s, t) => s + num(t.target_amount), 0)
}

/* ------------------------------ Stage TAT (Live WIP only) ------------------------------ */

export type TatRow = {
  key: string
  label: string
  stages: string
  pending: number
  targetHours: number
  avgHours: number | null
  compliance: number | null
  status: 'On track' | 'Watch' | 'Breach' | 'No vehicles'
  pendingCards: RepairCard[]
  breachCards: RepairCard[]
}

/** Live WIP scope: stage 1–15 active cards, same as the Live WIP KPI, with branch/advisor/insurer/search applied. */
function liveWipCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  const snap = { ...dashboardLiveSnapshotFilters(f), branch: f.branch, advisor: f.advisor, insurer: f.insurer, search: f.search }
  return cardsInLiveWipStageBand(ds, snap)
}

function surveyDoneAt(c: RepairCard): string | null {
  return c.bodyshop_survey_manager_verified_at ?? c.survey_date ?? null
}

/**
 * Each row = tracker stage queue(s) a Live WIP car is sitting in now, and when that wait started.
 * `target` points at the editable TAT target key in bodyshop_stage_tat_targets.
 */
const WIP_TAT_ROWS: { key: string; target: string; label: string; stages: number[]; since: (c: RepairCard, ix: CardIndex) => string | null | undefined }[] = [
  { key: 'estimate', target: 'estimate', label: 'Estimate', stages: [1, 2, 3, 4, 5, 6], since: (c) => c.received_at ?? c.created_at },
  { key: 'intimation', target: 'intimation', label: 'Estimate approval + intimation', stages: [7, 8], since: (c) => c.estimation_at ?? c.received_at },
  { key: 'survey', target: 'survey', label: 'Survey', stages: [9], since: (c) => c.claim_intimated_at ?? c.survay_info_at ?? c.estimation_at ?? c.received_at },
  { key: 'approval', target: 'approval', label: 'Approval → assign floor', stages: [10], since: (c) => surveyDoneAt(c) ?? c.estimation_at ?? c.received_at },
  { key: 'floor', target: 'floor', label: 'Floor work', stages: [11, 12], since: (c) => c.bodyshop_floor_since_at ?? surveyDoneAt(c) ?? c.received_at },
  { key: 'qc_ri', target: 'qc_ri', label: 'QC + RI', stages: [13, 14], since: (c, ix) => ix.floorDoneAt.get(c.id) ?? c.bodyshop_floor_since_at ?? c.received_at },
  { key: 'billing', target: 'billing', label: 'Billing', stages: [15], since: (c) => c.reinspection_at ?? c.qc_passed_at ?? c.received_at },
]

export function computeStageTat(ds: AccidentalDashboardDataset, f: DashboardFilters): TatRow[] {
  const ix = buildIndex(ds)
  const cards = liveWipCards(ds, f)
  const targets = new Map((ds.extras.tatTargets.length ? ds.extras.tatTargets : DEFAULT_TAT_TARGETS).map((t) => [t.stage_key, num(t.target_hours)]))
  const now = Date.now()
  const byStage = new Map<number, RepairCard[]>()
  for (const c of cards) {
    const st = operationalStageForCard(ds, c)
    byStage.set(st, [...(byStage.get(st) ?? []), c])
  }

  const row = (key: string, label: string, stages: string, targetHours: number, list: RepairCard[], since: (c: RepairCard) => string | null | undefined): TatRow => {
    const ages = list.map((c) => {
      const s = ms(since(c))
      return s == null ? NaN : Math.max(0, (now - s) / HOUR)
    })
    const known = ages.filter(Number.isFinite)
    const breachCards = list.filter((_, i) => Number.isFinite(ages[i]) && ages[i] > targetHours)
    const compliance = pct(known.length - breachCards.length, known.length)
    const status: TatRow['status'] = list.length === 0 ? 'No vehicles' : compliance == null ? 'Watch' : compliance >= 85 ? 'On track' : compliance >= 70 ? 'Watch' : 'Breach'
    return { key, label, stages, pending: list.length, targetHours, avgHours: avg(known), compliance, status, pendingCards: list, breachCards }
  }

  const rows = WIP_TAT_ROWS.map((r) => {
    const list = r.stages.flatMap((st) => byStage.get(st) ?? [])
    const stages = r.stages.length > 1 ? `Stage ${r.stages[0]}–${r.stages[r.stages.length - 1]}` : `Stage ${r.stages[0]}`
    return row(r.key, r.label, stages, targets.get(r.target) ?? 24, list, (c) => r.since(c, ix))
  })
  rows.push(row('gate_to_gate', 'Total workshop age', 'All Live WIP', targets.get('gate_to_gate') ?? 168, cards, (c) => c.received_at ?? c.created_at))
  return rows
}

/* ------------------------------ WIP ageing & holds ------------------------------ */

export type Bucket = { key: string; label: string; count: number; cards: RepairCard[]; color: string }

export function computeWipAgeing(ds: AccidentalDashboardDataset, f: DashboardFilters): Bucket[] {
  const snap = { ...dashboardLiveSnapshotFilters(f), branch: f.branch, advisor: f.advisor, insurer: f.insurer, search: f.search }
  const cards = cardsInLiveWipStageBand(ds, snap)
  const now = Date.now()
  const defs = [
    { key: 'a', label: '0–3 days', min: 0, max: 3, color: '#16A34A' },
    { key: 'b', label: '4–7 days', min: 4, max: 7, color: '#2563EB' },
    { key: 'c', label: '8–15 days', min: 8, max: 15, color: '#EA580C' },
    { key: 'd', label: '15+ days', min: 16, max: Infinity, color: '#DC2626' },
  ]
  return defs.map((d) => {
    const inB = cards.filter((c) => {
      const r = ms(c.received_at ?? c.created_at)
      if (r == null) return d.key === 'a'
      const days = Math.floor((now - r) / DAY)
      return days >= d.min && days <= d.max
    })
    return { key: d.key, label: d.label, count: inB.length, cards: inB, color: d.color }
  })
}

export function holdCodeForCard(c: RepairCard): string | null {
  if (c.hold_reason_code) return c.hold_reason_code
  const legacy = String(c.floor_hold_reason ?? '').trim() || String(c.survey_hold_reason ?? '').trim()
  if (!legacy) return null
  const l = legacy.toLowerCase()
  if (l.includes('part')) return 'parts'
  if (l.includes('approv') && l.includes('cust')) return 'customer_approval'
  if (l.includes('approv') || l.includes('insur')) return 'insurance_approval'
  if (l.includes('survey')) return 'surveyor'
  if (l.includes('pay')) return 'payment'
  return 'other'
}

export type HoldRow = { code: string; label: string; count: number; avgDays: number | null; cards: RepairCard[] }

export function computeHolds(ds: AccidentalDashboardDataset, f: DashboardFilters): HoldRow[] {
  const cards = liveScopedCards(ds, f)
  const openEvent = new Map<number, string>()
  for (const e of ds.extras.holdEvents) if (!e.ended_at) openEvent.set(e.repair_card_id, e.started_at)
  const now = Date.now()
  return HOLD_REASON_OPTIONS.map((o) => {
    const inCode = cards.filter((c) => holdCodeForCard(c) === o.value)
    const ages = inCode.map((c) => {
      const s = ms(openEvent.get(c.id) ?? c.hold_started_at ?? null)
      return s == null ? NaN : (now - s) / DAY
    }).filter(Number.isFinite)
    return { code: o.value, label: o.label, count: inCode.length, avgDays: avg(ages), cards: inCode }
  }).filter((r) => r.count > 0)
}

/* ------------------------------ Capacity / trend / due ------------------------------ */

export function computeCapacity(ds: AccidentalDashboardDataset, f: DashboardFilters, onFloor: number) {
  const rows = ds.extras.floorCapacity.filter((r) => f.branch === 'all' || r.branch === f.branch)
  const bays = rows.reduce((s, r) => s + num(r.bays), 0)
  return { bays, utilisation: bays > 0 ? Math.round((onFloor / bays) * 100) : null, rows }
}

export function computeTrend14(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const cards = scopedCards(ds, f)
  const end = f.reportingDate || todayIstYmd()
  const days: { ymd: string; label: string; inflow: number; delivery: number }[] = []
  for (let i = 13; i >= 0; i -= 1) {
    const ymd = shiftYmd(end, -i)
    days.push({
      ymd,
      label: String(Number(ymd.slice(8, 10))),
      inflow: cards.filter((c) => istYmd(c.received_at ?? c.created_at) === ymd).length,
      delivery: cards.filter((c) => istYmd(c.delivered_at) === ymd).length,
    })
  }
  return days
}

export type DueRow = { ymd: string; label: string; cards: RepairCard[]; atRisk: RepairCard[] }

export function computeDueNext3(ds: AccidentalDashboardDataset, f: DashboardFilters): { rows: DueRow[]; missingPromise: RepairCard[] } {
  const cards = liveScopedCards(ds, f)
  const today = f.reportingDate || todayIstYmd()
  const rows = [0, 1, 2].map((i) => {
    const ymd = shiftYmd(today, i)
    const due = cards.filter((c) => istYmd(c.promised_delivery_at) === ymd)
    const atRisk = due.filter((c) => operationalStageForCard(ds, c) <= 12)
    const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
    return { ymd, label, cards: due, atRisk }
  })
  return { rows, missingPromise: cards.filter((c) => !c.promised_delivery_at) }
}

/* ------------------------------ Insurance ------------------------------ */

export type InsurerRow = {
  name: string
  cases: number
  estimate: number
  approved: number
  approvalPct: number | null
  outstanding: number
  avgApprovalHours: number | null
  shortSettled: number
  cards: RepairCard[]
}

export function computeInsurers(ds: AccidentalDashboardDataset, f: DashboardFilters): InsurerRow[] {
  const p = dashboard360Period(f)
  const cards = scopedCards(ds, f).filter((c) => !isCash(c) && inRange(istYmd(c.received_at ?? c.created_at), p.from, p.to))
  const osByInsurer = new Map<string, number>()
  for (const r of ds.recoveryRows) {
    if (!recoveryRowPassesFilters(r, dashboardLiveSnapshotFilters(f), ds)) continue
    const k = String(r.insurance_company ?? '').trim() || 'Not set'
    osByInsurer.set(k, (osByInsurer.get(k) ?? 0) + Math.max(0, num(r.insurance_due_amount)))
  }
  const groups = new Map<string, RepairCard[]>()
  for (const c of cards) {
    const k = String(c.insurance_company ?? '').trim() || 'Not set'
    groups.set(k, [...(groups.get(k) ?? []), c])
  }
  const rows: InsurerRow[] = []
  for (const [name, list] of groups) {
    const both = list.filter((c) => num(c.estimated_amount) > 0 && c.insurance_approved_amount != null)
    const estB = both.reduce((s, c) => s + num(c.estimated_amount), 0)
    const appB = both.reduce((s, c) => s + num(c.insurance_approved_amount), 0)
    rows.push({
      name,
      cases: list.length,
      estimate: list.reduce((s, c) => s + num(c.estimated_amount), 0),
      approved: list.reduce((s, c) => s + num(c.insurance_approved_amount), 0),
      approvalPct: pct(appB, estB),
      outstanding: osByInsurer.get(name) ?? 0,
      avgApprovalHours: avg(list.map((c) => {
        const s = ms(c.survey_date); const e = ms(c.insurance_approved_at)
        return s != null && e != null && e >= s ? (e - s) / HOUR : NaN
      }).filter(Number.isFinite)),
      shortSettled: list.filter((c) => String(c.short_settlement_reason ?? '').trim()).length,
      cards: list,
    })
  }
  return rows.sort((a, b) => b.cases - a.cases)
}

export type SurveyorRow = { name: string; done: number; avgHours: number | null; pending: number; pendingCards: RepairCard[] }

export function computeSurveyors(ds: AccidentalDashboardDataset, f: DashboardFilters): SurveyorRow[] {
  const p = dashboard360Period(f)
  const cards = scopedCards(ds, f).filter((c) => !isCash(c) && String(c.surveyor_name ?? '').trim())
  const groups = new Map<string, RepairCard[]>()
  for (const c of cards) {
    const k = String(c.surveyor_name).trim()
    groups.set(k, [...(groups.get(k) ?? []), c])
  }
  const rows: SurveyorRow[] = []
  for (const [name, list] of groups) {
    const done = list.filter((c) => inRange(istYmd(c.survey_date), p.from, p.to))
    const pendingCards = list.filter((c) => isActive(c) && !c.survey_date)
    if (!done.length && !pendingCards.length) continue
    rows.push({
      name,
      done: done.length,
      avgHours: avg(done.map((c) => {
        const s = ms(c.claim_intimated_at ?? c.estimation_at); const e = ms(c.survey_date)
        return s != null && e != null && e >= s ? (e - s) / HOUR : NaN
      }).filter(Number.isFinite)),
      pending: pendingCards.length,
      pendingCards,
    })
  }
  return rows.sort((a, b) => b.done + b.pending - (a.done + a.pending)).slice(0, 8)
}

/* ------------------------------ Money ------------------------------ */

export function computeRevenue(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const cardsById = new Map(scopedCards(ds, f).map((c) => [c.id, c]))
  const rows = ds.extras.settlementSplit.filter((r) => cardsById.has(r.repair_card_id))
  // Labour/parts split comes from the CRM invoice register (matched by bill number); bodyshop bill is the fallback.
  const crm = new Map<string, (typeof ds.extras.crmInvoices)[number]>()
  for (const r of ds.extras.crmInvoices) crm.set(String(r.invoice_number ?? '').trim().toUpperCase(), r)
  let labour = 0; let spares = 0; let total = 0; let paint = 0; let consumables = 0; let matched = 0
  let insTotal = 0; let insN = 0; let cashTotal = 0; let cashN = 0
  const counted = new Set<number>()
  for (const r of rows) {
    const c = cardsById.get(r.repair_card_id)!
    const k = crm.get(String(r.invoice_number ?? '').trim().toUpperCase())
    const amt = k ? num(k.total_invoice_amount) || num(r.invoice_amount) : num(r.invoice_amount)
    if (k) {
      matched += 1
      labour += num(k.final_labour_amount)
      spares += num(k.final_spares_amount)
    } else {
      labour += num(r.invoice_labour_amount)
      spares += num(r.invoice_spares_amount)
    }
    total += amt
    if (!counted.has(c.id)) {
      counted.add(c.id)
      paint += num(c.paint_material_amount)
      consumables += num(c.consumables_amount)
    }
    if (isCash(c)) { cashTotal += amt; cashN += 1 } else { insTotal += amt; insN += 1 }
  }
  // Paint/consumables (captured on the card) sit inside labour/parts on the invoice: show as own slices.
  const labourNet = Math.max(0, labour - paint)
  const sparesNet = Math.max(0, spares - consumables)
  const other = Math.max(0, total - labourNet - sparesNet - paint - consumables)
  const slices = [
    { label: 'Parts', amount: sparesNet, color: '#1D4ED8' },
    { label: 'Labour', amount: labourNet, color: '#0EA5E9' },
    { label: 'Paint & material', amount: paint, color: '#F97316' },
    { label: 'Consumables', amount: consumables, color: '#64748B' },
    { label: 'Other / tax', amount: other, color: '#CBD5E1' },
  ].filter((s) => s.amount > 0.5)
  return {
    total,
    invoices: rows.length,
    matched,
    slices: slices.map((s) => ({ ...s, pct: total > 0 ? Math.round((s.amount / total) * 100) : 0 })),
    avgTicket: rows.length ? total / rows.length : null,
    avgInsurance: insN ? insTotal / insN : null,
    avgCash: cashN ? cashTotal / cashN : null,
    paintPctOfLabour: labour > 0 && paint > 0 ? Math.round((paint / labour) * 100) : null,
  }
}

export type MoneyRow = { key: string; label: string; value: string; cards: RepairCard[] }

export function computeMoneyPending(ds: AccidentalDashboardDataset, f: DashboardFilters, customerOs: number | null): MoneyRow[] {
  const cards = scopedCards(ds, { ...f, status: 'all' })
  const ix = buildIndex(ds)
  const byId = new Map(cards.map((c) => [c.id, c]))
  const deliveredNotBilled = cards.filter((c) => c.overall_status === 'delivered' && !ix.invoiceDate.has(c.id) && !num(c.billed_amount))
  const billedNotPaid = ds.recoveryRows
    .filter((r) => byId.has(r.repair_card_id) && (num(r.customer_remaining_amount) > 0 || num(r.insurance_due_amount) > 0))
    .map((r) => byId.get(r.repair_card_id)!)
  const doPendingCards = ds.recoveryRows
    .filter((r) => byId.has(r.repair_card_id) && !isCash(byId.get(r.repair_card_id)!) && num(r.invoice_amount) > 0 && !num(r.do_amount))
    .map((r) => byId.get(r.repair_card_id)!)
  const shortSettled = cards.filter((c) => String(c.short_settlement_reason ?? '').trim())
  return [
    { key: 'dnb', label: 'Delivered, not billed', value: String(deliveredNotBilled.length), cards: deliveredNotBilled },
    { key: 'bnp', label: 'Billed, payment pending', value: String(billedNotPaid.length), cards: billedNotPaid },
    { key: 'cus', label: 'Customer share pending', value: customerOs == null ? '…' : formatInr(customerOs), cards: [] },
    { key: 'do', label: 'DO pending from insurer', value: String(doPendingCards.length), cards: doPendingCards },
    { key: 'short', label: 'Short-settled claims', value: String(shortSettled.length), cards: shortSettled },
  ]
}

/* ------------------------------ Parts ------------------------------ */

export function computeParts(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const p = dashboard360Period(f)
  const cardsById = new Map(scopedCards(ds, { ...f, status: 'all' }).map((c) => [c.id, c]))
  const reqs = ds.extras.partsRequests.filter((r) => cardsById.has(r.repair_card_id) && r.status !== 'cancelled')
  const today = todayIstYmd()
  const orderedInPeriod = reqs.filter((r) => inRange(istYmd(r.ordered_at), p.from, p.to))
  const received = orderedInPeriod.filter((r) => r.status === 'received')
  const pending = reqs.filter((r) => r.status === 'ordered')
  const late = pending.filter((r) => r.eta_date && r.eta_date < today)
  const fromStock = orderedInPeriod.filter((r) => r.source === 'stock')
  const cardsOf = (xs: PartsRequest[]) => [...new Set(xs.map((r) => r.repair_card_id))].map((id) => cardsById.get(id)!).filter(Boolean)
  const waitingCards = cardsOf(pending)
  const lateCards = cardsOf(late)
  const avgWaitDays = avg(pending.map((r) => (Date.now() - (ms(r.ordered_at) ?? Date.now())) / DAY))
  return {
    tiles: [
      { key: 'ordered', label: 'Lines ordered', value: String(orderedInPeriod.length), tone: 'neutral' as const, cards: cardsOf(orderedInPeriod) },
      { key: 'received', label: 'Received', value: String(received.length), tone: 'good' as const, cards: cardsOf(received) },
      { key: 'pending', label: 'Pending lines', value: String(pending.length), tone: pending.length ? 'warn' as const : 'neutral' as const, cards: waitingCards },
      { key: 'late', label: 'Beyond ETA', value: String(late.length), tone: late.length ? 'bad' as const : 'good' as const, cards: lateCards },
      { key: 'waiting', label: 'Vehicles waiting', value: String(waitingCards.length), tone: waitingCards.length ? 'warn' as const : 'neutral' as const, cards: waitingCards },
      { key: 'fill', label: 'Fill rate from stock', value: formatPct(pct(fromStock.length, orderedInPeriod.length)), tone: 'neutral' as const, cards: [] },
    ],
    avgWaitDays,
    hasData: ds.extras.partsRequests.length > 0,
  }
}

/* ------------------------------ Manpower ------------------------------ */

const ROLE_GROUPS: { key: string; label: string; prefixes: string[]; match: RegExp }[] = [
  { key: 'dentor', label: 'Denters', prefixes: ['dentor', 'dentor_helper'], match: /dent/i },
  { key: 'painter', label: 'Painters', prefixes: ['painter', 'painter_helper'], match: /paint/i },
  { key: 'technician', label: 'Fitters / technicians', prefixes: ['technician', 'electrician'], match: /techn|fitter|electric/i },
  { key: 'rubbing', label: 'Rubbing / polish', prefixes: ['rubbing', 'det'], match: /rubb|polish|det/i },
]

export type RoleRow = {
  key: string
  label: string
  strength: number
  presentToday: number | null
  activeNow: number
  doneToday: number
  doneInPeriod: number
  panelsPerDay: number | null
  efficiency: number | null
}

export function computeManpower(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const p = dashboard360Period(f)
  const today = f.reportingDate || todayIstYmd()
  const cardsById = new Map(scopedCards(ds, { ...f, status: 'all' }).map((c) => [c.id, c]))
  const work = ds.extras.assignmentWork.filter((w) => w.repair_card_id && cardsById.has(Number(w.repair_card_id)))
  const att = ds.extras.attendance
  const attToday = att.filter((a) => a.attendance_date === today)
  const attWeight = (s: string) => (s === 'present' ? 1 : s === 'half_day' ? 0.5 : 0)
  const roleOf = (r: string | null | undefined) => ROLE_GROUPS.find((g) => g.match.test(String(r ?? '')))?.key ?? null

  const rows: RoleRow[] = ROLE_GROUPS.map((g) => {
    let activeNow = 0; let doneToday = 0; let doneInPeriod = 0; let panels = 0; let stdHours = 0
    for (const w of work) {
      for (const pre of g.prefixes) {
        const inTs = w[`${pre}_in_ts`] as string | null
        const outTs = w[`${pre}_out_ts`] as string | null
        if (!w[`${pre}_employee_code`]) continue
        if (inTs && !outTs && w.is_active !== false) activeNow += 1
        if (outTs) {
          const d = istYmd(outTs)
          if (d === today) doneToday += 1
          if (inRange(d, p.extrasFrom, p.to)) {
            doneInPeriod += 1
            const c = cardsById.get(Number(w.repair_card_id))
            if (pre === g.prefixes[0] && c) {
              panels += num(c.panel_count)
              stdHours += num(c.standard_hours)
            }
          }
        }
      }
    }
    const strength = ds.extras.employees.filter((e) => roleOf(e.role) === g.key).length
    const present = attToday.length ? attToday.filter((a) => roleOf(a.floor_role) === g.key).reduce((s, a) => s + attWeight(a.status), 0) : null
    const presentDays = att.filter((a) => roleOf(a.floor_role) === g.key && inRange(a.attendance_date, p.extrasFrom, p.to)).reduce((s, a) => s + attWeight(a.status), 0)
    return {
      key: g.key,
      label: g.label,
      strength,
      presentToday: present,
      activeNow,
      doneToday,
      doneInPeriod,
      panelsPerDay: panels > 0 ? Math.round((panels / p.days) * 10) / 10 : null,
      efficiency: presentDays > 0 && stdHours > 0 ? Math.round((stdHours / (presentDays * 8)) * 100) : null,
    }
  })
  const strength = ds.extras.employees.length
  const presentTotal = attToday.reduce((s, a) => s + attWeight(a.status), 0)
  return { rows, strength, presentTotal: attToday.length ? presentTotal : null, attendanceMarked: attToday.length > 0 }
}

/* ------------------------------ Quality & customer ------------------------------ */

export function computeQuality(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const p = dashboard360Period(f)
  const ix = buildIndex(ds)
  const all = scopedCards(ds, { ...f, status: 'all' })
  const qcInPeriod = all.filter((c) => inRange(istYmd(c.qc_passed_at ?? c.qc_checked_at), p.from, p.to))
  const firstPass = qcInPeriod.filter((c) => !String(c.qc_fail_reason ?? '').trim() && !c.qc_defect_type && !(ix.reopenCount.get(c.id) ?? 0))
  const riInPeriod = all.filter((c) => inRange(istYmd(c.reinspection_at), p.from, p.to))
  const riDone = riInPeriod.filter((c) => String(c.reinspection_status ?? '').toLowerCase() === 'completed')
  const floorDone = all.filter((c) => inRange(istYmd(ix.floorDoneAt.get(c.id)), p.from, p.to))
  const reopened = floorDone.filter((c) => (ix.reopenCount.get(c.id) ?? 0) > 0)

  // Comeback: same reg number received again within 30 days of a delivery.
  const byReg = new Map<string, RepairCard[]>()
  for (const c of ds.repairCards) {
    const reg = String(c.reg_number ?? '').replace(/\s+/g, '').toUpperCase()
    if (reg) byReg.set(reg, [...(byReg.get(reg) ?? []), c])
  }
  const deliveredInPeriod = all.filter((c) => inRange(istYmd(c.delivered_at), shiftYmd(p.from, -30), p.to))
  const comebacks = deliveredInPeriod.filter((c) => {
    const reg = String(c.reg_number ?? '').replace(/\s+/g, '').toUpperCase()
    const d = ms(c.delivered_at)
    if (!reg || d == null) return false
    return (byReg.get(reg) ?? []).some((o) => o.id !== c.id && (ms(o.received_at) ?? 0) > d && ((ms(o.received_at) ?? 0) - d) / DAY <= 30)
  })

  const defects = QC_DEFECT_OPTIONS.map((o) => ({
    code: o.value,
    label: o.label,
    cards: all.filter((c) => c.qc_defect_type === o.value && inRange(istYmd(c.qc_checked_at ?? c.updated_at), p.from, p.to)),
  })).filter((d) => d.cards.length > 0)
  const defectCards = defects.flatMap((d) => d.cards)

  // Customer: feedback & complaints matched to bodyshop vehicles.
  const regs = new Set(all.map((c) => String(c.reg_number ?? '').replace(/\s+/g, '').toUpperCase()).filter(Boolean))
  const fb = ds.extras.feedback.filter((r) => regs.has(String(r.vehicle_registration_number ?? '').replace(/\s+/g, '').toUpperCase()) && num(r.rating) > 0)
  const avgRating = avg(fb.map((r) => num(r.rating)))
  const receptionIds = new Set(all.map((c) => c.reception_entry_id).filter(Boolean) as number[])
  const jcs = new Set(all.map((c) => String(c.job_card_no ?? '').trim().toUpperCase()).filter(Boolean))
  const complaints = ds.extras.complaints.filter((t) =>
    (t.reception_entry_id && receptionIds.has(t.reception_entry_id))
    || (t.jc_number && jcs.has(String(t.jc_number).trim().toUpperCase()))
    || (t.reg_number && regs.has(String(t.reg_number).replace(/\s+/g, '').toUpperCase())))
  const openComplaints = complaints.filter((t) => !/resolved|closed/i.test(String(t.status ?? '')))
  const custApprovalPending = all.filter((c) => isActive(c) && c.hold_reason_code === 'customer_approval')
  const complaintCards = all.filter((c) => openComplaints.some((t) =>
    (t.reception_entry_id && t.reception_entry_id === c.reception_entry_id)
    || (t.jc_number && String(t.jc_number).trim().toUpperCase() === String(c.job_card_no ?? '').trim().toUpperCase())))

  return {
    tiles: [
      { key: 'qc', label: 'QC first-time pass', value: formatPct(pct(firstPass.length, qcInPeriod.length)), note: `${qcInPeriod.length} checked`, cards: qcInPeriod.filter((c) => !firstPass.includes(c)) },
      { key: 'ri', label: 'RI completed', value: String(riDone.length), note: `${riInPeriod.length} inspected`, cards: riInPeriod },
      { key: 'reopen', label: 'Floor rework', value: formatPct(pct(reopened.length, floorDone.length)), note: `${reopened.length} of ${floorDone.length} reopened`, cards: reopened },
      { key: 'comeback', label: 'Comeback in 30 d', value: formatPct(pct(comebacks.length, deliveredInPeriod.length)), note: `${comebacks.length} vehicles`, cards: comebacks },
      { key: 'defects', label: 'Paint / QC defects', value: String(defectCards.length), note: defects[0] ? `Top: ${defects.sort((a, b) => b.cards.length - a.cards.length)[0].label}` : 'None logged', cards: defectCards },
      { key: 'rating', label: 'Feedback score', value: avgRating == null ? '—' : `${avgRating.toFixed(1)} / 5`, note: `${fb.length} responses`, cards: [] },
      { key: 'complaints', label: 'Complaints open', value: String(openComplaints.length), note: `${complaints.length} raised`, cards: complaintCards },
      { key: 'custappr', label: 'Customer approval pending', value: String(custApprovalPending.length), note: 'Additional work', cards: custApprovalPending },
    ],
    defects,
  }
}

/* ------------------------------ Exceptions ------------------------------ */

export type ExceptionRow = { key: string; label: string; cards: RepairCard[]; severity: 'high' | 'medium' | 'low' }

export function computeExceptions360(ds: AccidentalDashboardDataset, f: DashboardFilters): ExceptionRow[] {
  const live = liveScopedCards(ds, f)
  const all = scopedCards(ds, { ...f, status: 'all' })
  const ix = buildIndex(ds)
  const now = Date.now()
  const today = todayIstYmd()
  const byId = new Map(all.map((c) => [c.id, c]))

  const pastPromise = live.filter((c) => c.promised_delivery_at && istYmd(c.promised_delivery_at) < today)
  const surveyLate = live.filter((c) => !isCash(c) && !c.survey_date && (() => {
    const s = ms(c.claim_intimated_at ?? c.estimation_at)
    return s != null && (now - s) / HOUR > 24
  })())
  const lateParts = [...new Set(ds.extras.partsRequests
    .filter((r) => r.status === 'ordered' && r.eta_date && r.eta_date < today)
    .map((r) => r.repair_card_id))].map((id) => byId.get(id)).filter(Boolean) as RepairCard[]
  const stuck = live.filter((c) => {
    const w = ix.workByCard.get(c.id)
    if (!w) return false
    return FLOOR_ROLE_PREFIXES.some((pre) => {
      const i = ms(w[`${pre}_in_ts`] as string | null)
      return i != null && !w[`${pre}_out_ts`] && (now - i) / HOUR > 48
    })
  })
  const billedNotDelivered = live.filter((c) => {
    const d = ms(ix.invoiceDate.get(c.id) ?? null)
    return d != null && (now - d) / DAY > 2
  })
  const deliveredUnpaid = ds.recoveryRows
    .filter((r) => num(r.customer_remaining_amount) > 0 && byId.get(r.repair_card_id)?.overall_status === 'delivered')
    .map((r) => byId.get(r.repair_card_id)!)
  const insOver30 = ds.recoveryRows
    .filter((r) => num(r.insurance_due_amount) > 0 && r.invoice_date && (now - (ms(r.invoice_date) ?? now)) / DAY > 30)
    .map((r) => byId.get(r.repair_card_id))
    .filter(Boolean) as RepairCard[]
  const noPromise = live.filter((c) => !c.promised_delivery_at)

  const sev = (n: number, hi: number, mid: number): ExceptionRow['severity'] => (n >= hi ? 'high' : n >= mid ? 'medium' : 'low')
  return [
    { key: 'promise', label: 'Past promised delivery date', cards: pastPromise, severity: sev(pastPromise.length, 5, 1) },
    { key: 'survey', label: 'Survey not done in 24 h', cards: surveyLate, severity: sev(surveyLate.length, 5, 1) },
    { key: 'parts', label: 'Parts beyond ETA', cards: lateParts, severity: sev(lateParts.length, 5, 1) },
    { key: 'stuck', label: 'Stuck in one floor job > 48 h', cards: stuck, severity: sev(stuck.length, 5, 1) },
    { key: 'billed', label: 'Billed, not delivered > 2 days', cards: billedNotDelivered, severity: sev(billedNotDelivered.length, 5, 1) },
    { key: 'unpaid', label: 'Delivered without full payment', cards: deliveredUnpaid, severity: sev(deliveredUnpaid.length, 3, 1) },
    { key: 'ins30', label: 'Insurance payment > 30 days', cards: insOver30, severity: sev(insOver30.length, 5, 1) },
    { key: 'nopromise', label: 'Active vehicle without promise date', cards: noPromise, severity: sev(noPromise.length, 20, 1) },
  ]
}

/* ------------------------------ SA leaderboard ------------------------------ */

export type SaRow = { key: string; name: string; inflow: number; liveWip: number; completed: number; avgDays: number | null; billing: number; wipCards: RepairCard[]; completedCards: RepairCard[] }

/** "JANGID, GAUTAM" and "Gautam Jangid" are the same advisor: key on the sorted name words. */
function advisorKey(raw: string | null | undefined): { key: string; label: string } {
  const s = String(raw ?? '').trim()
  if (!s || /^(-+|na|n\/a|none|null|not set|0)$/i.test(s)) return { key: '~', label: 'Advisor not appointed' }
  const words = (s.includes(',') ? s.split(',').map((p) => p.trim()).reverse().join(' ') : s)
    .split(/\s+/).filter(Boolean)
  const label = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
  return { key: words.map((w) => w.toUpperCase()).sort().join(' '), label }
}

export function computeSaLeaderboard(ds: AccidentalDashboardDataset, f: DashboardFilters): SaRow[] {
  const p = dashboard360Period(f)
  const cards = scopedCards(ds, { ...f, status: 'all', advisor: 'ALL' })
  const wipList = liveWipCards(ds, { ...f, advisor: 'ALL' })
  const wipIds = new Set(wipList.map((c) => c.id))
  const seen = new Set(cards.map((c) => c.id))
  for (const c of wipList) if (!seen.has(c.id)) cards.push(c)
  const billingByCard = new Map<number, number>()
  for (const r of ds.extras.settlementSplit) billingByCard.set(r.repair_card_id, (billingByCard.get(r.repair_card_id) ?? 0) + num(r.invoice_amount))
  const groups = new Map<string, { label: string; list: RepairCard[] }>()
  for (const c of cards) {
    const { key, label } = advisorKey(c.sa_name)
    const g = groups.get(key) ?? { label, list: [] }
    g.list.push(c)
    groups.set(key, g)
  }
  const rows: SaRow[] = []
  for (const [key, { label, list }] of groups) {
    const inflow = list.filter((c) => inRange(istYmd(c.received_at ?? c.created_at), p.from, p.to)).length
    const wipCards = list.filter((c) => wipIds.has(c.id))
    const completedCards = list.filter((c) => inRange(istYmd(c.delivered_at), p.from, p.to))
    const days = completedCards.map((c) => {
      const a = ms(c.received_at ?? c.created_at); const b = ms(c.delivered_at)
      return a != null && b != null && b >= a ? (b - a) / DAY : NaN
    }).filter(Number.isFinite)
    const billing = completedCards.reduce((s, c) => s + (billingByCard.get(c.id) ?? 0), 0)
    if (!inflow && !wipCards.length && !completedCards.length) continue
    rows.push({ key, name: label, inflow, liveWip: wipCards.length, completed: completedCards.length, avgDays: avg(days), billing, wipCards, completedCards })
  }
  return rows.sort((a, b) => Number(a.key === '~') - Number(b.key === '~') || b.liveWip - a.liveWip || b.completed - a.completed)
}

export function periodLabel(p: Period360): string {
  if (p.isAll) return 'All time'
  const fmt = (ymd: string) => new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${fmt(p.from)} – ${fmt(p.to)}`
}

/* ------------------------------ Floor-wise report ------------------------------ */

export type FloorKey = 'Floor 2' | 'Floor 3' | 'none'
export const FLOOR_REPORT_KEYS: FloorKey[] = ['Floor 2', 'Floor 3', 'none']
export const FLOOR_REPORT_LABELS: Record<FloorKey, string> = { 'Floor 2': '2nd floor', 'Floor 3': '3rd floor', none: 'Floor not assigned' }

export type FloorStaff = { code: string; name: string; group: string; busy: boolean; present: boolean | null }

export type FloorReportCol = {
  key: FloorKey
  manager: string
  staff: FloorStaff[]
  staffByGroup: Record<string, number>
  presentToday: number | null
  busyNow: number
  wip: RepairCard[]
  preFloor: RepairCard[]
  onFloor: RepairCard[]
  lanes: Record<FloorWorkPipelineStageBucket, RepairCard[]>
  agedOnFloor: RepairCard[]
  onHold: RepairCard[]
  bays: number
  utilisation: number | null
  done: RepairCard[]
  avgFloorHours: number | null
  withinTarget: number | null
  lateDone: RepairCard[]
  perStaff: number | null
  panels: number
  reopened: RepairCard[]
  reworkPct: number | null
  qcChecked: RepairCard[]
  qcFirstPass: number | null
  defects: RepairCard[]
  billed: RepairCard[]
  labour: number
  labourPerStaff: number | null
}

function cardFloor(c: RepairCard): FloorKey {
  const z = floorZoneForCard(c)
  return z === 'Second Floor' ? 'Floor 2' : z === 'Third Floor' ? 'Floor 3' : 'none'
}

/** Per-floor review: people, cars in process by stage, output this period, speed, quality and labour billed. */
export function computeFloorReport(ds: AccidentalDashboardDataset, f: DashboardFilters): { cols: FloorReportCol[]; floorTargetHours: number; period: Period360 } {
  const p = dashboard360Period(f)
  const ix = buildIndex(ds)
  const today = f.reportingDate || todayIstYmd()
  const now = Date.now()
  const floorTargetHours = num((ds.extras.tatTargets.length ? ds.extras.tatTargets : DEFAULT_TAT_TARGETS).find((t) => t.stage_key === 'floor')?.target_hours) || 96
  const all = scopedCards(ds, { ...f, status: 'all' })
  const cardsById = new Map(all.map((c) => [c.id, c]))
  const wip = liveWipCards(ds, f)
  for (const c of wip) cardsById.set(c.id, c)
  const wipIds = new Set(wip.map((c) => c.id))
  const onFloorIds = new Set(liveOnFloorScopedCards(ds, f).map((c) => c.id))

  // Floor start: card's floor-since, else first worker clock-in on the assignment.
  const floorStart = (c: RepairCard): number | null => {
    const s = ms(c.bodyshop_floor_since_at)
    if (s != null) return s
    const w = ix.workByCard.get(c.id)
    const ins = FLOOR_ROLE_PREFIXES.map((r) => ms(w?.[`${r}_in_ts`] as string | null)).filter((x): x is number => x != null)
    return ins.length ? Math.min(...ins) : null
  }

  // Staff: each worker belongs to the floor where they handled most cars (period + live WIP).
  const workerFloors = new Map<string, { name: string; group: string; counts: Record<string, number>; busy: boolean }>()
  const supervisorCounts: Record<string, Map<string, number>> = { 'Floor 2': new Map(), 'Floor 3': new Map(), none: new Map() }
  for (const [id, w] of ix.workByCard) {
    const c = cardsById.get(id)
    if (!c) continue
    const fl = cardFloor(c)
    const isWip = wipIds.has(id)
    let touched = isWip
    for (const g of ROLE_GROUPS) {
      for (const pre of g.prefixes) {
        const code = String(w[`${pre}_employee_code`] ?? '').trim()
        if (!code) continue
        const inTs = w[`${pre}_in_ts`] as string | null
        const outTs = w[`${pre}_out_ts`] as string | null
        const inPeriod = inRange(istYmd(outTs ?? inTs), p.extrasFrom, p.to)
        if (!isWip && !inPeriod) continue
        touched = true
        if (fl === 'none') continue
        const e = workerFloors.get(code) ?? { name: String(w[`${pre}_employee_name`] ?? code), group: g.label, counts: {}, busy: false }
        e.counts[fl] = (e.counts[fl] ?? 0) + 1
        if (inTs && !outTs && isWip && w.is_active !== false) e.busy = true
        workerFloors.set(code, e)
      }
    }
    const sup = String(w.supervisor_employee_name ?? '').trim()
    if (sup && touched) supervisorCounts[fl].set(sup, (supervisorCounts[fl].get(sup) ?? 0) + 1)
  }
  const attToday = ds.extras.attendance.filter((a) => a.attendance_date === today)
  const presentCodes = new Set(attToday.filter((a) => a.status === 'present' || a.status === 'half_day').map((a) => a.employee_code))

  const crm = new Map<string, number>()
  for (const r of ds.extras.crmInvoices) crm.set(String(r.invoice_number ?? '').trim().toUpperCase(), num(r.final_labour_amount))
  const labourByCard = new Map<number, number>()
  for (const r of ds.extras.settlementSplit) {
    const l = crm.get(String(r.invoice_number ?? '').trim().toUpperCase()) ?? num(r.invoice_labour_amount)
    labourByCard.set(r.repair_card_id, (labourByCard.get(r.repair_card_id) ?? 0) + l)
  }

  const cols = FLOOR_REPORT_KEYS.map((key): FloorReportCol => {
    const staff: FloorStaff[] = key === 'none' ? [] : [...workerFloors.entries()]
      .filter(([, e]) => {
        const best = Object.entries(e.counts).sort((a, b) => b[1] - a[1])[0]?.[0]
        return best === key
      })
      .map(([code, e]) => ({ code, name: e.name, group: e.group, busy: e.busy, present: attToday.length ? presentCodes.has(code) : null }))
      .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name))
    const staffByGroup: Record<string, number> = {}
    for (const s of staff) staffByGroup[s.group] = (staffByGroup[s.group] ?? 0) + 1
    const manager = [...supervisorCounts[key].entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''

    const fWip = wip.filter((c) => cardFloor(c) === key)
    const onFloor = fWip.filter((c) => onFloorIds.has(c.id))
    const preFloor = fWip.filter((c) => !onFloorIds.has(c.id))
    const lanes = Object.fromEntries(PIPELINE_STAGE_FILTER_BUCKETS.map((b) => [b, [] as RepairCard[]])) as Record<FloorWorkPipelineStageBucket, RepairCard[]>
    for (const c of onFloor) lanes[pipelineStageForCard(ds, c)].push(c)
    const agedOnFloor = onFloor.filter((c) => { const s = floorStart(c); return s != null && (now - s) / HOUR > floorTargetHours })
    const onHold = fWip.filter((c) => holdCodeForCard(c) != null || pipelineStageForCard(ds, c) === 'hold')
    const bays = key === 'none' ? 0 : ds.extras.floorCapacity.filter((r) => r.floor === key && (f.branch === 'all' || r.branch === f.branch)).reduce((s, r) => s + num(r.bays), 0)

    const done = [...cardsById.values()].filter((c) => cardFloor(c) === key && inRange(istYmd(ix.floorDoneAt.get(c.id)), p.from, p.to))
    const hours = done.map((c) => { const s = floorStart(c); const e = ms(ix.floorDoneAt.get(c.id)); return s != null && e != null && e >= s ? (e - s) / HOUR : NaN })
    const known = hours.filter(Number.isFinite)
    const lateDone = done.filter((_, i) => Number.isFinite(hours[i]) && hours[i] > floorTargetHours)
    const reopened = done.filter((c) => (ix.reopenCount.get(c.id) ?? 0) > 0)
    const fAll = [...cardsById.values()].filter((c) => cardFloor(c) === key)
    const qcChecked = fAll.filter((c) => inRange(istYmd(c.qc_passed_at ?? c.qc_checked_at), p.from, p.to))
    const firstPass = qcChecked.filter((c) => !String(c.qc_fail_reason ?? '').trim() && !c.qc_defect_type && !(ix.reopenCount.get(c.id) ?? 0))
    const defects = fAll.filter((c) => c.qc_defect_type && inRange(istYmd(c.qc_checked_at ?? c.updated_at), p.from, p.to))
    const billed = fAll.filter((c) => labourByCard.has(c.id))
    const labour = billed.reduce((s, c) => s + (labourByCard.get(c.id) ?? 0), 0)
    return {
      key, manager, staff, staffByGroup,
      presentToday: attToday.length && key !== 'none' ? staff.filter((s) => s.present).length : null,
      busyNow: staff.filter((s) => s.busy).length,
      wip: fWip, preFloor, onFloor, lanes, agedOnFloor, onHold,
      bays, utilisation: bays > 0 ? Math.round((onFloor.length / bays) * 100) : null,
      done, avgFloorHours: avg(known), withinTarget: pct(known.length - lateDone.length, known.length), lateDone,
      perStaff: staff.length ? Math.round((done.length / staff.length) * 10) / 10 : null,
      panels: done.reduce((s, c) => s + num(c.panel_count), 0),
      reopened, reworkPct: pct(reopened.length, done.length),
      qcChecked, qcFirstPass: pct(firstPass.length, qcChecked.length), defects,
      billed, labour, labourPerStaff: staff.length && labour ? labour / staff.length : null,
    }
  })
  return { cols, floorTargetHours, period: p }
}

export { PIPELINE_STAGE_FILTER_LABELS as FLOOR_LANE_LABELS }
