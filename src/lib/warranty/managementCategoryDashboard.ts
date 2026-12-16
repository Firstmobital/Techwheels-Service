/**
 * Management warranty dashboard (Hindi spec) — category summary, matrix, monthly on top of dashboardModel claims.
 */
import {
  applyDrillFilter,
  formatInr,
  formatInrFull,
  normalizeDmsNumber,
  rollupClaims,
  type DashboardDrillFilter,
  type WarrantyDashboardClaim,
} from './dashboardModel'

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
    default:
      return 'Other'
  }
}

export function isRawCancelled(status: string, srStatus?: string): boolean {
  return norm(status).includes('cancel') || norm(srStatus ?? '').includes('cancel')
}

/** Submitted pipeline: Submitted, Awaiting SOP, Ready/Re-ready for VCM */
export function isSubmittedPipeline(rawStatus: string): boolean {
  const s = norm(rawStatus)
  if (isRawCancelled(s)) return false
  if (norm(s).includes('reject')) return false
  return (
    s.includes('submit') ||
    s.includes('sop') ||
    s.includes('under change') ||
    (s.includes('ready') && s.includes('vcm')) ||
    s.includes('re-ready')
  )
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

const MONTHS_JUL_DEC = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'] as const

function claimsForCategory(rollup: WarrantyDashboardClaim[], cat: ManagementCategory) {
  return rollup.filter((c) => toManagementCategory(c) === cat)
}

export function computeCategorySummary(claims: WarrantyDashboardClaim[]): CategorySummaryRow[] {
  const rollup = rollupClaims(claims)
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
    const submitted = catClaims.filter((c) => isSubmittedPipeline(c.rawStatus))
    const open = catClaims.filter((c) => c.isOpen && !isSubmittedPipeline(c.rawStatus))
    const settled = catClaims.filter((c) => c.reportingStatus === 'settled' || c.settledAmount > 0)
    const rejected = catClaims.filter((c) => c.reportingStatus === 'rejected')
    const sum = (arr: WarrantyDashboardClaim[], f: keyof WarrantyDashboardClaim) =>
      arr.reduce((a, x) => a + (Number(x[f]) || 0), 0)

    return {
      category,
      partConJcs: 0,
      partConValue: 0,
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
      partsSettled: sum(catClaims, 'partsSettled'),
      labourSettled: sum(catClaims, 'labourSettled'),
      totalSettled: sum(catClaims, 'settledAmount'),
    }
  })
}

export function computeJcCategoryMatrix(claims: WarrantyDashboardClaim[]): JcCategoryMatrixRow[] {
  const rollup = rollupClaims(claims)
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

export function computeMonthlyMatrixFromClaims(claims: WarrantyDashboardClaim[]) {
  const rollup = rollupClaims(claims)
  return MONTHS_JUL_DEC.map((month) => {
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
  return rollupClaims(claims).reduce(
    (a, c) => a + (c.isOpen || c.reportingStatus === 'rejected' ? Math.max(0, c.claimedAmount - c.settledAmount) : 0),
    0,
  )
}

export function remarkRows(claims: WarrantyDashboardClaim[]) {
  return rollupClaims(claims)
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
  if (drill.managementCategory) {
    rows = rows.filter((c) => toManagementCategory(c) === drill.managementCategory)
  }
  if (drill.metric === 'submitted_claims') {
    rows = rows.filter((c) => isSubmittedPipeline(c.rawStatus))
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
  for (const c of rollupClaims(claims)) {
    const jc = normalizeJobCardId(c.jobCardNumber)
    if (jc) s.add(jc)
  }
  return s.size
}

export { formatInr, formatInrFull, MONTHS_JUL_DEC }