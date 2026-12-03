import {
  STAGE_LABELS,
  cardInReceivedDateRange,
  cardMatchesRepairLookup,
  getAdvisorFilterKey,
  getAdvisorFilterLabel,
  type RepairCard,
} from '../../../lib/api/bodyshopRepair'
import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { DashboardFilters, FloorLane, FloorZone, Visit, WorkflowStage } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { isLiveWipByQueueStage, isLiveWipVisit } from './liveWip'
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
  const { from, to } = f.dateRange
  if (!from && !to) return true
  if (card) return cardInReceivedDateRange(card, from, to)
  const received = v.receivedAt.slice(0, 10)
  if (!received) return false
  return cardInReceivedDateRange({ received_at: received, created_at: received }, from, to)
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

export function recoveryRowPassesFilters(r: DoRecoveryRow, f: DashboardFilters, ds?: AccidentalDashboardDataset): boolean {
  const card = ds?.repairCards.find((c) => c.id === r.repair_card_id)
  if (card) return passesDashboardCardFilters(card, f)
  return passesFilters(visitFromRecoveryRow(r), f, ds, card)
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

function visitFromRepairCard(card: RepairCard, visitId: string): Visit {
  const kind: Visit['kind'] =
    card.customer_type === 'cash' || card.customer_type === 'foc' ? 'cash' : 'insurance'
  return {
    visitId,
    regNumber: String(card.reg_number ?? '—'),
    model: '—',
    jobCard: String(card.job_card_no ?? '—'),
    workshop: String(card.branch ?? '—'),
    floor: '—',
    advisor: String(card.sa_name ?? '—'),
    insurer: kind === 'cash' ? undefined : String(card.insurance_company ?? '').trim() || undefined,
    kind,
    currentStage: (STAGE_LABELS[Number(card.operational_stage ?? card.current_stage)] ?? 'Inflow') as WorkflowStage,
    operationalStageNo: Number(card.operational_stage ?? card.current_stage),
    overallStatus: card.overall_status ?? 'active',
    receivedAt: String(card.received_at ?? card.created_at ?? ''),
    physicalPresent: false,
    liveWip: isLiveWipByQueueStage(card.overall_status, Number(card.operational_stage ?? card.current_stage)),
    claimNumber: card.claim_intimation_no ?? undefined,
  }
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