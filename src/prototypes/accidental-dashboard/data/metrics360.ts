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
  countStageQueue,
  operationalStageForCard,
  passesDashboardCardFilters,
} from './trackerStageQueues'
import { recoveryRowPassesFilters } from './visitQuery'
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

/* ------------------------------ Stage TAT ------------------------------ */

export type TatRow = {
  key: string
  label: string
  pending: number
  targetHours: number
  avgHours: number | null
  compliance: number | null
  completed: number
  status: 'On track' | 'Watch' | 'Breach' | 'No data'
  pendingCards: RepairCard[]
  breachCards: RepairCard[]
}

type Span = { start: (c: RepairCard) => string | null | undefined; end: (c: RepairCard) => string | null | undefined }

function tatSpans(ix: CardIndex): Record<string, Span> {
  const qcDone = (c: RepairCard) => c.reinspection_at ?? c.qc_passed_at ?? null
  const inv = (c: RepairCard) => ix.invoiceDate.get(c.id) ?? null
  return {
    estimate: { start: (c) => c.received_at, end: (c) => c.estimation_at },
    intimation: { start: (c) => c.estimation_at, end: (c) => c.claim_intimated_at },
    survey: { start: (c) => c.claim_intimated_at ?? c.estimation_at, end: (c) => c.survey_date },
    approval: { start: (c) => c.survey_date, end: (c) => c.insurance_approved_at },
    floor: { start: (c) => c.bodyshop_floor_since_at, end: (c) => ix.floorDoneAt.get(c.id) ?? null },
    qc_ri: { start: (c) => ix.floorDoneAt.get(c.id) ?? null, end: qcDone },
    billing: { start: qcDone, end: inv },
    do_delivery: { start: inv, end: (c) => c.delivered_at },
    gate_to_gate: { start: (c) => c.received_at, end: (c) => c.delivered_at },
  }
}

/** Stages that only apply to insurance cases. */
const INSURANCE_ONLY = new Set(['intimation', 'survey', 'approval'])

