import { useCallback, useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { UNMAPPED_BRANCH, WARRANTY_REPORT_BRANCH_OPTIONS } from '../../../lib/branches'
import { getDateRangeInclusiveYmd, type BranchFilter, type DateRangeFilter } from '../../../lib/reportQueries'
import {
  applyDrillFilter,
  claimInBranchScope,
  claimMatchesPeriod,
  computeOverviewMetrics,
  computeTypeBreakdown,
  formatInr,
  formatInrFull,
  computeFsbReportingStats,
  invalidateWarrantyDashboardCache,
  loadWarrantyDashboardPayload,
  reconcileBreakdownToOverview,
  rollupClaims,
  computePdiOpenJobCardMetrics,
  pdiJobCardInBranchScope,
  warrantyDashboardScopeFromBranch,
  type DashboardClaimType,
  type PdiOpenJobCardMetrics,
  type DashboardDrillFilter,
  type ReportingStatus,
  type PdiOpenJobCardRow,
  type WarrantyDashboardClaim,
  type WarrantyDashboardPayload,
} from '../../../lib/warranty/dashboardModel'
import type { ReportViewProps } from '../types'

type DashTab =
  | 'overview'
  | 'branch'
  | 'register'
  | 'recovery'
  | 'pdi-jc'
  | 'issues'

function scopeFromBranch(branch: BranchFilter) {
  return warrantyDashboardScopeFromBranch(branch)
}

function statusLabel(s: ReportingStatus): string {
  const map: Record<ReportingStatus, string> = {
    in_review: 'In review',
    awaiting_info: 'Awaiting info',
    approved: 'Approved',
    settled: 'Settled',
    rejected: 'Rejected',
    unknown: 'Unknown',
  }
  return map[s] ?? s
}

function statusClass(s: ReportingStatus): string {
  if (s === 'settled') return 'wty-dash-status--settled'
  if (s === 'rejected') return 'wty-dash-status--rejected'
  if (s === 'approved') return 'wty-dash-status--approved'
  if (s === 'awaiting_info') return 'wty-dash-status--awaiting'
  if (s === 'in_review') return 'wty-dash-status--review'
  return 'wty-dash-status--muted'
}

function ClickNum({
  value,
  className,
  onClick,
  title,
}: {
  value: string | number
  className?: string
  onClick?: () => void
  title?: string
}) {
  if (!onClick) return <span className={className}>{value}</span>
  return (
    <button type="button" className={`wty-dash-linknum ${className ?? ''}`} onClick={onClick} title={title}>
      {value}
    </button>
  )
}

function periodLabel(dateFilter: DateRangeFilter, from: string | null, to: string | null): string {
  const basis = 'reporting period (FSB: service date only; other types: PCR/cmpl/veh)'
  if (dateFilter.preset === 'all-dates') return `All dates · no ${basis} filter`
  if (!from && !to) return 'All available imported data'
  const preset = dateFilter.preset
  if (preset === 'this-month') return `This month · ${basis} ${from ?? ''}–${to ?? ''}`
  if (preset === 'last-month') return `Last month · ${basis} ${from ?? ''}–${to ?? ''}`
  if (preset === 'this-financial-year') return `This financial year · ${basis} ${from ?? ''}–${to ?? ''}`
  if (preset === 'last-financial-year') return `Last financial year · ${basis} ${from ?? ''}–${to ?? ''}`
  if (preset === 'custom') return `Custom range · ${basis} ${from ?? ''}–${to ?? ''}`
  return `Period · ${basis} ${from ?? ''}–${to ?? ''}`
}

function vehicleFilterLabel(branch: BranchFilter, fuelType?: 'ALL' | 'PV' | 'EV'): string {
  const scoped = scopeFromBranch(branch)
  if (scoped.portal !== 'ALL') return scoped.portal
  if (fuelType && fuelType !== 'ALL') return fuelType
  return 'All vehicles'
}

function branchFilterLabel(branch: BranchFilter): string {
  const scoped = scopeFromBranch(branch)
  if (scoped.branch === 'ALL') return 'All branches'
  return scoped.branch
}

export default function WarrantyDashboardReport({
  branch,
  dateFilter,
  fuelType,
  resetGlobalFilters,
  globalFiltersSlot,
}: ReportViewProps) {
  const [payload, setPayload] = useState<WarrantyDashboardPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<DashTab>('overview')
  const [drill, setDrill] = useState<DashboardDrillFilter | null>(null)
  const [registerSearch, setRegisterSearch] = useState('')
  const [pdiSearch, setPdiSearch] = useState('')
  const [dateBasis, setDateBasis] = useState<'submitted_in_period' | 'outstanding_cutoff'>('submitted_in_period')

  const branchScope = useMemo(
    () => warrantyDashboardScopeFromBranch(branch, fuelType),
    [branch, fuelType],
  )

  const { from: periodFrom, to: periodTo } = useMemo(
    () => getDateRangeInclusiveYmd(dateFilter),
    [dateFilter],
  )

  const load = useCallback(async (bypassCache = false) => {
    setLoading(true)
    setError(null)
    try {
      const data = await loadWarrantyDashboardPayload(new Date(), { bypassCache })
      setPayload(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setPayload(null)
    } finally {
      setLoading(false)
    }
  }, [])

  const refreshData = useCallback(() => {
    invalidateWarrantyDashboardCache()
    void load(true)
  }, [load])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setDrill(null)
  }, [branch, dateFilter, fuelType, dateBasis])

  const scopedClaims = useMemo(() => {
    if (!payload) return []
    return payload.claims.filter((c) => {
      if (!claimInBranchScope(c, branchScope)) return false
      return claimMatchesPeriod(c, dateBasis, periodFrom, periodTo)
    })
  }, [payload, branchScope, dateBasis, periodFrom, periodTo])

  const drilledClaims = useMemo(() => applyDrillFilter(scopedClaims, drill), [scopedClaims, drill])

  const overview = useMemo(() => computeOverviewMetrics(scopedClaims), [scopedClaims])
  const breakdown = useMemo(() => computeTypeBreakdown(scopedClaims), [scopedClaims])
  const reconciliation = useMemo(
    () => reconcileBreakdownToOverview(breakdown, overview),
    [breakdown, overview],
  )

  const openRollup = useMemo(() => rollupClaims(scopedClaims).filter((c) => c.isOpen), [scopedClaims])

  const ageingBuckets = useMemo(() => {
    const buckets = { '0-7': 0, '8-15': 0, '16-30': 0, '31+': 0, unknown: 0 }
    for (const c of openRollup) {
      const k = c.ageingBucket === 'unknown' ? 'unknown' : c.ageingBucket
      buckets[k] += 1
    }
    return buckets
  }, [openRollup])

  const openByStatus = useMemo(() => {
    const m = { in_review: 0, awaiting_info: 0, approved: 0 }
    for (const c of openRollup) {
      if (c.reportingStatus === 'in_review') m.in_review += 1
      else if (c.reportingStatus === 'awaiting_info') m.awaiting_info += 1
      else if (c.reportingStatus === 'approved') m.approved += 1
    }
    return m
  }, [openRollup])

  const branchRows = useMemo(() => {
    const branches = [...WARRANTY_REPORT_BRANCH_OPTIONS, UNMAPPED_BRANCH] as string[]
    return branches.map((b) => {
      const rows = rollupClaims(scopedClaims).filter((c) => c.branch === b)
      const open = rows.filter((c) => c.isOpen)
      const settled = rows.filter((c) => c.reportingStatus === 'settled')
      const claimed = rows.reduce((s, c) => s + c.claimedAmount, 0)
      const settledAmt = rows.reduce((s, c) => s + c.settledAmount, 0)
      const labourClaimed = rows.reduce((s, c) => s + c.labourClaimed, 0)
      const labourSettled = rows.reduce((s, c) => s + c.labourSettled, 0)
      const pending30 = open.filter((c) => c.ageingDays > 30).length
      return {
        branch: b,
        total: rows.length,
        open: open.length,
        settled: settled.length,
        rejected: rows.filter((c) => c.reportingStatus === 'rejected').length,
        claimed,
        settledAmt,
        pendingRecovery: rows.reduce((s, c) => s + c.pendingRecovery, 0),
        labourClaimed,
        labourSettled,
        settlementRate: labourClaimed ? (labourSettled / labourClaimed) * 100 : 0,
        pending30,
      }
    })
  }, [scopedClaims])

  const registerRows = useMemo(() => {
    const q = registerSearch.trim().toLowerCase()
    let rows = drilledClaims
    if (q) {
      rows = rows.filter(
        (c) =>
          c.jobCardNumber.toLowerCase().includes(q) ||
          c.claimNumber.toLowerCase().includes(q) ||
          c.registration.toLowerCase().includes(q) ||
          c.model.toLowerCase().includes(q),
      )
    }
    return rows.sort((a, b) => (b.reportingPeriodYmd ?? '').localeCompare(a.reportingPeriodYmd ?? ''))
  }, [drilledClaims, registerSearch])

  const pdiOpenJobCards = useMemo(() => {
    const rows = payload?.pdiOpenJobCards ?? []
    return rows.filter((row) => pdiJobCardInBranchScope(row, branchScope))
  }, [payload?.pdiOpenJobCards, branchScope])

  const pdiMetrics: PdiOpenJobCardMetrics = useMemo(
    () => computePdiOpenJobCardMetrics(pdiOpenJobCards, periodFrom, periodTo),
    [pdiOpenJobCards, periodFrom, periodTo],
  )

  const pdiRegisterRows = useMemo(() => {
    const q = pdiSearch.trim().toLowerCase()
    if (!q) return pdiOpenJobCards
    return pdiOpenJobCards.filter(
      (p) =>
        p.jobCardNumber.toLowerCase().includes(q) ||
        p.registration.toLowerCase().includes(q) ||
        p.chassisNumber.toLowerCase().includes(q) ||
        p.model.toLowerCase().includes(q) ||
        p.assignedTo.toLowerCase().includes(q),
    )
  }, [pdiOpenJobCards, pdiSearch])

  const unknownPortalClaims = useMemo(
    () => scopedClaims.filter((c) => c.portal === 'UNKNOWN').length,
    [scopedClaims],
  )

  const settlementEvidenceGaps = useMemo(
    () => scopedClaims.filter((c) => c.settlementEvidenceMissing).length,
    [scopedClaims],
  )

  const recoverySummary = useMemo(() => {
    const rollup = rollupClaims(scopedClaims)
    return {
      pending: rollup.reduce((s, c) => s + c.pendingRecovery, 0),
      rejected: rollup.reduce((s, c) => s + c.rejectedAmount, 0),
      shortfall: rollup.reduce((s, c) => s + c.settlementShortfall, 0),
      unsettledApproved: rollup.filter((c) => c.reportingStatus === 'approved').reduce((s, c) => s + c.claimedAmount, 0),
    }
  }, [scopedClaims])

  const issues = useMemo(() => {
    if (!payload)
      return {
        unmapped: 0,
        amc: 0,
        dupJobCards: 0,
        missingReportingPeriod: 0,
        fsbStatsAll: null,
        tables: [] as WarrantyDashboardPayload['coverage'],
      }
    const unmapped = scopedClaims.filter((c) => c.dashboardType === 'UNMAPPED').length
    const amc = scopedClaims.filter((c) => c.dashboardType === 'AMC').length
    const missingReportingPeriod = scopedClaims.filter(
      (c) => c.dashboardType !== 'FSB' && !c.reportingPeriodYmd,
    ).length
    const fsbStatsAll = payload ? computeFsbReportingStats(payload.claims) : null
    const jcCounts = new Map<string, number>()
    for (const c of rollupClaims(scopedClaims)) {
      const k = `${c.branch}|${c.jobCardNumber}|${c.dashboardType}`
      jcCounts.set(k, (jcCounts.get(k) ?? 0) + 1)
    }
    let dupJobCards = 0
    for (const n of jcCounts.values()) if (n > 1) dupJobCards += n - 1
    return { unmapped, amc, dupJobCards, missingReportingPeriod, fsbStatsAll, tables: payload.coverage }
  }, [payload, scopedClaims])

  function openDrill(next: DashboardDrillFilter, goRegister = true) {
    setDrill(next)
    if (goRegister) setTab('register')
  }

  function exportPdiJobCards() {
    const data = pdiRegisterRows.map((p) => ({
      Branch: p.branch,
      Portal: p.portal,
      'Job card': p.jobCardNumber,
      Opened: p.openedYmd ?? '',
      Registration: p.registration,
      Chassis: p.chassisNumber,
      VIN_suffix: p.vinSuffix,
      Model: p.model,
      'Assigned to': p.assignedTo,
      'DMS status': p.dmsStatus,
      Age_days: p.ageingDays,
      'Submission status': p.submissionStatus,
      'Linked claim': p.linkedClaimKey ?? '',
      'Claim status': p.linkedClaimStatus ?? '',
      'Pending amount': p.pendingClaimAmount,
    }))
    const ws = XLSX.utils.json_to_sheet(data)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'PDI open JC')
    XLSX.writeFile(wb, `warranty-pdi-open-job-cards-${new Date().toISOString().slice(0, 10)}.xlsx`)
  }

  function exportRegister() {
    const data = registerRows.map((c) => ({
      Branch: c.branch,
      'Claim type': c.dashboardType,
      'Job card': c.jobCardNumber,
      'Claim #': c.claimNumber,
      Registration: c.registration,
      VIN_suffix: c.vinSuffix,
      Model: c.model,
      Status: statusLabel(c.reportingStatus),
      'Source claim status': c.rawStatus,
      'SR status': c.srStatus ?? '',
      'Reporting period': c.reportingPeriodYmd ?? '',
      'Service date (FSB)': c.serviceDateYmd ?? '',
      'Invoice date (info)': c.invoiceDateYmd ?? '',
      Claimed: c.claimedAmount,
      Settled: c.settledAmount,
      Parts: c.partsClaimed,
      Labour: c.labourClaimed,
      'Pending recovery': c.pendingRecovery,
      Source: c.sourceTable,
    }))
    const ws = XLSX.utils.json_to_sheet(data)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Claims')
    XLSX.writeFile(wb, `warranty-dashboard-claims-${new Date().toISOString().slice(0, 10)}.xlsx`)
  }

  const labourLess = overview.labourClaimed - overview.labourSettled
  const labourRate = overview.labourClaimed ? (overview.labourSettled / overview.labourClaimed) * 100 : 0
  const labourClaimedCoveragePct = payload
    ? (() => {
        const rollup = rollupClaims(scopedClaims)
        const withLabour = rollup.filter((c) => c.labourClaimed > 0).length
        return rollup.length ? (withLabour / rollup.length) * 100 : 0
      })()
    : 0
  const labourSettledExceedsClaimed = overview.labourSettled > overview.labourClaimed && overview.labourClaimed > 0

  const tabs: { id: DashTab; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'branch', label: 'Branch performance' },
    { id: 'register', label: 'Claim register' },
    { id: 'recovery', label: 'Recovery & settlements' },
    { id: 'pdi-jc', label: 'PDI open job cards' },
    { id: 'issues', label: 'Issues & data coverage' },
  ]

  return (
    <div className="wty-dash" data-report-id="warranty-dashboard">
      <header className="wty-dash-hero">
        <div className="wty-dash-hero__brand">TECHWHEELS SERVICE</div>
        <h1 className="wty-dash-hero__title">Warranty Dashboard</h1>
        <p className="wty-dash-hero__sub">Claims, ageing and settlements by claim type</p>
        <p className="wty-dash-hero__meta">
          LIVE IMPORTED DATA · Branch: <strong>{branchFilterLabel(branch)}</strong> · Vehicles:{' '}
          <strong>{vehicleFilterLabel(branch, fuelType)}</strong> · {periodLabel(dateFilter, periodFrom, periodTo)} ·
          Cut-off {payload?.loadedAt.toLocaleDateString('en-IN') ?? '—'}
          {loading && !payload ? <span className="wty-dash-warn"> · Loading imported sources…</span> : null}
          {!reconciliation.ok && payload && (
            <span className="wty-dash-warn"> · Breakdown reconciliation delta — see Issues tab</span>
          )}
        </p>
      </header>

      {globalFiltersSlot ? (
        <div className="wty-dash-global-filters" aria-label="Dashboard global filters">
          {globalFiltersSlot}
        </div>
      ) : null}

      {error ? (
        <div className="wty-dash-card wty-dash-card--alert">
          <p className="wty-dash-error">Failed to load warranty dashboard: {error}</p>
          <button type="button" className="btn btn--sm" onClick={() => refreshData()}>
            Retry
          </button>
        </div>
      ) : null}

      <div className="wty-dash-toolbar">
        <nav className="wty-dash-tabs" aria-label="Dashboard sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`wty-dash-tabs__btn ${tab === t.id ? 'is-active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="wty-dash-toolbar__filters">
          <label className="wty-dash-field">
            <span>Date basis</span>
            <select value={dateBasis} onChange={(e) => setDateBasis(e.target.value as typeof dateBasis)}>
              <option value="submitted_in_period">Reporting period in range</option>
              <option value="outstanding_cutoff">Open as of cut-off</option>
            </select>
          </label>
          {drill && (
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setDrill(null)}>
              Clear drill-down
            </button>
          )}
          <button type="button" className="btn btn--sm" onClick={() => refreshData()} disabled={loading}>
            Refresh data
          </button>
          {resetGlobalFilters ? (
            <button type="button" className="btn btn--sm btn--ghost" onClick={resetGlobalFilters}>
              Reset filters
            </button>
          ) : null}
        </div>
      </div>

      {loading && !payload ? <DashboardLoadingSkeleton /> : null}

      {tab === 'overview' && payload && (
        <>
          <section className="wty-dash-kpis wty-dash-kpis--overview" aria-label="Overview KPIs">
            <div className="wty-dash-kpi">
              <ClickNum
                value={overview.totalClaims}
                onClick={() => openDrill({ metric: 'total_claims' })}
              />
              <div className="wty-dash-kpi__lab">Total claims</div>
              <span className="wty-dash-kpi__sub">Across {breakdown.filter((r) => r.total > 0).length} claim types</span>
            </div>
            <div className="wty-dash-kpi wty-dash-kpi--warn">
              <ClickNum
                value={overview.openClaims}
                onClick={() => openDrill({ claimType: 'ALL_OPEN', reportingStatus: 'open' })}
              />
              <div className="wty-dash-kpi__lab">Open claims</div>
              <span className="wty-dash-kpi__sub">Approved, in review or awaiting info</span>
            </div>
            <div className="wty-dash-kpi wty-dash-kpi--ok">
              <ClickNum
                value={overview.settledClaims}
                onClick={() => openDrill({ reportingStatus: 'settled' })}
              />
              <div className="wty-dash-kpi__lab">Settled claims</div>
              <span className="wty-dash-kpi__sub">{overview.claimSettlementPct.toFixed(1)}% of all claims</span>
            </div>
            <div className="wty-dash-kpi">
              <ClickNum
                value={formatInr(overview.claimedAmount)}
                onClick={() => openDrill({ metric: 'claimed_amount' })}
              />
              <div className="wty-dash-kpi__lab">Claimed amount</div>
              <span className="wty-dash-kpi__sub">Across all claim statuses</span>
            </div>
            <div className="wty-dash-kpi wty-dash-kpi--ok">
              <ClickNum
                value={formatInr(overview.settledAmount)}
                onClick={() => openDrill({ reportingStatus: 'settled', metric: 'settled_amount' })}
              />
              <div className="wty-dash-kpi__lab">Settled amount</div>
              <span className="wty-dash-kpi__sub">{overview.financialSettlementPct.toFixed(1)}% of claimed value</span>
            </div>
            <button type="button" className="wty-dash-kpi wty-dash-kpi--warn" onClick={() => setTab('pdi-jc')}>
              <ClickNum value={pdiMetrics.outstanding} />
              <div className="wty-dash-kpi__lab">PDI open job cards</div>
              <span className="wty-dash-kpi__sub">
                {pdiMetrics.openedInPeriod} opened in period · avg {pdiMetrics.avgPendingDays.toFixed(1)} pending days
              </span>
            </button>
          </section>

          <section className="wty-dash-labour" aria-label="Labour claimed vs settled">
            <h2>Labour claimed vs settled</h2>
            <LabourGrid
              claimed={overview.labourClaimed}
              settled={overview.labourSettled}
              less={labourLess}
              rate={labourRate}
              onDrill={openDrill}
              excessNote={
                labourSettledExceedsClaimed
                  ? 'Settled labour exceeds recorded labour claimed on in-period rollup claims — often shared job-card settlement lines or missing labour split in workflow imports.'
                  : undefined
              }
              coverageNote={
                labourClaimedCoveragePct < 85
                  ? `Labour claimed amounts are present on ${labourClaimedCoveragePct.toFixed(0)}% of in-scope rollup claims; settlement rate may be unreliable where claimed labour is missing.`
                  : undefined
              }
            />
          </section>

          <section className="wty-dash-card">
            <div className="wty-dash-card__head">
              <h2>Claim type breakdown</h2>
              <p>Counts and amounts reconcile to overview KPIs (AMC and unmapped excluded from rollup).</p>
            </div>
            <div className="tbl-wrap">
              <table className="tbl wty-dash-table">
                <thead>
                  <tr>
                    <th>Claim type / coverage</th>
                    <th className="num">Total</th>
                    <th className="num">Settled</th>
                    <th className="num">Approved</th>
                    <th className="num">In review</th>
                    <th className="num">Awaiting info</th>
                    <th className="num">Rejected</th>
                    <th className="num">Claimed amount</th>
                    <th className="num">Settled amount</th>
                    <th className="num">Parts amount</th>
                    <th className="num">Labour claimed</th>
                    <th className="num">Labour settled</th>
                    <th className="num">Rejected claim amount</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.map((row) => (
                    <tr key={row.type}>
                      <td>
                        <span className="wty-dash-typecode">{row.code}</span> {row.type}
                      </td>
                      {(
                        [
                          ['total', row.total],
                          ['settled', row.settled],
                          ['approved', row.approved],
                          ['in_review', row.inReview],
                          ['awaiting_info', row.awaitingInfo],
                          ['rejected', row.rejected],
                        ] as const
                      ).map(([st, val]) => (
                        <td key={st} className="num">
                          <ClickNum
                            value={val}
                            onClick={() =>
                              openDrill({
                                claimType: row.type,
                                reportingStatus:
                                  st === 'total'
                                    ? undefined
                                    : st === 'in_review'
                                      ? 'in_review'
                                      : st === 'awaiting_info'
                                        ? 'awaiting_info'
                                        : (st as ReportingStatus),
                              })
                            }
                          />
                        </td>
                      ))}
                      <td className="num">
                        <ClickNum
                          value={formatInr(row.claimedAmount, false)}
                          onClick={() => openDrill({ claimType: row.type, metric: 'claimed_amount' })}
                        />
                      </td>
                      <td className="num wty-dash-amt--ok">
                        <ClickNum
                          value={formatInr(row.settledAmount, false)}
                          onClick={() => openDrill({ claimType: row.type, reportingStatus: 'settled' })}
                        />
                      </td>
                      <td className="num">
                        <ClickNum
                          value={formatInr(row.partsAmount, false)}
                          onClick={() => openDrill({ claimType: row.type })}
                        />
                      </td>
                      <td className="num">
                        <ClickNum
                          value={formatInr(row.labourClaimed, false)}
                          onClick={() => openDrill({ claimType: row.type, metric: 'labour_claimed' })}
                        />
                      </td>
                      <td className="num wty-dash-amt--ok">
                        <ClickNum
                          value={formatInr(row.labourSettled, false)}
                          onClick={() => openDrill({ claimType: row.type, metric: 'labour_settled' })}
                        />
                      </td>
                      <td className="num wty-dash-amt--rej">
                        <ClickNum
                          value={formatInr(row.rejectedAmount, false)}
                          onClick={() => openDrill({ claimType: row.type, reportingStatus: 'rejected' })}
                        />
                      </td>
                    </tr>
                  ))}
                  <tr className="wty-dash-total-row">
                    <td>
                      <strong>All claim types</strong>
                    </td>
                    <td className="num">
                      <strong>{overview.totalClaims}</strong>
                    </td>
                    <td className="num">{overview.settledClaims}</td>
                    <td className="num">{openByStatus.approved}</td>
                    <td className="num">{openByStatus.in_review}</td>
                    <td className="num">{openByStatus.awaiting_info}</td>
                    <td className="num">{overview.rejectedClaims}</td>
                    <td className="num">{formatInrFull(overview.claimedAmount)}</td>
                    <td className="num">{formatInrFull(overview.settledAmount)}</td>
                    <td className="num">—</td>
                    <td className="num">{formatInrFull(overview.labourClaimed)}</td>
                    <td className="num">{formatInrFull(overview.labourSettled)}</td>
                    <td className="num">{formatInrFull(overview.rejectedAmount)}</td>
                  </tr>
                  <tr>
                    <td colSpan={13}>
                      <button type="button" className="wty-dash-pdi-link" onClick={() => setTab('pdi-jc')}>
                        11 — PDI OPEN JOB CARD REPORT · OPEN REPORT →
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <div className="wty-dash-split">
            <section className="wty-dash-card">
              <h2>Open claim ageing</h2>
              <p className="wty-dash-muted">
                Days since lodged (PCR/cmpl/veh) · open claims only · FSB excluded — service date is not used for
                ageing
              </p>
              <div className="wty-dash-ageing">
                {(
                  [
                    ['0-7', ageingBuckets['0-7']],
                    ['8-15', ageingBuckets['8-15']],
                    ['16-30', ageingBuckets['16-30']],
                    ['31+', ageingBuckets['31+']],
                  ] as const
                ).map(([bucket, count]) => {
                  const max = Math.max(...Object.values(ageingBuckets), 1)
                  return (
                    <div key={bucket} className="wty-dash-ageing__row">
                      <span className="wty-dash-ageing__label">{bucket} days</span>
                      <div className="wty-dash-ageing__bar">
                        <AgeBar widthPct={(count / max) * 100} />
                      </div>
                      <ClickNum
                        value={count}
                        onClick={() =>
                          openDrill({
                            claimType: 'ALL_OPEN',
                            ageingBucket: bucket,
                          })
                        }
                      />
                    </div>
                  )
                })}
              </div>
            </section>
            <section className="wty-dash-card">
              <h2>Open claim status</h2>
              <div className="wty-dash-statusgrid">
                {(
                  [
                    ['in_review', openByStatus.in_review, 'Under technical or insurer review'],
                    ['awaiting_info', openByStatus.awaiting_info, 'Documents or evidence pending'],
                    ['approved', openByStatus.approved, 'Approved and awaiting settlement'],
                  ] as const
                ).map(([st, count, sub]) => (
                  <button
                    key={st}
                    type="button"
                    className="wty-dash-statusblock"
                    onClick={() => openDrill({ reportingStatus: st, claimType: 'ALL_OPEN' })}
                  >
                    <span className="wty-dash-statusblock__n">{count}</span>
                    <span className="wty-dash-statusblock__l">{statusLabel(st)}</span>
                    <span className="wty-dash-statusblock__s">{sub}</span>
                  </button>
                ))}
              </div>
            </section>
          </div>

          <section className="wty-dash-card">
            <div className="wty-dash-card__head">
              <h2>Claim register preview</h2>
              <button type="button" className="btn btn--sm" onClick={() => setTab('register')}>
                Open full register
              </button>
            </div>
            <RegisterTable rows={registerRows.slice(0, 8)} onRowClick={(c) => openDrill({ claimType: c.dashboardType as DashboardClaimType }, false)} />
          </section>

          <p className="wty-dash-footnote">
            Rejected claim amount is the claimed value of fully rejected claims. Claimed amount can include costs beyond
            parts and labour. Open ageing uses {payload?.loadedAt.toLocaleDateString('en-IN')} as the reference date.
            Settlement lines from claim settlement import are shown under Recovery &amp; settlements.
          </p>
        </>
      )}

      {tab === 'branch' && payload && (
        <section className="wty-dash-card">
          <h2>Branch performance</h2>
          <div className="tbl-wrap">
            <table className="tbl wty-dash-table">
              <thead>
                <tr>
                  <th>Branch</th>
                  <th className="num">Total</th>
                  <th className="num">Open</th>
                  <th className="num">Settled</th>
                  <th className="num">Rejected</th>
                  <th className="num">Claimed</th>
                  <th className="num">Settled amt</th>
                  <th className="num">Pending recovery</th>
                  <th className="num">Labour claimed</th>
                  <th className="num">Labour settled</th>
                  <th className="num">Labour rate</th>
                  <th className="num">&gt;30d open</th>
                </tr>
              </thead>
              <tbody>
                {branchRows.map((r) => (
                  <tr key={r.branch}>
                    <td>{r.branch}</td>
                    <td className="num">
                      <ClickNum value={r.total} onClick={() => openDrill({ branch: r.branch })} />
                    </td>
                    <td className="num">
                      <ClickNum value={r.open} onClick={() => openDrill({ branch: r.branch, claimType: 'ALL_OPEN' })} />
                    </td>
                    <td className="num">
                      <ClickNum value={r.settled} onClick={() => openDrill({ branch: r.branch, reportingStatus: 'settled' })} />
                    </td>
                    <td className="num">
                      <ClickNum value={r.rejected} onClick={() => openDrill({ branch: r.branch, reportingStatus: 'rejected' })} />
                    </td>
                    <td className="num">{formatInr(r.claimed)}</td>
                    <td className="num">{formatInr(r.settledAmt)}</td>
                    <td className="num">{formatInr(r.pendingRecovery)}</td>
                    <td className="num">{formatInr(r.labourClaimed)}</td>
                    <td className="num">{formatInr(r.labourSettled)}</td>
                    <td className="num">{r.settlementRate.toFixed(1)}%</td>
                    <td className="num">
                      <ClickNum
                        value={r.pending30}
                        onClick={() => openDrill({ branch: r.branch, claimType: 'ALL_OPEN', ageingBucket: '31+' })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'register' && payload && (
        <section className="wty-dash-card">
          <div className="wty-dash-card__head">
            <h2>Claim register</h2>
            <div className="wty-dash-register-actions">
              <input
                type="search"
                className="wty-dash-search"
                placeholder="Job card, claim #, registration, model"
                value={registerSearch}
                onChange={(e) => setRegisterSearch(e.target.value)}
              />
              <button type="button" className="btn btn--sm" onClick={exportRegister}>
                Export Excel
              </button>
            </div>
          </div>
          <p className="wty-dash-muted">{registerRows.length} claims · drill filters {drill ? 'active' : 'none'}</p>
          <RegisterTable rows={registerRows.slice(0, 500)} />
        </section>
      )}

      {tab === 'recovery' && payload && (
        <section className="wty-dash-card">
          <h2>Recovery &amp; settlements</h2>
          <div className="wty-dash-recovery-kpis">
            <button type="button" className="wty-dash-recovery-kpi" onClick={() => openDrill({ claimType: 'ALL_OPEN' })}>
              <span>Pending recoverable</span>
              <strong>{formatInr(recoverySummary.pending)}</strong>
            </button>
            <button
              type="button"
              className="wty-dash-recovery-kpi"
              onClick={() => openDrill({ reportingStatus: 'rejected' })}
            >
              <span>Rejected claim amount</span>
              <strong>{formatInr(recoverySummary.rejected)}</strong>
            </button>
            <button type="button" className="wty-dash-recovery-kpi" onClick={() => openDrill({ reportingStatus: 'settled' })}>
              <span>Final settlement shortfall (est.)</span>
              <strong>{formatInr(recoverySummary.shortfall)}</strong>
            </button>
            <button type="button" className="wty-dash-recovery-kpi" onClick={() => openDrill({ reportingStatus: 'approved' })}>
              <span>Approved awaiting settlement</span>
              <strong>{formatInr(recoverySummary.unsettledApproved)}</strong>
            </button>
          </div>
          <h3>Settlement lines (claim settlement import)</h3>
          <div className="tbl-wrap">
            <table className="tbl wty-dash-table">
              <thead>
                <tr>
                  <th>Branch</th>
                  <th>Job card</th>
                  <th>Posted</th>
                  <th className="num">Amount</th>
                  <th className="num">Labour</th>
                  <th>Job code</th>
                </tr>
              </thead>
              <tbody>
                {(payload?.settlements ?? [])
                  .filter((s) => claimInBranchScope({ branch: s.branch, portal: s.portal } as WarrantyDashboardClaim, branchScope))
                  .slice(0, 200)
                  .map((s) => (
                    <tr key={s.lineKey}>
                      <td>{s.branch}</td>
                      <td>{s.jobCardNumber || '—'}</td>
                      <td>{s.isPosted ? s.postingDocumentNumber : 'Pending'}</td>
                      <td className="num">{formatInr(s.settledAmount)}</td>
                      <td className="num">{formatInr(s.labourAmount + s.splLabourAmount)}</td>
                      <td>{s.jobCode || '—'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'pdi-jc' && payload && (
        <section className="wty-dash-card">
          <div className="wty-dash-card__head">
            <div>
              <h2>PDI open job card report</h2>
              <p className="wty-dash-muted">
                Operational open cards (not limited by reporting-period filter).{' '}
                <strong>{pdiMetrics.openedInPeriod}</strong> opened during selected period.
              </p>
            </div>
            <button type="button" className="btn btn--sm" onClick={exportPdiJobCards}>
              Export Excel
            </button>
          </div>
          <section className="wty-dash-kpis wty-dash-kpis--dense" aria-label="PDI open job card KPIs">
            {(
              [
                ['Outstanding', pdiMetrics.outstanding],
                ['Opened in period', pdiMetrics.openedInPeriod],
                ['Open today', pdiMetrics.openToday],
                ['Pending 1–3 days', pdiMetrics.pending1to3],
                ['Pending 4–7 days', pdiMetrics.pending4to7],
                ['Pending > 7 days', pdiMetrics.pendingOver7],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="wty-dash-kpi wty-dash-kpi--compact">
                <span className="wty-dash-kpi__n">{value}</span>
                <span className="wty-dash-kpi__lab">{label}</span>
              </div>
            ))}
          </section>
          {pdiMetrics.byBranchPortal.length > 0 && (
            <p className="wty-dash-muted">
              Branch split:{' '}
              {pdiMetrics.byBranchPortal.map((b) => `${b.branch} ${b.portal}: ${b.count}`).join(' · ')}
            </p>
          )}
          <label className="wty-dash-field wty-dash-field--search">
            <span>Search register</span>
            <input
              type="search"
              value={pdiSearch}
              onChange={(e) => setPdiSearch(e.target.value)}
              placeholder="Job card, registration, chassis, model, assignee…"
            />
          </label>
          <p className="wty-dash-muted">
            Source: DMS <code>open_job_cards</code> (<code>sr_type = PDI</code>, <code>closed_date_time</code> null) —
            populated from routine DMS/reception imports, not the warranty WC upload. PDI <em>claims</em> in the type
            breakdown come from SPL job code <code>980004</code> (synced from Claim-Settlement upload) and WC rows with
            claim category / PROWAC <code>PD</code> (none in production WC today).
          </p>
          <PdiJobCardTable
            rows={pdiRegisterRows}
            onOpenClaim={(row) => {
              if (!row.linkedClaimKey) return
              setDrill({ claimType: 'PDI' })
              setRegisterSearch(row.jobCardNumber)
              setTab('register')
            }}
          />
        </section>
      )}

      {tab === 'issues' && payload && (
        <section className="wty-dash-card">
          <h2>Issues &amp; data coverage</h2>
          <ul className="wty-dash-issues">
            <li>
              Unmapped part-WC rows (could not classify Tyre/Battery): <strong>{issues.unmapped}</strong>
            </li>
            <li>
              AMC claims (excluded from 10-type rollup): <strong>{issues.amc}</strong>
            </li>
            <li>
              Duplicate job-card/type combinations in rollup: <strong>{issues.dupJobCards}</strong>
            </li>
            <li>
              Missing reporting period (non-FSB): <strong>{issues.missingReportingPeriod}</strong>
            </li>
            <li>
              Unknown EV/PV portal (excluded from PV/EV filters): <strong>{unknownPortalClaims}</strong>
            </li>
            <li>
              Operational status settled without posted settlement line: <strong>{settlementEvidenceGaps}</strong>
            </li>
            {issues.fsbStatsAll && (
              <li>
                FSB service_date coverage (all imported rows): missing{' '}
                <strong>{issues.fsbStatsAll.missingServiceDate}</strong>, invalid{' '}
                <strong>{issues.fsbStatsAll.invalidServiceDate}</strong>, unique SR claims{' '}
                <strong>{issues.fsbStatsAll.uniqueBusinessClaims}</strong>, duplicate SR rows collapsed in rollup{' '}
                <strong>{issues.fsbStatsAll.duplicateSrRows}</strong>
              </li>
            )}
            {issues.fsbStatsAll && (
              <li data-testid="fsb-settlement-issues">
                FSB settlement report: FSB lines (service type 001–003){' '}
                <strong>{payload.fsbSettlementMatch.lines}</strong>, PDI lines (service type 004, counted under PDI){' '}
                <strong>{payload.fsbSettlementMatch.pdiLines}</strong> ({formatInrFull(payload.fsbSettlementMatch.pdiAmount)}; settled
                existing PDI claims <strong>{payload.fsbSettlementMatch.pdiLinkedToExistingClaims}</strong>, PDI claims from
                report <strong>{payload.fsbSettlementMatch.pdiClaimsFromReport}</strong>)
                {payload.fsbSettlementMatch.unknownServiceTypeLines > 0 && (
                  <>
                    , unknown service type <strong>{payload.fsbSettlementMatch.unknownServiceTypeLines}</strong> (
                    {formatInrFull(payload.fsbSettlementMatch.unknownServiceTypeAmount)})
                  </>
                )}
                , linked by job card
                (DMS JC → SR) <strong>{payload.fsbSettlementMatch.matchedByJobCard}</strong>, linked by FI document{' '}
                <strong>{payload.fsbSettlementMatch.matchedByDocument}</strong>, job cards not in DMS{' '}
                <strong>{payload.fsbSettlementMatch.jobCardsNotInDms}</strong>, not linked to an FSB claim{' '}
                <strong>{payload.fsbSettlementMatch.unmatched}</strong> (
                {formatInrFull(payload.fsbSettlementMatch.unmatchedAmount)}) · FSB claims settled from report{' '}
                <strong>{issues.fsbStatsAll.settledFromReport}</strong> · accepted but not yet settled{' '}
                <strong>{issues.fsbStatsAll.acceptedNotSettled}</strong>
              </li>
            )}
            <li>
              Breakdown vs overview reconciliation:{' '}
              <strong>{reconciliation.ok ? 'OK' : JSON.stringify(reconciliation.deltas)}</strong>
            </li>
          </ul>
          <h3>Source coverage (all warranty imports)</h3>
          <div className="tbl-wrap">
            <table className="tbl wty-dash-table">
              <thead>
                <tr>
                  <th>Table</th>
                  <th>Branch</th>
                  <th className="num">Rows</th>
                  <th>Latest import</th>
                  <th>Reporting period range</th>
                </tr>
              </thead>
              <tbody>
                {issues.tables.map((r) => (
                  <tr key={`${r.tableName}-${r.branch}`}>
                    <td>{r.tableName.replace('warranty_', '').replace('_data', '')}</td>
                    <td>{r.branch}</td>
                    <td className="num">{r.rowCount}</td>
                    <td>{r.latestImportAt ? new Date(r.latestImportAt).toLocaleString('en-IN') : '—'}</td>
                    <td>
                      {r.minLodgedYmd || '—'} – {r.maxLodgedYmd || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}

function AgeBar({ widthPct }: { widthPct: number }) {
  return <span className="wty-dash-ageing__fill" style={{ width: `${widthPct}%` }} />
}

function DashboardLoadingSkeleton() {
  return (
    <section className="wty-dash-kpis wty-dash-kpis--overview" aria-busy="true" aria-label="Loading KPIs">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="wty-dash-kpi wty-dash-kpi--skeleton">
          <span className="wty-dash-skel wty-dash-skel--lg" />
          <span className="wty-dash-skel wty-dash-skel--sm" />
        </div>
      ))}
    </section>
  )
}

function LabourGrid({
  claimed,
  settled,
  less,
  rate,
  onDrill,
  excessNote,
  coverageNote,
}: {
  claimed: number
  settled: number
  less: number
  rate: number
  onDrill: (d: DashboardDrillFilter) => void
  excessNote?: string
  coverageNote?: string
}) {
  return (
    <div className="wty-dash-labour__grid">
      <div>
        <span className="wty-dash-muted">Total labour claimed</span>
        <ClickNum value={formatInr(claimed)} onClick={() => onDrill({ metric: 'labour_claimed' })} />
      </div>
      <div>
        <span className="wty-dash-muted">Total labour settled</span>
        <ClickNum
          className="wty-dash-amt--ok"
          value={formatInr(settled)}
          onClick={() => onDrill({ metric: 'labour_settled', reportingStatus: 'settled' })}
        />
      </div>
      <div>
        <span className="wty-dash-muted">Claimed less settled</span>
        <ClickNum className="wty-dash-amt--warn" value={formatInr(less)} onClick={() => onDrill({ claimType: 'ALL_OPEN' })} />
      </div>
      <div className="wty-dash-labour__rate">
        <span>Labour settlement rate</span>
        <strong>{rate.toFixed(1)}%</strong>
        <LabourProgress pct={rate} />
        {excessNote ? <p className="wty-dash-muted wty-dash-labour__note">{excessNote}</p> : null}
        {coverageNote ? <p className="wty-dash-muted wty-dash-labour__note">{coverageNote}</p> : null}
      </div>
    </div>
  )
}

function LabourProgress({ pct }: { pct: number }) {
  return (
    <div className="wty-dash-progress">
      <span style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  )
}

function pdiSubmissionLabel(s: PdiOpenJobCardRow['submissionStatus']): string {
  const map: Record<PdiOpenJobCardRow['submissionStatus'], string> = {
    not_submitted: 'Not submitted',
    submitted_open: 'Submitted (open)',
    settled: 'Settled',
    spl_unposted: 'SPL PDI (unposted)',
  }
  return map[s]
}

function PdiJobCardTable({
  rows,
  onOpenClaim,
}: {
  rows: PdiOpenJobCardRow[]
  onOpenClaim?: (row: PdiOpenJobCardRow) => void
}) {
  return (
    <div className="tbl-wrap">
      <table className="tbl wty-dash-table wty-dash-register">
        <thead>
          <tr>
            <th>Branch</th>
            <th>Job card</th>
            <th>Opened</th>
            <th>Registration / chassis</th>
            <th>Model</th>
            <th>Assigned</th>
            <th>Status</th>
            <th className="num">Age (days)</th>
            <th>Submission</th>
            <th className="num">Pending amount</th>
            <th>Linked claim</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={11} className="wty-dash-muted">
                No open PDI job cards match filters.
              </td>
            </tr>
          )}
          {rows.map((row) => (
            <tr key={row.dmsKey}>
              <td>
                {row.branch} {row.portal}
              </td>
              <td>
                <span className="wty-dash-mono">{row.jobCardNumber}</span>
              </td>
              <td>{row.openedYmd ?? '—'}</td>
              <td>
                {row.registration || '—'}
                <div className="wty-dash-muted">{row.chassisNumber ? `…${row.vinSuffix}` : row.vinSuffix}</div>
              </td>
              <td>{row.model || '—'}</td>
              <td>{row.assignedTo || '—'}</td>
              <td>{row.dmsStatus}</td>
              <td className="num">{row.ageingDays}</td>
              <td>
                <span
                  className={`wty-dash-pill ${row.submissionStatus === 'not_submitted' ? 'wty-dash-status--awaiting' : row.submissionStatus === 'settled' ? 'wty-dash-status--settled' : 'wty-dash-status--review'}`}
                >
                  {pdiSubmissionLabel(row.submissionStatus)}
                </span>
              </td>
              <td className="num">{formatInr(row.pendingClaimAmount, false)}</td>
              <td>
                {row.linkedClaimKey ? (
                  <button type="button" className="wty-dash-linknum" onClick={() => onOpenClaim?.(row)}>
                    {row.linkedClaimStatus ?? 'View'}
                  </button>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RegisterTable({
  rows,
  onRowClick,
}: {
  rows: WarrantyDashboardClaim[]
  onRowClick?: (c: WarrantyDashboardClaim) => void
}) {
  return (
    <div className="tbl-wrap">
      <table className="tbl wty-dash-table wty-dash-register">
        <thead>
          <tr>
            <th>Claim / job card</th>
            <th>Type / reporting period</th>
            <th>Vehicle / VIN</th>
            <th className="num">Odometer</th>
            <th className="num">Claimed</th>
            <th>Status</th>
            <th className="num">Settled</th>
            <th className="num">Parts</th>
            <th className="num">Labour</th>
            <th className="num">Rejected</th>
            <th>Age / branch</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={11} className="wty-dash-muted">
                No claims match the current filters.
              </td>
            </tr>
          )}
          {rows.map((c) => (
            <tr key={c.claimKey} onClick={() => onRowClick?.(c)} style={onRowClick ? { cursor: 'pointer' } : undefined}>
              <td>
                <span className="wty-dash-mono">{c.jobCardNumber}</span>
                <div className="wty-dash-muted">{c.claimNumber}</div>
              </td>
              <td>
                {c.dashboardType}
                <div className="wty-dash-muted">
                  {c.dashboardType === 'FSB'
                    ? c.reportingPeriodYmd
                      ? `Service ${c.reportingPeriodYmd}`
                      : c.fsbServiceDateMissing
                        ? 'Missing service date'
                        : 'Invalid service date'
                    : (c.reportingPeriodYmd ?? '—')}
                </div>
                {c.dashboardType === 'FSB' && c.invoiceDateYmd ? (
                  <div className="wty-dash-muted" title="Informational only">
                    Inv. {c.invoiceDateYmd}
                  </div>
                ) : null}
              </td>
              <td>
                {c.model || '—'}
                <div className="wty-dash-muted">{c.vinSuffix}</div>
              </td>
              <td className="num">{c.odometer || '—'}</td>
              <td className="num">{formatInr(c.claimedAmount, false)}</td>
              <td>
                <span className={`wty-dash-pill ${statusClass(c.reportingStatus)}`}>{statusLabel(c.reportingStatus)}</span>
                {c.srStatus !== undefined ? (
                  <div className="wty-dash-muted" title="Claim Status · SR Status as in the PDI claim report">
                    {c.rawStatus || '—'} · SR {c.srStatus || '—'}
                  </div>
                ) : null}
              </td>
              <td className="num">{formatInr(c.settledAmount, false)}</td>
              <td className="num">{formatInr(c.partsClaimed, false)}</td>
              <td className="num">{formatInr(c.labourClaimed, false)}</td>
              <td className="num">{formatInr(c.rejectedAmount, false)}</td>
              <td>
                {c.ageingDays >= 0 ? `${c.ageingDays}d` : '—'} · {c.branch}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
