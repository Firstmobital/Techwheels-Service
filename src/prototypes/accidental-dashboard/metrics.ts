import type { DashboardFilters } from './types'
import type { AccidentalDashboardDataset } from './data/datasetTypes'
import { filteredVisits } from './data/visitQuery'
import { getCutoffIso } from './data/timeUtils'

export function executiveKpis(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const cutoff = getCutoffIso(f.reportingDate)
  const day = f.reportingDate
  const mtdStart = `${day.slice(0, 8)}01`
  const visits = filteredVisits(ds, f)

  const todayInflow = visits.filter((v) => v.receivedAt.slice(0, 10) === day).length
  const mtdInflow = visits.filter((v) => v.receivedAt.slice(0, 10) >= mtdStart && v.receivedAt <= cutoff).length
  const physicalWip = visits.filter((v) => v.physicalPresent).length
  const todayDelivery = visits.filter((v) => v.deliveredAt?.slice(0, 10) === day).length
  const mtdDelivery = visits.filter(
    (v) => v.deliveredAt && v.deliveredAt.slice(0, 10) >= mtdStart && v.deliveredAt <= cutoff,
  ).length

  const mtdBillingInr = visits
    .filter((v) => v.invoiceNumber)
    .reduce((s, v) => {
      const row = ds.recoveryRows.find((r) => r.repair_card_id === Number(v.visitId.replace(/^RC-/, '')))
      return s + Number(row?.invoice_amount ?? 0)
    }, 0)

  const customerOutstandingInr = ds.recoveryRows
    .filter((r) => Number(r.customer_posted_amount ?? 0) < Number(r.do_amount ?? 0))
    .reduce((s, r) => s + Math.max(0, Number(r.do_amount ?? 0) - Number(r.customer_posted_amount ?? 0)), 0)

  const insuranceOutstandingInr = ds.recoveryRows.reduce((s, r) => s + Math.max(0, Number(r.insurance_due_amount ?? 0)), 0)

  return {
    todayInflow,
    mtdInflow,
    physicalWip,
    todayDelivery,
    mtdDelivery,
    mtdBillingInr,
    customerOutstandingInr,
    insuranceOutstandingInr,
    avgRepairTatHrs: 0,
    tatCompliancePct: 0,
  }
}

export function formatInr(n: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n)
}