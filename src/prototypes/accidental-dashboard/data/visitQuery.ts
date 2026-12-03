import type { DashboardFilters, FloorLane, FloorZone, Visit } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { getCutoffIso } from './timeUtils'

export function passesFilters(v: Visit, f: DashboardFilters): boolean {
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

export function filteredVisits(ds: AccidentalDashboardDataset, f: DashboardFilters): Visit[] {
  return ds.visits.filter((v) => passesFilters(v, f))
}

export function visitById(ds: AccidentalDashboardDataset, id: string): Visit | undefined {
  return ds.visits.find((v) => v.visitId === id)
}

export function activitiesForVisit(ds: AccidentalDashboardDataset, visitId: string) {
  return ds.activities.filter((a) => a.visitId === visitId)
}

export function primaryActivityCounts(ds: AccidentalDashboardDataset, f: DashboardFilters): Record<FloorLane, number> {
  const out = {} as Record<FloorLane, number>
  for (const v of filteredVisits(ds, f)) {
    if (!v.physicalPresent || !v.primaryActivity) continue
    out[v.primaryActivity] = (out[v.primaryActivity] ?? 0) + 1
  }
  return out
}

export function floorZoneCounts(ds: AccidentalDashboardDataset, f: DashboardFilters): Record<FloorZone, number> {
  const out: Record<FloorZone, number> = {
    'Ground Floor': 0,
    'First Floor': 0,
    'Second Floor': 0,
    'Parking / Holding': 0,
  }
  for (const v of filteredVisits(ds, f)) {
    if (v.physicalPresent && v.floorZone) out[v.floorZone] += 1
  }
  return out
}

export function physicalWipTotal(ds: AccidentalDashboardDataset, f: DashboardFilters): number {
  return filteredVisits(ds, f).filter((v) => v.physicalPresent).length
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

export function pendingCardsWithStage(ds: AccidentalDashboardDataset, stageNo: number, f: DashboardFilters): number {
  const cutoff = getCutoffIso(f.reportingDate)
  let n = 0
  for (const v of ds.visits) {
    if (!passesFilters(v, f)) continue
    if (v.deliveredAt && v.deliveredAt <= cutoff) continue
    const cardId = Number(v.visitId.replace(/^RC-/, ''))
    const pending = ds.pendingByCard[cardId]
    if (pending?.includes(stageNo)) n += 1
  }
  return n
}