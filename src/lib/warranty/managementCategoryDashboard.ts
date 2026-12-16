/**
 * Management warranty dashboard — category summary, matrix, monthly on dashboardModel claims.
 */
import {
  applyDrillFilter,
  formatInr,
  formatInrFull,
  isCancelledClaimRow,
  normalizeDmsNumber,
  ROLLUP_CLAIM_TYPES,
  rollupClaims,
  type DashboardClaimType,
  type DashboardDrillFilter,
  type WarrantyDashboardClaim,
} from './dashboardModel'
import type { PartConByManagementCategory } from './partConDashboard'

export const MANAGEMENT_CATEGORIES = [
  'PDI',
  'FSB',
  'Warranty',
  'Rusting',
  'Updation',
  'Goodwill',
  'AMC',
  'Loaner',
  'Other',
] as const

export type ManagementCategory = (typeof MANAGEMENT_CATEGORIES)[number]

function norm(s: string): string {
  return s.trim().toLowerCase()
}

export function normalizeJobCardId(raw: string): string {
  return normalizeDmsNumber(raw)
}

export function toManagementCategory(c: WarrantyDashboardClaim): ManagementCategory {
  switch (c.dashboardType) {
    case 'AMC':
      return 'AMC'
    case 'GOODWILL':
      return 'Goodwill'
    case 'UPDATION':
      return 'Updation'
    case 'LOANER':
      return 'Loaner'
    case 'RUSTING CLAIM':
      return 'Rusting'
    case 'PDI':
      return 'PDI'
    case 'FSB':
      return 'FSB'
    case 'WARRANTY':
    case 'EXTENDED WARRANTY':
      return 'Warranty'
    case 'TYRE':
    case 'BATTERY':
      return 'Other'
    default:
      return 'Other'
  }
}

/** Claims eligible for management category rollups (includes AMC; excludes UNMAPPED only). */
export function managementRollupClaims(claims: WarrantyDashboardClaim[]): WarrantyDashboardClaim[] {
  const eligible = claims.filter(
    (c) =>
      c.dashboardType !== 'UNMAPPED' &&
      (c.dashboardType === 'AMC' || ROLLUP_CLAIM_TYPES.includes(c.dashboardType as DashboardClaimType)),
  )
  const fsb = eligible.filter((c) => c.dashboardType === 'FSB')
  const other = eligible.filter((c) => c.dashboardType !== 'FSB')
  return [...rollupClaims(fsb), ...other]
}

export function isSubmittedPipeline(rawStatus: string): boolean {
  const s = norm(rawStatus)
  if (isCancelledClaimRow({ rawStatus })) return false
  if (s.includes('reject') || s.includes('not validated')) return false
  return (
    s.includes('submit') ||
    s.includes('sop') ||
    s.includes('under change') ||
    (s.includes('ready') && s.includes('vcm')) ||
    s.includes('re-ready')
  )
}

export function managementStatusBucket(
  c: WarrantyDashboardClaim,
): 'submitted' | 'open' | 'settled' | 'rejected' | 'partial_recovery' {
  if (c.reportingStatus === 'rejected' || isCancelledClaimRow(c)) return 'rejected'
  if (c.reportingStatus === 'settled') return 'settled'
  if (c.settledAmount > 0 && c.claimedAmount > c.settledAmount && c.isOpen) return 'partial_recovery'
  if (isSubmittedPipeline(c.rawStatus)) return 'submitted'
  if (c.isOpen) return 'open'
  if (c.settledAmount > 0) return 'partial_recovery'
  return 'open'
}

export interface CategorySummaryRow {
  category: ManagementCategory
  partConJcs: number
  partConValue: number
  singleClaimJcs: number
  multiClaimJcs: number
  totalClaims: number
  submittedCount: number
  submittedValue: number
  openCount: number
  openValue: number
  settledCount: number
  settledValue: number
  rejectedCount: number
  rejectedValue: number
  partialRecoveryCount: number
  partialRecoveryValue: number
  partsSettled: number
  labourSettled: number
  totalSettled: number
}

