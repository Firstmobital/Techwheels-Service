import { STAGE_LABELS, type RepairCard } from '../../../lib/api/bodyshopRepair'
import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import {
  filteredRepairCards,
  filteredVisits,
  pendingCardsWithStage,
  recoveryRowPassesFilters,
} from './visitQuery'
import {
  countCustomerPaymentPending,
  countInsurancePaymentPending,
  countStageQueue,
  countTrackerInflow,
  liveWipStageQueueTotal,
  toolbarFilteredRepairCards,
} from './trackerStageQueues'
import {
  dashboardBillingDateRange,
  dashboardLiveSnapshotFilters,
  dashboardTrendDateRange,
  isDashboardPeriodAll,
} from './dashboardFilters'
import { bodyshopIstYmd, shopIntakeYmd } from './inflowDate'
import { getCutoffIso, reportingDateFromCutoff, todayIstYmd } from './timeUtils'

export type ProcessChevronItem = {
  key: string
  label: string
  count: number
  unit: string
  stage: number
}

function todayIstInRange(f: DashboardFilters): string {
  const today = todayIstYmd()
  const from = String(f.dateRange.from ?? '').trim()
  const to = String(f.dateRange.to ?? f.reportingDate).trim()
  if (from && today < from) return to
  if (to && today > to) return to
  return today
}

export function formatLakh(inr: number): string {
  return `₹${(inr / 100_000).toFixed(2)} L`
}

function periodRange(f: DashboardFilters): { from: string; to: string; cutoff: string } {
  const billing = dashboardBillingDateRange(f)
  const to = String(billing.to || f.reportingDate).trim() || f.reportingDate
  const from = String(billing.from ?? '').trim() || (isDashboardPeriodAll(f.dateRange) ? '2000-01-01' : `${to.slice(0, 8)}01`)
  return { from, to, cutoff: getCutoffIso(to) }
}

function sumInsuranceDue(
  ds: AccidentalDashboardDataset,
  rows: DoRecoveryRow[],
  f: DashboardFilters,
  predicate?: (r: DoRecoveryRow) => boolean,
): number {
  return rows
    .filter((r) => {
      if (predicate && !predicate(r)) return false
      return recoveryRowPassesFilters(r, f, ds)
    })
    .reduce((s, r) => s + Math.max(0, Number(r.insurance_due_amount ?? 0)), 0)
}

