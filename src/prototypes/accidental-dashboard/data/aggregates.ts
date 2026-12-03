import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { filteredVisits, passesFilters, pendingCardsWithStage, physicalWipTotal } from './visitQuery'
import { getCutoffIso, reportingDateFromCutoff } from './timeUtils'

export function formatLakh(inr: number): string {
  return `₹${(inr / 100_000).toFixed(2)} L`
}

function mtdRange(reportingDate: string): { mtdStart: string; cutoff: string } {
  const mtdStart = `${reportingDate.slice(0, 8)}01`
  return { mtdStart, cutoff: getCutoffIso(reportingDate) }
}

function sumInsuranceDue(rows: DoRecoveryRow[], f: DashboardFilters, predicate?: (r: DoRecoveryRow) => boolean): number {
  return rows
    .filter((r) => {
      if (predicate && !predicate(r)) return false
      const v = { visitId: `RC-${r.repair_card_id}`, regNumber: r.reg_number ?? '', model: '', jobCard: r.job_card_no, workshop: r.branch ?? '', floor: '', advisor: r.sa_name ?? '', kind: 'insurance' as const, currentStage: 'Payment' as const, receivedAt: '', physicalPresent: false }
      return passesFilters(v, f)
    })
    .reduce((s, r) => s + Math.max(0, Number(r.insurance_due_amount ?? 0)), 0)
}

export function computeExecutiveKpis(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const { mtdStart, cutoff } = mtdRange(f.reportingDate)
  const day = f.reportingDate
  const visits = filteredVisits(ds, f)

  const todayInflow = visits.filter((v) => v.receivedAt.slice(0, 10) === day).length
  const mtdInflow = visits.filter((v) => {
    const d = v.receivedAt.slice(0, 10)
    return d >= mtdStart && v.receivedAt <= cutoff
  }).length
  const physicalWip = visits.filter((v) => v.physicalPresent).length
  const todayDelivery = visits.filter((v) => v.deliveredAt?.slice(0, 10) === day).length
  const mtdDelivery = visits.filter(
    (v) => v.deliveredAt && v.deliveredAt.slice(0, 10) >= mtdStart && v.deliveredAt <= cutoff,
  ).length

  const mtdBillingInr = visits
    .filter((v) => v.invoiceNumber && v.receivedAt <= cutoff)
    .reduce((s, v) => {
      const row = ds.recoveryRows.find((r) => r.repair_card_id === Number(v.visitId.replace(/^RC-/, '')))
      return s + Number(row?.invoice_amount ?? 0)
    }, 0)

  const customerOutstandingInr = ds.recoveryRows
    .filter((r) => Number(r.customer_posted_amount ?? 0) < Number(r.do_amount ?? 0))
    .reduce((s, r) => s + Math.max(0, Number(r.do_amount ?? 0) - Number(r.customer_posted_amount ?? 0)), 0)

  const insuranceOutstandingInr = sumInsuranceDue(ds.recoveryRows, f)

  return {
    todayInflow,
    mtdInflow,
    physicalWip,
    todayDelivery,
    mtdDelivery,
    mtdBillingInr,
    customerOutstandingInr,
    insuranceOutstandingInr,
    billingTargetInr: 0,
    billingAchievementPct: 0,
  }
}

export function computeProcessChevrons(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const wip = physicalWipTotal(ds, f)
  const kpis = computeExecutiveKpis(ds, f)
  const insurancePendingClaims = ds.recoveryRows.filter((r) => Number(r.insurance_due_amount ?? 0) > 0).length

  return [
    { key: 'Inflow', label: 'Inflow', count: kpis.mtdInflow, unit: 'MTD inflow vehicles' },
    { key: 'Estimate', label: 'Estimate', count: pendingCardsWithStage(ds, 6, f), unit: 'pending cases' },
    { key: 'Intimation', label: 'Intimation', count: pendingCardsWithStage(ds, 8, f), unit: 'pending claims' },
    { key: 'Survey', label: 'Survey', count: pendingCardsWithStage(ds, 9, f), unit: 'pending surveys' },
    { key: 'Repair WIP', label: 'Repair (WIP)', count: wip, unit: 'vehicles on floor' },
    { key: 'Billing', label: 'Billing', count: pendingCardsWithStage(ds, 15, f), unit: 'pending bills' },
    { key: 'Delivery Order', label: 'DO', count: pendingCardsWithStage(ds, 16, f), unit: 'pending DO' },
    { key: 'Customer Payment', label: 'Cust. Payment', count: pendingCardsWithStage(ds, 18, f), unit: 'collections due' },
    { key: 'Delivery', label: 'Delivery', count: pendingCardsWithStage(ds, 17, f), unit: 'delivery queue' },
    { key: 'Insurance Payment', label: 'Ins. Payment', count: insurancePendingClaims, unit: 'unsettled claims' },
  ]
}

