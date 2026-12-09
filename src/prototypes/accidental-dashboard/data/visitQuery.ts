import {
  cardInReceivedDateRange,
  cardMatchesRepairLookup,
  getAdvisorFilterKey,
  getAdvisorFilterLabel,
  type RepairCard,
} from '../../../lib/api/bodyshopRepair'
import { bodyshopIstYmd } from '../../../lib/bodyshopInflowDate'
import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { DashboardFilters, FloorLane, FloorZone, Visit } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { effectiveDashboardDateRange } from './dashboardFilters'
import {
  cardsInLiveWipStageBand,
  countStageQueue,
  liveWipStageQueueTotal,
  passesDashboardCardFilters,
  trackerScopedRepairCards,
} from './trackerStageQueues'

export type AdvisorFilterOption = { value: string; label: string }

function advisorFilterMatchesVisit(v: Visit, card: RepairCard | undefined, advisorFilter: string): boolean {
  if (advisorFilter === 'ALL' || advisorFilter === 'all') return true
  if (card && getAdvisorFilterKey(card) === advisorFilter) return true
  if (v.advisor === advisorFilter) return true
  return false
}

function visitReceivedInPeriod(v: Visit, card: RepairCard | undefined, f: DashboardFilters): boolean {
  const { from, to } = effectiveDashboardDateRange(f.dateRange)
  if (!from && !to) return true
  if (card) return cardInReceivedDateRange(card, from, to)
  const ymd = bodyshopIstYmd(v.receivedAt)
  if (!ymd) return false
  if (!from && !to) return true
  if (from && ymd < from) return false
  if (to && ymd > to) return false
  return true
}

export function visitFromRecoveryRow(r: DoRecoveryRow): Visit {
  return {
    visitId: `RC-${r.repair_card_id}`,
    regNumber: r.reg_number ?? '—',
    model: '—',
    jobCard: r.job_card_no,
    workshop: r.branch ?? '—',
    floor: '—',
    advisor: r.sa_name ?? '—',
    insurer: r.insurance_company ?? undefined,
    kind: 'insurance',
    currentStage: 'Payment',
    operationalStageNo: Number(r.current_stage ?? 18),
    overallStatus: String(r.overall_status ?? 'active'),
    receivedAt: '',
    physicalPresent: false,
    liveWip: false,
  }
}

function repairCardForRecoveryRow(ds: AccidentalDashboardDataset | undefined, repairCardId: number): RepairCard | undefined {
  if (!ds) return undefined
  return (
    ds.repairCards.find((c) => c.id === repairCardId)
    ?? ds.settlementSupplementCards?.find((c) => c.id === repairCardId)
  )
}

function passesRecoveryRowToolbarFilters(r: DoRecoveryRow, f: DashboardFilters): boolean {
  if (f.branch !== 'all' && String(r.branch ?? '').trim() !== f.branch) return false
  if (f.status !== 'all' && String(r.overall_status ?? '').trim() !== f.status) return false
  if (f.advisor !== 'ALL' && f.advisor !== 'all') {
    const pseudo: Pick<RepairCard, 'sa_name' | 'sa_employee_code'> = {
      sa_name: r.sa_name,
      sa_employee_code: null,
    }
    if (getAdvisorFilterKey(pseudo) !== f.advisor && String(r.sa_name ?? '').trim() !== f.advisor) return false
  }
  if (f.insurer !== 'ALL') {
    const ins = String(r.insurance_company ?? '').trim() || 'Cash'
    if (ins !== f.insurer) return false
  }
  const q = f.search.trim()
  if (q) {
    const hay = [r.reg_number, r.job_card_no, r.invoice_number].filter(Boolean).join(' ').toLowerCase()
    if (!hay.includes(q.toLowerCase())) return false
  }
  return true
}

/** Footer / settlement metrics: branch + advisor scope only (not tracker receive period). */
export function recoveryRowPassesFilters(r: DoRecoveryRow, f: DashboardFilters, ds?: AccidentalDashboardDataset): boolean {
  const card = repairCardForRecoveryRow(ds, r.repair_card_id)
  if (card) return passesDashboardCardFilters(card, f)
  return passesRecoveryRowToolbarFilters(r, f)
}