export interface JcCategoryMatrixRow {
  jobCard: string
  branch: string
  totalClaims: number
  byCategory: Partial<Record<ManagementCategory, { count: number; amount: number }>>
}

export interface ManagementOverviewMetrics {
  totalClaims: number
  uniqueJobCards: number
  submittedCount: number
  openCount: number
  settledCount: number
  rejectedCount: number
  partialRecoveryCount: number
  claimedAmount: number
  settledAmount: number
  partialRecoveryAmount: number
}

function claimsForCategory(rollup: WarrantyDashboardClaim[], cat: ManagementCategory) {
  return rollup.filter((c) => toManagementCategory(c) === cat)
}

export function computeManagementOverview(claims: WarrantyDashboardClaim[]): ManagementOverviewMetrics {
  const rollup = managementRollupClaims(claims)
  const jcs = new Set<string>()
  let partialRecoveryCount = 0
  let partialRecoveryAmount = 0
  let submittedCount = 0
  let openCount = 0
  let settledCount = 0
  let rejectedCount = 0
  for (const c of rollup) {
    const jc = normalizeJobCardId(c.jobCardNumber)
    if (jc) jcs.add(jc)
    const bucket = managementStatusBucket(c)
    if (bucket === 'submitted') submittedCount += 1
    else if (bucket === 'open') openCount += 1
    else if (bucket === 'settled') settledCount += 1
    else if (bucket === 'rejected') rejectedCount += 1
    else if (bucket === 'partial_recovery') {
      partialRecoveryCount += 1
      partialRecoveryAmount += Math.max(0, c.claimedAmount - c.settledAmount)
    }
  }
  return {
    totalClaims: rollup.length,
    uniqueJobCards: jcs.size,
    submittedCount,
    openCount,
    settledCount,
    rejectedCount,
    partialRecoveryCount,
    claimedAmount: rollup.reduce((a, c) => a + c.claimedAmount, 0),
    settledAmount: rollup.reduce((a, c) => a + c.settledAmount, 0),
    partialRecoveryAmount,
  }
}

export function computeCategorySummary(
  claims: WarrantyDashboardClaim[],
  partCon?: PartConByManagementCategory,
): CategorySummaryRow[] {
  const rollup = managementRollupClaims(claims)
  return MANAGEMENT_CATEGORIES.map((category) => {
    const catClaims = claimsForCategory(rollup, category)
    const claimsPerJc = new Map<string, Set<string>>()
    for (const c of catClaims) {
      const jc = normalizeJobCardId(c.jobCardNumber)
      if (!jc) continue
      if (!claimsPerJc.has(jc)) claimsPerJc.set(jc, new Set())
      claimsPerJc.get(jc)!.add(c.claimKey)
    }
    let singleClaimJcs = 0
    let multiClaimJcs = 0
    for (const keys of claimsPerJc.values()) {
      if (keys.size === 1) singleClaimJcs += 1
      if (keys.size > 1) multiClaimJcs += 1
    }
    const submitted = catClaims.filter((c) => managementStatusBucket(c) === 'submitted')
    const open = catClaims.filter((c) => managementStatusBucket(c) === 'open')
    const settled = catClaims.filter((c) => managementStatusBucket(c) === 'settled')
    const rejected = catClaims.filter((c) => managementStatusBucket(c) === 'rejected')
    const partial = catClaims.filter((c) => managementStatusBucket(c) === 'partial_recovery')
    const sum = (arr: WarrantyDashboardClaim[], f: keyof WarrantyDashboardClaim) =>
      arr.reduce((a, x) => a + (Number(x[f]) || 0), 0)

    const pc = partCon?.[category]

    return {
      category,
      partConJcs: pc?.partConJcs ?? 0,
      partConValue: pc?.partConValue ?? 0,
      singleClaimJcs,
      multiClaimJcs,
      totalClaims: catClaims.length,
      submittedCount: submitted.length,
      submittedValue: sum(submitted, 'claimedAmount'),
      openCount: open.length,
      openValue: sum(open, 'claimedAmount'),
      settledCount: settled.length,
      settledValue: sum(settled, 'settledAmount'),
      rejectedCount: rejected.length,
      rejectedValue: sum(rejected, 'claimedAmount'),
      partialRecoveryCount: partial.length,
      partialRecoveryValue: partial.reduce((a, c) => a + Math.max(0, c.claimedAmount - c.settledAmount), 0),
      partsSettled: sum(catClaims, 'partsSettled'),
      labourSettled: sum(catClaims, 'labourSettled'),
      totalSettled: sum(catClaims, 'settledAmount'),
    }
  })
}

