import {
  computeCategorySummary,
  computeJcCategoryMatrix,
  computeLossExposure,
  computeMonthlyMatrixFromClaims,
  formatInr,
  MANAGEMENT_CATEGORIES,
  remarkRows,
  type ManagementCategory,
} from '../../../lib/warranty/managementCategoryDashboard'
import type { DashboardDrillFilter, PdiOpenJobCardMetrics, WarrantyDashboardClaim } from '../../../lib/warranty/dashboardModel'

function ClickNum({
  value,
  className,
  onClick,
}: {
  value: string | number
  className?: string
  onClick?: () => void
}) {
  if (!onClick) return <span className={className}>{value}</span>
  return (
    <button type="button" className={`wty-dash-linknum ${className ?? ''}`} onClick={onClick}>
      {value}
    </button>
  )
}

function drillForCategory(
  category: ManagementCategory,
  patch: Partial<DashboardDrillFilter> = {},
): DashboardDrillFilter {
  return { managementCategory: category, ...patch }
}

export function WarrantySummaryPanel({
  claims,
  pdiMetrics,
  pdiOpenOver5Days,
  cancelledExcluded,
  dmsCancelledJcs,
  onDrill,
  onPdiTab,
}: {
  claims: WarrantyDashboardClaim[]
  pdiMetrics: PdiOpenJobCardMetrics
  pdiOpenOver5Days: number
  cancelledExcluded: number
  dmsCancelledJcs: number
  onDrill: (d: DashboardDrillFilter) => void
  onPdiTab: () => void
}) {
  const rows = computeCategorySummary(claims)
  const loss = computeLossExposure(claims)
  const totals = rows.reduce(
    (a, r) => ({
      totalClaims: a.totalClaims + r.totalClaims,
      submittedCount: a.submittedCount + r.submittedCount,
      openCount: a.openCount + r.openCount,
      settledCount: a.settledCount + r.settledCount,
      totalSettled: a.totalSettled + r.totalSettled,
    }),
    { totalClaims: 0, submittedCount: 0, openCount: 0, settledCount: 0, totalSettled: 0 },
  )

  return (
    <>
      <section className="wty-dash-kpis wty-dash-kpis--overview" aria-label="Warranty summary KPIs">
        <div className="wty-dash-kpi">
          <ClickNum value={totals.totalClaims} onClick={() => onDrill({ metric: 'total_claims' })} />
          <div className="wty-dash-kpi__lab">कुल claims (rollup)</div>
          <span className="wty-dash-kpi__sub">Cancelled JC / claims excluded: {cancelledExcluded}</span>
        </div>
        <div className="wty-dash-kpi wty-dash-kpi--warn">
          <ClickNum
            value={totals.submittedCount}
            onClick={() => onDrill({ metric: 'submitted_claims' })}
          />
          <div className="wty-dash-kpi__lab">Submitted pipeline</div>
          <span className="wty-dash-kpi__sub">Submitted · Awaiting SOP · Ready for VCM</span>
        </div>
        <div className="wty-dash-kpi wty-dash-kpi--warn">
          <ClickNum value={totals.openCount} onClick={() => onDrill({ claimType: 'ALL_OPEN', reportingStatus: 'open' })} />
          <div className="wty-dash-kpi__lab">Open claims</div>
        </div>
        <div className="wty-dash-kpi wty-dash-kpi--ok">
          <ClickNum value={formatInr(totals.totalSettled)} onClick={() => onDrill({ reportingStatus: 'settled' })} />
          <div className="wty-dash-kpi__lab">Settled amount</div>
          <span className="wty-dash-kpi__sub">{totals.settledCount} settled claims</span>
        </div>
        <button type="button" className="wty-dash-kpi wty-dash-kpi--warn" onClick={onPdiTab}>
          <ClickNum value={pdiMetrics.outstanding} />
          <div className="wty-dash-kpi__lab">PDI open job cards</div>
          <span className="wty-dash-kpi__sub">{pdiOpenOver5Days} open &gt;5 days</span>
        </button>
        <div className="wty-dash-kpi">
          <ClickNum value={formatInr(loss)} onClick={() => onDrill({ claimType: 'ALL_OPEN' })} />
          <div className="wty-dash-kpi__lab">Loss / exposure (est.)</div>
          <span className="wty-dash-kpi__sub">DMS cancelled JCs tracked: {dmsCancelledJcs}</span>
        </div>
      </section>

      <section className="wty-dash-card">
        <div className="wty-dash-card__head">
          <h2>Category-wise summary (click counts for drill-down)</h2>
          <p className="wty-dash-muted">
            PDI, FSB, Warranty, Rusting, Updation, Goodwill, AMC, Loaner, Other · PART CON column pending import.
          </p>
        </div>
        <div className="tbl-wrap wty-dash-table-scroll">
          <table className="tbl wty-dash-table wty-dash-table--dense">
            <thead>
              <tr>
                <th>Category</th>
                <th className="num" title="PART CON billing — import pending">
                  PART CON JCs
                </th>
                <th className="num">Single-claim JCs</th>
                <th className="num">Multi-claim JCs</th>
                <th className="num">Total claims</th>
                <th className="num">Submitted</th>
                <th className="num">Open</th>
                <th className="num">Settled</th>
                <th className="num">Rejected</th>
                <th className="num">Parts settled</th>
                <th className="num">Labour settled</th>
                <th className="num">Total settled</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.category}>
                  <td>
                    <strong>{r.category}</strong>
                  </td>
                  <td className="num wty-dash-muted">—</td>
                  <td className="num">
                    <ClickNum
                      value={r.singleClaimJcs}
                      onClick={() => onDrill(drillForCategory(r.category, { jcClaimMode: 'single' }))}
                    />
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.multiClaimJcs}
                      onClick={() => onDrill(drillForCategory(r.category, { jcClaimMode: 'multi' }))}
                    />
                  </td>
                  <td className="num">
                    <ClickNum value={r.totalClaims} onClick={() => onDrill(drillForCategory(r.category))} />
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.submittedCount}
                      onClick={() => onDrill(drillForCategory(r.category, { metric: 'submitted_claims' }))}
                    />
                    <div className="wty-dash-muted">{formatInr(r.submittedValue)}</div>
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.openCount}
                      onClick={() => onDrill(drillForCategory(r.category, { claimType: 'ALL_OPEN', reportingStatus: 'open' }))}
                    />
                    <div className="wty-dash-muted">{formatInr(r.openValue)}</div>
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.settledCount}
                      onClick={() => onDrill(drillForCategory(r.category, { reportingStatus: 'settled' }))}
                    />
                    <div className="wty-dash-muted">{formatInr(r.settledValue)}</div>
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.rejectedCount}
                      onClick={() => onDrill(drillForCategory(r.category, { reportingStatus: 'rejected' }))}
                    />
                  </td>
                  <td className="num">{formatInr(r.partsSettled, false)}</td>
                  <td className="num">{formatInr(r.labourSettled, false)}</td>
                  <td className="num wty-dash-amt--ok">{formatInr(r.totalSettled, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}

export function WarrantyRemarksPanel({
  claims,
  onDrill,
}: {
  claims: WarrantyDashboardClaim[]
  onDrill: (d: DashboardDrillFilter) => void
}) {
  const rows = remarkRows(claims).slice(0, 500)
  return (
    <section className="wty-dash-card">
      <h2>Remarks / VCM comments (rejected &amp; commented)</h2>
      <div className="tbl-wrap">
        <table className="tbl wty-dash-table wty-dash-register">
          <thead>
            <tr>
              <th>Job card / claim</th>
              <th>Category</th>
              <th>Status</th>
              <th>Remark</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="wty-dash-muted">
                  No remarks in scope.
                </td>
              </tr>
            )}
            {rows.map(({ claim, remark }) => (
              <tr key={claim.claimKey}>
                <td>
                  <button
                    type="button"
                    className="wty-dash-linknum"
                    onClick={() => onDrill({ managementCategory: undefined, claimType: claim.dashboardType as DashboardDrillFilter['claimType'] })}
                  >
                    {claim.jobCardNumber}
                  </button>
                  <div className="wty-dash-muted">{claim.claimNumber}</div>
                </td>
                <td>{claim.dashboardType}</td>
                <td>{claim.rawStatus}</td>
                <td>{remark}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function WarrantyMatrixPanel({ claims }: { claims: WarrantyDashboardClaim[] }) {
  const matrix = computeJcCategoryMatrix(claims).slice(0, 300)
  return (
    <section className="wty-dash-card">
      <h2>Job card × category matrix (top {matrix.length} by claim count)</h2>
      <div className="tbl-wrap wty-dash-table-scroll">
        <table className="tbl wty-dash-table wty-dash-table--dense">
          <thead>
            <tr>
              <th>Job card</th>
              <th>Branch</th>
              <th className="num">Claims</th>
              {MANAGEMENT_CATEGORIES.map((c) => (
                <th key={c} className="num">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map((row) => (
              <tr key={row.jobCard}>
                <td className="wty-dash-mono">{row.jobCard}</td>
                <td>{row.branch}</td>
                <td className="num">{row.totalClaims}</td>
                {MANAGEMENT_CATEGORIES.map((cat) => {
                  const cell = row.byCategory[cat]
                  if (!cell) return <td key={cat} className="num wty-dash-muted">—</td>
                  return (
                    <td key={cat} className="num">
                      {cell.count}
                      <div className="wty-dash-muted">{formatInr(cell.amount)}</div>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function WarrantyMonthlyPanel({ claims }: { claims: WarrantyDashboardClaim[] }) {
  const monthly = computeMonthlyMatrixFromClaims(claims)
  return (
    <section className="wty-dash-card">
      <h2>Monthly category matrix (Jul–Dec, reporting period)</h2>
      <div className="tbl-wrap wty-dash-table-scroll">
        <table className="tbl wty-dash-table wty-dash-table--dense">
          <thead>
            <tr>
              <th>Month</th>
              {MANAGEMENT_CATEGORIES.map((c) => (
                <th key={c} className="num">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {monthly.map((row) => (
              <tr key={row.month}>
                <td>{row.month}</td>
                {MANAGEMENT_CATEGORIES.map((cat) => (
                  <td key={cat} className="num">
                    {row[cat].count}
                    <div className="wty-dash-muted">{formatInr(row[cat].amount)}</div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}