export function computeStageTat(ds: AccidentalDashboardDataset, f: DashboardFilters): TatRow[] {
  const p = dashboard360Period(f)
  const ix = buildIndex(ds)
  const spans = tatSpans(ix)
  const cards = scopedCards(ds, f)
  const targets = ds.extras.tatTargets.length ? ds.extras.tatTargets : DEFAULT_TAT_TARGETS
  const now = Date.now()
  return [...targets].sort((a, b) => a.sort_order - b.sort_order).map((t) => {
    const span = spans[t.stage_key]
    const target = num(t.target_hours)
    if (!span) {
      return { key: t.stage_key, label: t.label, pending: 0, targetHours: target, avgHours: null, compliance: null, completed: 0, status: 'No data' as const, pendingCards: [], breachCards: [] }
    }
    const durations: number[] = []
    const breachCards: RepairCard[] = []
    const pendingCards: RepairCard[] = []
    let within = 0
    for (const c of cards) {
      if (INSURANCE_ONLY.has(t.stage_key) && isCash(c)) continue
      const s = ms(span.start(c)); const e = ms(span.end(c))
      if (s == null) continue
      if (e == null) {
        if (isActive(c)) {
          pendingCards.push(c)
          if ((now - s) / HOUR > target) breachCards.push(c)
        }
        continue
      }
      if (!inRange(istYmd(span.end(c)), p.from, p.to) || e < s) continue
      const h = (e - s) / HOUR
      durations.push(h)
      if (h <= target) within += 1
    }
    const compliance = pct(within, durations.length)
    const status: TatRow['status'] = compliance == null ? 'No data' : compliance >= 85 ? 'On track' : compliance >= 70 ? 'Watch' : 'Breach'
    return { key: t.stage_key, label: t.label, pending: pendingCards.length, targetHours: target, avgHours: avg(durations), compliance, completed: durations.length, status, pendingCards, breachCards }
  })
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
  let labour = 0; let spares = 0; let total = 0; let paint = 0; let consumables = 0
  let insTotal = 0; let insN = 0; let cashTotal = 0; let cashN = 0
  const counted = new Set<number>()
  for (const r of rows) {
    const amt = num(r.invoice_amount)
    labour += num(r.invoice_labour_amount)
    spares += num(r.invoice_spares_amount)
    total += amt
    const c = cardsById.get(r.repair_card_id)!
    if (!counted.has(c.id)) {
      counted.add(c.id)
      paint += num(c.paint_material_amount)
      consumables += num(c.consumables_amount)
    }
    if (isCash(c)) { cashTotal += amt; cashN += 1 } else { insTotal += amt; insN += 1 }
  }
  // Paint/consumables are captured on the card and are part of labour/spares on the invoice:
  // show them as their own slice and reduce labour so the split adds up to the invoice total.
  const labourNet = Math.max(0, labour - paint)
  const sparesNet = Math.max(0, spares - consumables)
  const other = Math.max(0, total - labourNet - sparesNet - paint - consumables)
  const slices = [
    { label: 'Parts', amount: sparesNet, color: '#1D4ED8' },
    { label: 'Labour', amount: labourNet, color: '#0EA5E9' },
    { label: 'Paint & material', amount: paint, color: '#F97316' },
    { label: 'Consumables', amount: consumables, color: '#64748B' },
    { label: 'Other / tax', amount: other, color: '#CBD5E1' },
  ].filter((s) => s.amount > 0)
  return {
    total,
    invoices: rows.length,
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
  const snap = { ...dashboardLiveSnapshotFilters(f), branch: f.branch }
  const doPending = countStageQueue(ds, snap, 16)
  const shortSettled = cards.filter((c) => String(c.short_settlement_reason ?? '').trim())
  return [
    { key: 'dnb', label: 'Delivered, not billed', value: String(deliveredNotBilled.length), cards: deliveredNotBilled },
    { key: 'bnp', label: 'Billed, payment pending', value: String(billedNotPaid.length), cards: billedNotPaid },
    { key: 'cus', label: 'Customer share pending', value: customerOs == null ? '…' : formatInr(customerOs), cards: [] },
    { key: 'do', label: 'DO pending from insurer', value: String(doPending), cards: [] },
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

export type SaRow = { key: string; name: string; inflow: number; delivered: number; billing: number; onTime: number | null; wip: number }

export function computeSaLeaderboard(ds: AccidentalDashboardDataset, f: DashboardFilters): SaRow[] {
  const p = dashboard360Period(f)
  const cards = scopedCards(ds, { ...f, status: 'all', advisor: 'ALL' })
  const billingByCard = new Map<number, number>()
  for (const r of ds.extras.settlementSplit) billingByCard.set(r.repair_card_id, (billingByCard.get(r.repair_card_id) ?? 0) + num(r.invoice_amount))
  const groups = new Map<string, RepairCard[]>()
  for (const c of cards) {
    const k = String(c.sa_name ?? '').trim() || 'Not set'
    groups.set(k, [...(groups.get(k) ?? []), c])
  }
  const rows: SaRow[] = []
  for (const [name, list] of groups) {
    const inflow = list.filter((c) => inRange(istYmd(c.received_at ?? c.created_at), p.from, p.to)).length
    const del = list.filter((c) => inRange(istYmd(c.delivered_at), p.from, p.to))
    const withP = del.filter((c) => c.promised_delivery_at)
    const onTime = withP.filter((c) => istYmd(c.delivered_at) <= istYmd(c.promised_delivery_at)).length
    const wip = list.filter(isActive).length
    const billing = list.reduce((s, c) => s + (billingByCard.get(c.id) ?? 0), 0)
    if (!inflow && !del.length && !wip) continue
    rows.push({ key: name, name, inflow, delivered: del.length, billing, onTime: pct(onTime, withP.length), wip })
  }
  return rows.sort((a, b) => b.billing - a.billing || b.delivered - a.delivered).slice(0, 10)
}

export function periodLabel(p: Period360): string {
  if (p.isAll) return 'All time'
  const fmt = (ymd: string) => new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${fmt(p.from)} – ${fmt(p.to)}`
}