export function reconcileCategorySummaryToOverview(
  rows: CategorySummaryRow[],
  overview: ManagementOverviewMetrics,
): { ok: boolean; deltas: Record<string, number> } {
  const sum = (f: keyof CategorySummaryRow) => rows.reduce((a, r) => a + (Number(r[f]) || 0), 0)
  const deltas = {
    totalClaims: sum('totalClaims') - overview.totalClaims,
    submittedCount: sum('submittedCount') - overview.submittedCount,
    openCount: sum('openCount') - overview.openCount,
    settledCount: sum('settledCount') - overview.settledCount,
    rejectedCount: sum('rejectedCount') - overview.rejectedCount,
    partialRecoveryCount: sum('partialRecoveryCount') - overview.partialRecoveryCount,
  }
  const ok = Object.values(deltas).every((d) => Math.abs(d) < 0.5)
  return { ok, deltas }
}

export function computeJcCategoryMatrix(claims: WarrantyDashboardClaim[]): JcCategoryMatrixRow[] {
  const rollup = managementRollupClaims(claims)
  const byJc = new Map<string, WarrantyDashboardClaim[]>()
  for (const c of rollup) {
    const jc = normalizeJobCardId(c.jobCardNumber)
    if (!jc) continue
    if (!byJc.has(jc)) byJc.set(jc, [])
    byJc.get(jc)!.push(c)
  }
  return [...byJc.entries()]
    .map(([jobCard, list]) => {
      const byCategory: JcCategoryMatrixRow['byCategory'] = {}
      for (const c of list) {
        const cat = toManagementCategory(c)
        if (!byCategory[cat]) byCategory[cat] = { count: 0, amount: 0 }
        byCategory[cat]!.count += 1
        byCategory[cat]!.amount += c.claimedAmount
      }
      return {
        jobCard,
        branch: list[0]?.branch ?? '',
        totalClaims: list.length,
        byCategory,
      }
    })
    .sort((a, b) => b.totalClaims - a.totalClaims)
}

/** List YYYY-MM months covering inclusive calendar range; defaults to single month if range invalid. */
export function monthsInReportingRange(fromYmd: string | null, toYmd: string | null): string[] {
  if (!fromYmd && !toYmd) {
    const now = new Date()
    const y = now.getUTCFullYear()
    const m = String(now.getUTCMonth() + 1).padStart(2, '0')
    return [`${y}-${m}`]
  }
  const from = fromYmd ?? toYmd!
  const to = toYmd ?? fromYmd!
  const start = from <= to ? from : to
  const end = from <= to ? to : from
  const [sy, sm] = start.slice(0, 7).split('-').map(Number)
  const [ey, em] = end.slice(0, 7).split('-').map(Number)
  if (!sy || !sm || !ey || !em) return []
  const out: string[] = []
  let y = sy
  let m = sm
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
    if (out.length > 36) break
  }
  return out
}

