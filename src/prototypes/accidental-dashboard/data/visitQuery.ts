import { STAGE_LABELS, type RepairCard } from '../../../lib/api/bodyshopRepair'
import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { DashboardFilters, FloorLane, FloorZone, Visit, WorkflowStage } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { isLiveWipByQueueStage, isLiveWipVisit } from './liveWip'
import { countStageQueue, liveWipStageQueueTotal, trackerScopedRepairCards } from './trackerStageQueues'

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

export function recoveryRowPassesFilters(r: DoRecoveryRow, f: DashboardFilters): boolean {
  return passesFilters(visitFromRecoveryRow(r), f)
}

export function passesFilters(v: Visit, f: DashboardFilters): boolean {
  if (f.branch !== 'all' && v.workshop !== f.branch) return false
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

export function repairCardPassesFilters(card: RepairCard, f: DashboardFilters): boolean {
  const visitId = `RC-${card.id}`
  const v = visitFromRepairCard(card, visitId)
  return passesFilters(v, f)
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
  return ds.repairCards.filter((c) => repairCardPassesFilters(c, f))
}

export function filteredVisits(ds: AccidentalDashboardDataset, f: DashboardFilters): Visit[] {
  return ds.visits.filter((v) => passesFilters(v, f))
}

/** Visits whose repair card matches Bodyshop Repair toolbar scope (period + branch + status + search). */
export function trackerScopedVisits(ds: AccidentalDashboardDataset, f: DashboardFilters): Visit[] {
  const ids = new Set(trackerScopedRepairCards(ds, f).map((c) => `RC-${c.id}`))
  return filteredVisits(ds, f).filter((v) => ids.has(v.visitId))
}

export function visitById(ds: AccidentalDashboardDataset, id: string): Visit | undefined {
  return ds.visits.find((v) => v.visitId === id)
}

export function activitiesForVisit(ds: AccidentalDashboardDataset, visitId: string) {
  return ds.activities.filter((a) => a.visitId === visitId)
}

export function primaryActivityCounts(ds: AccidentalDashboardDataset, f: DashboardFilters): Record<FloorLane, number> {
  const out = {} as Record<FloorLane, number>
  for (const v of trackerScopedVisits(ds, f)) {
    if (!isLiveWipVisit(v) || !v.primaryActivity) continue
    out[v.primaryActivity] = (out[v.primaryActivity] ?? 0) + 1
  }
  return out
}

export function floorZoneCounts(ds: AccidentalDashboardDataset, f: DashboardFilters): Record<FloorZone, number> {
  const out: Record<FloorZone, number> = {
    'Second Floor': 0,
    'Third Floor': 0,
  }
  for (const v of trackerScopedVisits(ds, f)) {
    if (isLiveWipVisit(v) && v.floorZone) out[v.floorZone] += 1
  }
  return out
}

export function physicalWipTotal(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  return liveWipStageQueueTotal(ds, f)
}

export function distinctValues(ds: AccidentalDashboardDataset): { advisors: string[]; insurers: string[]; workshops: string[] } {
  const advisors = new Set<string>()
  const insurers = new Set<string>()
  const workshops = new Set<string>()
  for (const v of ds.visits) {
    if (v.advisor && v.advisor !== '—') advisors.add(v.advisor)
    if (v.workshop && v.workshop !== '—') workshops.add(v.workshop)
    if (v.kind === 'cash') insurers.add('Cash')
    else if (v.insurer) insurers.add(v.insurer)
  }
  return {
    advisors: Array.from(advisors).sort(),
    insurers: Array.from(insurers).sort(),
    workshops: Array.from(workshops).sort(),
  }
}

/** Stage queue count — same rules as Bodyshop Repair tracker (`isCardInStageQueue`). */
export function pendingCardsWithStage(ds: AccidentalDashboardDataset, stageNo: number, f: DashboardFilters): number {
  return countStageQueue(ds, f, stageNo)
}