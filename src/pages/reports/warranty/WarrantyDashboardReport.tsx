import { useCallback, useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { getDateRangeInclusiveYmd, type BranchFilter, type DateRangeFilter } from '../../../lib/reportQueries'
import { applyManagementDrillFilter } from '../../../lib/warranty/managementCategoryDashboard'
import {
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
  type PdiOpenJobCardMetrics,
  type DashboardDrillFilter,
  type ReportingStatus,
  type PdiOpenJobCardRow,
  type WarrantyDashboardClaim,
  type WarrantyDashboardPayload,
} from '../../../lib/warranty/dashboardModel'
import {
  WarrantyMatrixPanel,
  WarrantyMonthlyPanel,
  WarrantyRemarksPanel,
  WarrantySummaryPanel,
} from './WarrantyManagementDashboardPanels'
import type { ReportViewProps } from '../types'

type DashTab = 'summary' | 'remarks' | 'matrix' | 'monthly' | 'register' | 'pdi-jc' | 'issues'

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
  const [tab, setTab] = useState<DashTab>('summary')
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

  const drilledClaims = useMemo(() => applyManagementDrillFilter(scopedClaims, drill), [scopedClaims, drill])

  const overview = useMemo(() => computeOverviewMetrics(scopedClaims), [scopedClaims])
  const breakdown = useMemo(() => computeTypeBreakdown(scopedClaims), [scopedClaims])
  const reconciliation = useMemo(
    () => reconcileBreakdownToOverview(breakdown, overview),
    [breakdown, overview],
  )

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

  const pdiOpenOver5Days = useMemo(
    () => pdiOpenJobCards.filter((p) => (p.openForDays ?? p.ageingDays) > 5).length,
    [pdiOpenJobCards],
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

  const tabs: { id: DashTab; label: string }[] = [
    { id: 'summary', label: 'Summary (category)' },
    { id: 'remarks', label: 'Remarks' },
    { id: 'matrix', label: 'JC matrix' },
    { id: 'monthly', label: 'Monthly' },
    { id: 'register', label: 'Claim register' },
    { id: 'pdi-jc', label: 'PDI open JCs' },
    { id: 'issues', label: 'Data coverage' },
  ]

  return (
    <div className="wty-dash" data-report-id="warranty-dashboard">
      <header className="wty-dash-hero">
        <div className="wty-dash-hero__brand">TECHWHEELS SERVICE</div>
        <h1 className="wty-dash-hero__title">Warranty Claim Dashboard</h1>
        <p className="wty-dash-hero__sub">Category-wise warranty claims · cancelled job cards excluded</p>
        <p className="wty-dash-hero__meta">
          LIVE IMPORTED DATA · Branch: <strong>{branchFilterLabel(branch)}</strong> · Vehicles:{' '}
          <strong>{vehicleFilterLabel(branch, fuelType)}</strong> · {periodLabel(dateFilter, periodFrom, periodTo)} ·
          Cut-off {payload?.loadedAt.toLocaleDateString('en-IN') ?? '—'}
          {payload && payload.cancelledClaimsExcluded > 0 ? (
            <>
              {' '}
              · <strong>{payload.cancelledClaimsExcluded}</strong> cancelled claims/JCs excluded (
              {payload.dmsCancelledJobCards} from DMS)
            </>
          ) : null}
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

      {tab === 'summary' && payload && (
        <WarrantySummaryPanel
          claims={scopedClaims}
          pdiMetrics={pdiMetrics}
          pdiOpenOver5Days={pdiOpenOver5Days}
          cancelledExcluded={payload.cancelledClaimsExcluded}
          dmsCancelledJcs={payload.dmsCancelledJobCards}
          onDrill={(d) => openDrill(d)}
          onPdiTab={() => setTab('pdi-jc')}
        />
      )}

      {tab === 'remarks' && payload && (
        <WarrantyRemarksPanel claims={scopedClaims} onDrill={(d) => openDrill(d)} />
      )}

      {tab === 'matrix' && payload && <WarrantyMatrixPanel claims={scopedClaims} />}

      {tab === 'monthly' && payload && <WarrantyMonthlyPanel claims={scopedClaims} />}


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