export function computeMonthlyMatrixFromClaims(
  claims: WarrantyDashboardClaim[],
  months: string[],
): Array<{ month: string } & Record<ManagementCategory, { count: number; amount: number }>> {
  const rollup = managementRollupClaims(claims)
  return months.map((month) => {
    const row = { month } as { month: string } & Record<ManagementCategory, { count: number; amount: number }>
    for (const cat of MANAGEMENT_CATEGORIES) row[cat] = { count: 0, amount: 0 }
    for (const c of rollup) {
      const ymd = c.reportingPeriodYmd
      if (!ymd?.startsWith(month)) continue
      const cat = toManagementCategory(c)
      row[cat].count += 1
      row[cat].amount += c.claimedAmount
    }
    return row
  })
}

export function computeLossExposure(claims: WarrantyDashboardClaim[]): number {
  return managementRollupClaims(claims).reduce(
    (a, c) => a + (c.isOpen || c.reportingStatus === 'rejected' ? Math.max(0, c.claimedAmount - c.settledAmount) : 0),
    0,
  )
}

export function remarkRows(claims: WarrantyDashboardClaim[]) {
  return managementRollupClaims(claims)
    .filter((c) => c.reportingStatus === 'rejected' || (c.rejectionReason || '').trim().length > 0)
    .map((c) => ({
      claim: c,
      remark: (c.rejectionReason || c.rawStatus || '').trim() || '—',
    }))
}

export function applyManagementDrillFilter(
  claims: WarrantyDashboardClaim[],
  drill: DashboardDrillFilter | null,
): WarrantyDashboardClaim[] {
  let rows = applyDrillFilter(claims, drill)
  if (!drill) return rows
  if (drill.metric === 'total_claims' && !drill.managementCategory) {
    const keys = new Set(managementRollupClaims(claims).map((c) => c.claimKey))
    rows = rows.filter((c) => keys.has(c.claimKey))
  }
  if (drill.jobCard) {
    const jc = normalizeJobCardId(drill.jobCard)
    rows = rows.filter((c) => normalizeJobCardId(c.jobCardNumber) === jc)
  }
  if (drill.partConJobCards?.length) {
    const allowed = new Set(drill.partConJobCards.map((j) => normalizeJobCardId(j)))
    rows = rows.filter((c) => allowed.has(normalizeJobCardId(c.jobCardNumber)))
  }
  if (drill.managementCategory) {
    rows = rows.filter((c) => toManagementCategory(c) === drill.managementCategory)
  }
  if (drill.metric === 'submitted_claims') {
    rows = rows.filter((c) => managementStatusBucket(c) === 'submitted')
  }
  if (drill.metric === 'partial_recovery') {
    rows = rows.filter((c) => managementStatusBucket(c) === 'partial_recovery')
  }
  if (drill.managementStatusBucket) {
    rows = rows.filter((c) => managementStatusBucket(c) === drill.managementStatusBucket)
  }
  if (drill.jcClaimMode && drill.managementCategory) {
    const perJc = new Map<string, Set<string>>()
    for (const c of rows) {
      const jc = normalizeJobCardId(c.jobCardNumber)
      if (!jc) continue
      if (!perJc.has(jc)) perJc.set(jc, new Set())
      perJc.get(jc)!.add(c.claimKey)
    }
    const allowed = new Set<string>()
    for (const [jc, keys] of perJc) {
      if (drill.jcClaimMode === 'single' && keys.size === 1) allowed.add(jc)
      if (drill.jcClaimMode === 'multi' && keys.size > 1) allowed.add(jc)
    }
    rows = rows.filter((c) => allowed.has(normalizeJobCardId(c.jobCardNumber)))
  }
  return rows
}

export function uniqueJobCardCount(claims: WarrantyDashboardClaim[]): number {
  const s = new Set<string>()
  for (const c of managementRollupClaims(claims)) {
    const jc = normalizeJobCardId(c.jobCardNumber)
    if (jc) s.add(jc)
  }
  return s.size
}

export { formatInr, formatInrFull }