export function passesFilters(
  v: Visit,
  f: DashboardFilters,
  ds?: AccidentalDashboardDataset,
  card?: RepairCard,
): boolean {
  const repairCard = card ?? ds?.repairCards.find((c) => `RC-${c.id}` === v.visitId)

  if (f.branch !== 'all' && v.workshop !== f.branch) return false
  if (f.status !== 'all' && v.overallStatus !== f.status) return false
  if (!advisorFilterMatchesVisit(v, repairCard, f.advisor)) return false
  if (f.insurer !== 'ALL') {
    const ins = v.kind === 'cash' ? 'Cash' : (v.insurer ?? '')
    if (ins !== f.insurer) return false
  }
  const q = f.search.trim()
  if (q) {
    if (repairCard) {
      if (!cardMatchesRepairLookup(repairCard, q)) return false
    } else {
      const hay = [v.regNumber, v.jobCard, v.claimNumber, v.invoiceNumber].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q.toLowerCase())) return false
    }
  }
  if (!visitReceivedInPeriod(v, repairCard, f)) return false
  return true
}

export function filteredRepairCards(ds: AccidentalDashboardDataset, f: DashboardFilters): RepairCard[] {
  return trackerScopedRepairCards(ds, f)
}

/** Visits whose repair card matches Bodyshop Repair toolbar scope (period + branch + status + search). */
export function trackerScopedVisits(ds: AccidentalDashboardDataset, f: DashboardFilters): Visit[] {
  const ids = new Set(trackerScopedRepairCards(ds, f).map((c) => `RC-${c.id}`))
  return ds.visits.filter((v) => ids.has(v.visitId))
}

export function filteredVisits(ds: AccidentalDashboardDataset, f: DashboardFilters): Visit[] {
  return trackerScopedVisits(ds, f)
}

export function visitById(ds: AccidentalDashboardDataset, id: string): Visit | undefined {
  return ds.visits.find((v) => v.visitId === id)
}

export function activitiesForVisit(ds: AccidentalDashboardDataset, visitId: string) {
  return ds.activities.filter((a) => a.visitId === visitId)
}

function liveWipQueueVisitIds(ds: AccidentalDashboardDataset, f: DashboardFilters): Set<string> {
  return new Set(cardsInLiveWipStageBand(ds, f).map((c) => `RC-${c.id}`))
}

export function primaryActivityCounts(ds: AccidentalDashboardDataset, f: DashboardFilters): Record<FloorLane, number> {
  const liveIds = liveWipQueueVisitIds(ds, f)
  const out = {} as Record<FloorLane, number>
  for (const v of trackerScopedVisits(ds, f)) {
    if (!liveIds.has(v.visitId) || !v.primaryActivity) continue
    if (v.primaryActivity === 'Store Clearance') continue
    out[v.primaryActivity] = (out[v.primaryActivity] ?? 0) + 1
  }
  return out
}

export function floorZoneCounts(ds: AccidentalDashboardDataset, f: DashboardFilters): Record<FloorZone, number> {
  const liveIds = liveWipQueueVisitIds(ds, f)
  const out: Record<FloorZone, number> = {
    'Second Floor': 0,
    'Third Floor': 0,
  }
  for (const v of trackerScopedVisits(ds, f)) {
    if (!liveIds.has(v.visitId) || !v.floorZone) continue
    out[v.floorZone] += 1
  }
  return out
}

export function physicalWipTotal(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  return liveWipStageQueueTotal(ds, f)
}

export function distinctValues(ds: AccidentalDashboardDataset): {
  advisors: AdvisorFilterOption[]
  insurers: string[]
  workshops: string[]
} {
  const advisors = new Map<string, string>()
  const insurers = new Set<string>()
  const workshops = new Set<string>()
  for (const card of ds.repairCards) {
    const key = getAdvisorFilterKey(card)
    if (key !== 'unknown') {
      advisors.set(key, getAdvisorFilterLabel(card))
    }
    const branch = String(card.branch ?? '').trim()
    if (branch) workshops.add(branch)
    if (card.customer_type === 'cash' || card.customer_type === 'foc') insurers.add('Cash')
    else {
      const ins = String(card.insurance_company ?? '').trim()
      if (ins) insurers.add(ins)
    }
  }
  return {
    advisors: Array.from(advisors.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    insurers: Array.from(insurers).sort(),
    workshops: Array.from(workshops).sort(),
  }
}

/** Stage queue count — same rules as Bodyshop Repair tracker (`isCardInStageQueue`). */
export function pendingCardsWithStage(ds: AccidentalDashboardDataset, stageNo: number, f: DashboardFilters): number {
  return countStageQueue(ds, f, stageNo)
}