import type { DashboardFilters } from './types'
import { getCutoffIso, SAMPLE_VISITS } from './sampleData'

function passesFilters(v: (typeof SAMPLE_VISITS)[0], f: DashboardFilters): boolean {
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

export function filteredVisits(f: DashboardFilters) {
  return SAMPLE_VISITS.filter((v) => passesFilters(v, f))
}

export function executiveKpis(f: DashboardFilters) {
  const cutoff = getCutoffIso(f.reportingDate)
  const day = f.reportingDate
  const mtdStart = `${day.slice(0, 8)}01`
  const visits = filteredVisits(f)

  const todayInflow = visits.filter((v) => v.receivedAt.slice(0, 10) === day).length
  const mtdInflow = visits.filter((v) => v.receivedAt.slice(0, 10) >= mtdStart && v.receivedAt <= cutoff).length
  const physicalWip = visits.filter((v) => v.physicalPresent).length
  const todayDelivery = visits.filter((v) => v.deliveredAt?.slice(0, 10) === day).length
  const mtdDelivery = visits.filter(
    (v) => v.deliveredAt && v.deliveredAt.slice(0, 10) >= mtdStart && v.deliveredAt <= cutoff,
  ).length

  const mtdBillingInr = visits.filter((v) => v.invoiceNumber).length * 48_500
  const customerOutstandingInr = 3 * 12_400 + 2 * 8_900
  const insuranceOutstandingInr = 6_85_000 + 2_40_000
  const avgRepairTatHrs = 72.4
  const tatCompliancePct = 78

  return {
    todayInflow,
    mtdInflow,
    physicalWip,
    todayDelivery,
    mtdDelivery,
    mtdBillingInr,
    customerOutstandingInr,
    insuranceOutstandingInr,
    avgRepairTatHrs,
    tatCompliancePct,
  }
}

export const PROCESS_SNAPSHOT: Record<
  'Estimate' | 'Intimation' | 'Survey',
  {
    todayCompleted: number
    mtdCompleted: number
    totalPending: number
    targetTat: string
    avgTatMtd: string
    beyondTatOpen: number
  }
> = {
  Estimate: { todayCompleted: 7, mtdCompleted: 79, totalPending: 6, targetTat: '2 h', avgTatMtd: '3 h', beyondTatOpen: 3 },
  Intimation: { todayCompleted: 6, mtdCompleted: 74, totalPending: 5, targetTat: '2 h', avgTatMtd: '1.5 h', beyondTatOpen: 1 },
  Survey: { todayCompleted: 8, mtdCompleted: 69, totalPending: 5, targetTat: '24 h', avgTatMtd: '28 h', beyondTatOpen: 2 },
}

export function formatInr(n: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n)
}