export function computeExecutiveKpis(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const { from, to, cutoff } = periodRange(f)
  const visits = filteredVisits(ds, f)
  const todayYmd = todayIstYmd()
  const liveSnap = dashboardLiveSnapshotFilters(f)

  const toolbarCards = toolbarFilteredRepairCards(ds, f)
  const todayInflow = toolbarCards.filter((c) => shopIntakeYmd(c, ds.receptionIntakeAtById) === todayYmd).length
  const mtdInflow = countTrackerInflow(ds, f)
  const physicalWip = liveWipStageQueueTotal(ds, liveSnap)
  const todayDelivery = toolbarCards.filter((c) => bodyshopIstYmd(c.delivered_at) === todayYmd).length
  const mtdDelivery = visits.filter((v) => {
    if (!v.deliveredAt) return false
    const d = bodyshopIstYmd(v.deliveredAt)
    return d >= from && d <= to && v.deliveredAt <= cutoff
  }).length

  const mtdBillingInr = ds.recoveryRows
    .filter((r) => recoveryRowPassesFilters(r, f, ds))
    .filter((r) => {
      const d = String(r.invoice_date ?? '').slice(0, 10)
      return d >= from && d <= to
    })
    .reduce((s, r) => s + Math.max(0, Number(r.invoice_amount ?? 0)), 0)

  const customerOutstandingInr = ds.settlementBalancesLoaded
    ? ds.recoveryRows
        .filter((r) => recoveryRowPassesFilters(r, liveSnap, ds))
        .reduce((s, r) => s + Math.max(0, Number(r.customer_remaining_amount ?? 0)), 0)
    : null

  const insuranceOutstandingInr = sumInsuranceDue(ds, ds.recoveryRows, liveSnap)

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

/** Same 1–18 stage-queue counts as Bodyshop Repair “Stage Queue” tiles (`isCardInStageQueue`). */
export function computeProcessChevrons(ds: AccidentalDashboardDataset, f: DashboardFilters): ProcessChevronItem[] {
  const snap = dashboardLiveSnapshotFilters(f)
  const items: ProcessChevronItem[] = []
  for (let stage = 1; stage <= 18; stage += 1) {
    items.push({
      key: `stage-${stage}`,
      stage,
      label: STAGE_LABELS[stage] ?? `Stage ${stage}`,
      count: countStageQueue(ds, snap, stage),
      unit: 'stage queue',
    })
  }
  return items
}

export function computeSummaryRows(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const { from } = periodRange(f)
  const kpis = computeExecutiveKpis(ds, f)
  const liveSnap = dashboardLiveSnapshotFilters(f)
  const billingPending = pendingCardsWithStage(ds, 15, f)
  const doPending = pendingCardsWithStage(ds, 16, f)
  const deliveryPending = pendingCardsWithStage(ds, 18, f)
  const customerPendingCases = countCustomerPaymentPending(ds, f)

  const { to } = periodRange(f)
  const insurancePendingAmt = sumInsuranceDue(ds, ds.recoveryRows, liveSnap)
  const periodInvoices = ds.recoveryRows.filter((r) => {
    if (!recoveryRowPassesFilters(r, f, ds)) return false
    const d = String(r.invoice_date ?? '').slice(0, 10)
    return Boolean(d) && d >= from && d <= to
  })
  const invoicesInPeriod = periodInvoices.filter((r) => Number(r.invoice_amount ?? 0) > 0).length
  const doInvoicesInPeriod = periodInvoices.filter((r) => Number(r.do_amount ?? 0) > 0).length

  return {
    billing: [
      ['Invoices in period', String(invoicesInPeriod)],
      ['Pending', String(billingPending)],
      ['Billing value in period', formatLakh(kpis.mtdBillingInr)],
      ['Avg. TAT', '—'],
    ],
    do: [
      ['DO invoices in period', String(doInvoicesInPeriod)],
      ['Pending', String(doPending)],
      ['Insurance due (now)', formatLakh(insurancePendingAmt)],
      ['Avg. TAT', '—'],
    ],
    customerPay: [
      ['Received in period', '—'],
      ['Pending amount', kpis.customerOutstandingInr == null ? '—' : formatLakh(kpis.customerOutstandingInr)],
      ['Cases Pending', String(customerPendingCases)],
      ['Avg. TAT', '—'],
    ],
    delivery: [
      ['Delivered in period', String(kpis.mtdDelivery)],
      ['Pending', String(deliveryPending)],
      ['On-Time Delivery', '—'],
      ['Avg. TAT', '—'],
    ],
    insurance: [
      ['Received in period', '—'],
      ['Pending Amount', formatLakh(insurancePendingAmt)],
      ['Claims Pending', String(countInsurancePaymentPending(ds, f))],
      ['Avg. TAT', '—'],
    ],
  } as const
}

/** Insurance ageing for executive KPI panel — not narrowed by toolbar filters. */
export function computeInsuranceAgeingBucketsGlobal(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  return computeInsuranceAgeingBuckets(ds, dashboardLiveSnapshotFilters(f))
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
    if (!recoveryRowPassesFilters(r, f, ds)) continue
    const inv = r.invoice_date ? new Date(r.invoice_date) : null
    if (!inv) continue
    const days = Math.floor((now.getTime() - inv.getTime()) / 86_400_000)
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
  const trend = dashboardTrendDateRange(f)
  const from = String(trend.from ?? '').trim()
  const to = String(trend.to ?? f.reportingDate).trim() || f.reportingDate
  const visits = filteredVisits(ds, f)
  const days: { day: string; inflow: number; delivery: number }[] = []
  const start = new Date(`${from}T12:00:00+05:30`)
  const end = new Date(`${to}T12:00:00+05:30`)
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const iso = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const label = new Date(`${iso}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })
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
    if (!recoveryRowPassesFilters(r, f, ds)) return false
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

const EIS_TAT_TARGETS_H = { estimate: 2, intimation: 2, survey: 24 } as const

function eisHoursBetween(startIso: string, endIso: string): number {
  const a = new Date(startIso).getTime()
  const b = new Date(endIso).getTime()
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0
  return Math.round(((b - a) / 3_600_000) * 10) / 10
}

function eisCompletedOnDay(completedIso: string, day: string, cutoff: string): boolean {
  return completedIso.slice(0, 10) === day && completedIso <= cutoff
}

function eisCompletedInPeriod(completedIso: string, from: string, to: string, cutoff: string): boolean {
  const d = completedIso.slice(0, 10)
  return d >= from && d <= to && completedIso <= cutoff
}

function eisAvgHours(samples: number[]): number | null {
  if (samples.length === 0) return null
  return Math.round((samples.reduce((s, v) => s + v, 0) / samples.length) * 10) / 10
}

function eisCompliancePct(within: number, total: number): number | null {
  if (total <= 0) return null
  return Math.round((within / total) * 100)
}

function formatEisTatHours(h: number | null): string {
  if (h == null) return '—'
  return `${h} h`
}

function formatEisPct(p: number | null): string {
  if (p == null) return '—'
  return `${p}%`
}

function surveyCompletedAt(card: RepairCard): string {
  const verified = String(card.bodyshop_survey_manager_verified_at ?? '').trim()
  if (verified) return verified
  if (card.bodyshop_survey_manager_verify_status === 'verified') {
    const surveyDate = String(card.survey_date ?? '').trim()
    if (surveyDate) return surveyDate.length <= 10 ? `${surveyDate}T18:00:00+05:30` : surveyDate
  }
  return ''
}

function intimationCompletedAt(card: RepairCard): string {
  const claim = String(card.claim_intimation_no ?? '').trim()
  if (!claim) return ''
  return String(card.survay_info_at ?? '').trim()
}

export function computeEisStageMatrix(ds: AccidentalDashboardDataset, f: DashboardFilters) {
  const { from, to, cutoff } = periodRange(f)
  const day = todayIstInRange(f)

  let estToday = 0
  let intToday = 0
  let surToday = 0
  let estMtd = 0
  let intMtd = 0
  let surMtd = 0
  const intTats: number[] = []
  const surTats: number[] = []
  let intCompliant = 0
  let surCompliant = 0

  for (const card of filteredRepairCards(ds, f)) {
    const isCash = card.customer_type === 'cash' || card.customer_type === 'foc'

    const estAt = String(card.estimation_at ?? '').trim()
    if (estAt) {
      if (eisCompletedOnDay(estAt, day, cutoff)) estToday += 1
      if (eisCompletedInPeriod(estAt, from, to, cutoff)) estMtd += 1
    }

    if (!isCash) {
      const intAt = intimationCompletedAt(card)
      const intStart = String(card.estimation_at ?? '').trim()
      if (intAt && intStart) {
        const tat = eisHoursBetween(intStart, intAt)
        if (eisCompletedOnDay(intAt, day, cutoff)) intToday += 1
        if (eisCompletedInPeriod(intAt, from, to, cutoff)) {
          intMtd += 1
          intTats.push(tat)
          if (tat <= EIS_TAT_TARGETS_H.intimation) intCompliant += 1
        }
      }
    }

    const surAt = surveyCompletedAt(card)
    const surStart = String(card.survay_info_at ?? '').trim() || intimationCompletedAt(card)
    if (surAt && surStart) {
      const tat = eisHoursBetween(surStart, surAt)
      if (eisCompletedOnDay(surAt, day, cutoff)) surToday += 1
      if (eisCompletedInPeriod(surAt, from, to, cutoff)) {
        surMtd += 1
        surTats.push(tat)
        if (tat <= EIS_TAT_TARGETS_H.survey) surCompliant += 1
      }
    }
  }

  return {
    todayCompleted: [estToday, intToday, surToday] as const,
    mtdCompleted: [estMtd, intMtd, surMtd] as const,
    totalPending: [
      pendingCardsWithStage(ds, 6, f),
      pendingCardsWithStage(ds, 8, f),
      pendingCardsWithStage(ds, 9, f),
    ] as const,
    actualAvgTat: [
      '—',
      formatEisTatHours(eisAvgHours(intTats)),
      formatEisTatHours(eisAvgHours(surTats)),
    ] as const,
    tatCompliance: [
      '—',
      formatEisPct(eisCompliancePct(intCompliant, intMtd)),
      formatEisPct(eisCompliancePct(surCompliant, surMtd)),
    ] as const,
  }
}