export function computeSummaryRows(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const { mtdStart } = mtdRange(f.reportingDate)
  const kpis = computeExecutiveKpis(ds, f)
  const billingPending = pendingCardsWithStage(ds, 15, f)
  const doPending = pendingCardsWithStage(ds, 16, f)
  const deliveryPending = pendingCardsWithStage(ds, 17, f)

  const insurancePendingAmt = sumInsuranceDue(ds.recoveryRows, f)
  const insuranceReceivedMtd = ds.recoveryRows
    .filter((r) => {
      const d = String(r.invoice_date ?? '').slice(0, 10)
      return d >= mtdStart && d <= f.reportingDate
    })
    .reduce((s, r) => s + Number(r.do_released_amount ?? 0), 0)

  const customerPendingCases = ds.recoveryRows.filter((r) => Number(r.customer_posted_amount ?? 0) < Number(r.do_amount ?? 0)).length

  return {
    billing: [
      ['Completed MTD', String(kpis.mtdDelivery)],
      ['Pending', String(billingPending)],
      ['Billing Value MTD', formatLakh(kpis.mtdBillingInr)],
      ['Avg. TAT', '—'],
    ],
    do: [
      ['DO Received MTD', String(kpis.mtdDelivery)],
      ['Pending', String(doPending)],
      ['DO Amount Pending', formatLakh(insurancePendingAmt)],
      ['Avg. TAT', '—'],
    ],
    customerPay: [
      ['Received MTD', formatLakh(kpis.mtdBillingInr - kpis.customerOutstandingInr)],
      ['Pending Amount', formatLakh(kpis.customerOutstandingInr)],
      ['Cases Pending', String(customerPendingCases)],
      ['Avg. TAT', '—'],
    ],
    delivery: [
      ['Delivered MTD', String(kpis.mtdDelivery)],
      ['Pending', String(deliveryPending)],
      ['On-Time Delivery', '—'],
      ['Avg. TAT', '—'],
    ],
    insurance: [
      ['Received MTD', formatLakh(insuranceReceivedMtd)],
      ['Pending Amount', formatLakh(insurancePendingAmt)],
      ['Claims Pending', String(ds.recoveryRows.filter((r) => Number(r.insurance_due_amount ?? 0) > 0).length)],
      ['Avg. TAT', '—'],
    ],
  } as const
}

export function computeInsuranceAgeingBuckets(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const buckets = [
    { bucket: '0-15', label: '0–15 D', amount: 0, color: '#3d9a6a' },
    { bucket: '16-30', label: '16–30 D', amount: 0, color: '#5b8def' },
    { bucket: '31-60', label: '31–60 D', amount: 0, color: '#e07a2f' },
    { bucket: '61-90', label: '61–90 D', amount: 0, color: '#c45c94' },
    { bucket: '90+', label: '>90 D', amount: 0, color: '#dc2626' },
  ]

  const now = new Date(getCutoffIso(f.reportingDate))
  for (const r of ds.recoveryRows) {
    const due = Number(r.insurance_due_amount ?? 0)
    if (due <= 0) continue
    const v = {
      visitId: `RC-${r.repair_card_id}`,
      regNumber: r.reg_number ?? '',
      model: '',
      jobCard: r.job_card_no,
      workshop: r.branch ?? '',
      floor: '',
      advisor: r.sa_name ?? '',
      kind: 'insurance' as const,
      currentStage: 'Payment' as const,
      receivedAt: '',
      physicalPresent: false,
    }
    if (!passesFilters(v, f)) continue
    const inv = r.invoice_date ? new Date(r.invoice_date) : null
    const days = inv ? Math.floor((now.getTime() - inv.getTime()) / 86_400_000) : 90
    let key = '90+'
    if (days <= 15) key = '0-15'
    else if (days <= 30) key = '16-30'
    else if (days <= 60) key = '31-60'
    else if (days <= 90) key = '61-90'
    const b = buckets.find((x) => x.bucket === key)
    if (b) b.amount += due
  }
  return buckets
}

export function computeMtdTrend(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const day = f.reportingDate
  const monthPrefix = day.slice(0, 8)
  const days: { day: string; inflow: number; delivery: number }[] = []
  const dayNum = Number(day.slice(8, 10))
  for (let d = 1; d <= dayNum; d++) {
    const iso = `${monthPrefix}${String(d).padStart(2, '0')}`
    const label = new Date(`${iso}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })
    const visits = filteredVisits(ds, f)
    days.push({
      day: label,
      inflow: visits.filter((v) => v.receivedAt.slice(0, 10) === iso).length,
      delivery: visits.filter((v) => v.deliveredAt?.slice(0, 10) === iso).length,
    })
  }
  return days.slice(-3)
}

export function computeExceptions(ds: AccidentalDashboardDataset, f: DashboardFilters, dentingOverdue: number) {
  const cutoff = new Date(getCutoffIso(f.reportingDate))
  const insuranceOverdue = ds.recoveryRows.filter((r) => {
    if (Number(r.insurance_due_amount ?? 0) <= 0) return false
    const inv = r.invoice_date ? new Date(r.invoice_date) : null
    if (!inv) return false
    const days = Math.floor((cutoff.getTime() - inv.getTime()) / 86_400_000)
    return days > 30
  }).length
  const rows = [
    { label: 'Repair stage overdue (>3 days)', count: dentingOverdue },
    { label: 'Insurance payment overdue (>30 days)', count: insuranceOverdue },
  ]
  return { total: rows.reduce((s, r) => s + r.count, 0), rows }
}

export function formatLastUpdated(d: Date): string {
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function reportingDateFromFilters(f: DashboardFilters): string {
  return reportingDateFromCutoff(getCutoffIso(f.reportingDate))
}