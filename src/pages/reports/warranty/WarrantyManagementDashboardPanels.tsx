import type { PartConByManagementCategory } from '../../../lib/warranty/partConDashboard'
import {
  computeCategorySummary,
  computeJcCategoryMatrix,
  computeLossExposure,
  computeManagementOverview,
  computeMonthlyMatrixFromClaims,
  formatInr,
  MANAGEMENT_CATEGORIES,
  remarkRows,
  toManagementCategory,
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
  partCon,
  partConRowCount,
  pdiMetrics,
  pdiOpenOver5Days,
  cancelledExcluded,
  uniqueJobCards,
  onDrill,
  onPdiTab,
  onExportCategory,
}: {
  claims: WarrantyDashboardClaim[]
  partCon: PartConByManagementCategory | undefined
  partConRowCount: number
  pdiMetrics: PdiOpenJobCardMetrics
  pdiOpenOver5Days: number
  cancelledExcluded: number
  uniqueJobCards: number
  onDrill: (d: DashboardDrillFilter) => void
  onPdiTab: () => void
  onExportCategory: () => void
}) {
  const overview = computeManagementOverview(claims)
  const rows = computeCategorySummary(claims, partCon)
  const loss = computeLossExposure(claims)

  return (
    <>
      <section className="wty-dash-kpis wty-dash-kpis--overview" aria-label="Warranty summary KPIs">
        <div className="wty-dash-kpi">
          <ClickNum value={overview.totalClaims} onClick={() => onDrill({ metric: 'total_claims' })} />
          <div className="wty-dash-kpi__lab">Total claims</div>
          <span className="wty-dash-kpi__sub">
            {uniqueJobCards} unique JCs · {cancelledExcluded} cancelled claim rows excluded
          </span>
        </div>
        <div className="wty-dash-kpi wty-dash-kpi--warn">
          <ClickNum value={overview.submittedCount} onClick={() => onDrill({ metric: 'submitted_claims' })} />
          <div className="wty-dash-kpi__lab">Submitted pipeline</div>
        </div>
        <div className="wty-dash-kpi wty-dash-kpi--warn">
          <ClickNum
            value={overview.openCount}
            onClick={() => onDrill({ managementStatusBucket: 'open' })}
          />
          <div className="wty-dash-kpi__lab">Open claims</div>
        </div>
        <div className="wty-dash-kpi wty-dash-kpi--ok">
          <ClickNum
            value={overview.settledCount}
            onClick={() => onDrill({ managementStatusBucket: 'settled' })}
          />
          <div className="wty-dash-kpi__lab">Settled claims</div>
          <span className="wty-dash-kpi__sub">{formatInr(overview.settledAmount)} settled amount</span>
        </div>
        <div className="wty-dash-kpi">
          <ClickNum
            value={overview.partialRecoveryCount}
            onClick={() => onDrill({ metric: 'partial_recovery' })}
          />
          <div className="wty-dash-kpi__lab">Partial recovery</div>
          <span className="wty-dash-kpi__sub">{formatInr(overview.partialRecoveryAmount)} exposure</span>
        </div>
        <button type="button" className="wty-dash-kpi wty-dash-kpi--warn" onClick={onPdiTab}>
          <ClickNum value={pdiMetrics.outstanding} />
          <div className="wty-dash-kpi__lab">PDI open job cards</div>
          <span className="wty-dash-kpi__sub">{pdiOpenOver5Days} open &gt;5 days</span>
        </button>
        <div className="wty-dash-kpi">
          <ClickNum value={formatInr(loss)} onClick={() => onDrill({ claimType: 'ALL_OPEN' })} />
          <div className="wty-dash-kpi__lab">Loss / exposure (est.)</div>
          <span className="wty-dash-kpi__sub">PART CON import rows: {partConRowCount}</span>
        </div>
      </section>

      <section className="wty-dash-card">
        <div className="wty-dash-card__head">
          <h2>Category-wise summary</h2>
          <button type="button" className="btn btn--sm" onClick={onExportCategory}>
            Export Excel
          </button>
        </div>
        <p className="wty-dash-muted">
          Includes AMC. Settled = reporting status settled; partial recovery = posted settlement below claimed on open claims.
        </p>
        <div className="tbl-wrap wty-dash-table-scroll">
          <table className="tbl wty-dash-table wty-dash-table--dense">
            <thead>
              <tr>
                <th>Category</th>
                <th className="num">PART CON JCs</th>
                <th className="num">PART CON ₹</th>
                <th className="num">Single-claim JCs</th>
                <th className="num">Multi-claim JCs</th>
                <th className="num">Total claims</th>
                <th className="num">Submitted</th>
                <th className="num">Open</th>
                <th className="num">Settled</th>
                <th className="num">Partial rec.</th>
                <th className="num">Rejected</th>
                <th className="num">Total settled ₹</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.category}>
                  <td>
                    <strong>{r.category}</strong>
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.partConJcs || '—'}
                      onClick={
                        r.partConJcs
                          ? () =>
                              onDrill(
                                drillForCategory(r.category, {
                                  metric: 'part_con_jcs',
                                  partConJobCards: partCon?.[r.category]?.jcDrill.map((x) => x.jc) ?? [],
                                }),
                              )
                          : undefined
                      }
                    />
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.partConValue ? formatInr(r.partConValue, false) : '—'}
                      onClick={
                        r.partConValue
                          ? () =>
                              onDrill(
                                drillForCategory(r.category, {
                                  metric: 'part_con_jcs',
                                  partConJobCards: partCon?.[r.category]?.jcDrill.map((x) => x.jc) ?? [],
                                }),
                              )
                          : undefined
                      }
                    />
                  </td>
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
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.openCount}
                      onClick={() => onDrill(drillForCategory(r.category, { managementStatusBucket: 'open' }))}
                    />
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.settledCount}
                      onClick={() => onDrill(drillForCategory(r.category, { managementStatusBucket: 'settled' }))}
                    />
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.partialRecoveryCount}
                      onClick={() => onDrill(drillForCategory(r.category, { metric: 'partial_recovery' }))}
                    />
                  </td>
                  <td className="num">
                    <ClickNum
                      value={r.rejectedCount}
                      onClick={() => onDrill(drillForCategory(r.category, { managementStatusBucket: 'rejected' }))}
                    />
                  </td>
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
  onExport,
}: {
  claims: WarrantyDashboardClaim[]
  onDrill: (d: DashboardDrillFilter) => void
  onExport: () => void
}) {
  const rows = remarkRows(claims)
  return (
    <section className="wty-dash-card">
      <div className="wty-dash-card__head">
        <h2>Remarks / VCM comments</h2>
        <button type="button" className="btn btn--sm" onClick={onExport}>
          Export Excel
        </button>
      </div>
      <p className="wty-dash-muted">{rows.length} rows in scope</p>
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
                    onClick={() =>
                      onDrill({
                        managementCategory: toManagementCategory(claim),
                        claimType: claim.dashboardType as DashboardDrillFilter['claimType'],
                      })
                    }
                  >
                    {claim.jobCardNumber}
                  </button>
                  <div className="wty-dash-muted">{claim.claimNumber}</div>
                </td>
                <td>{toManagementCategory(claim)}</td>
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

export function WarrantyMatrixPanel({
  claims,
  onDrill,
  onExport,
}: {
  claims: WarrantyDashboardClaim[]
  onDrill: (d: DashboardDrillFilter) => void
  onExport: () => void
}) {
  const matrix = computeJcCategoryMatrix(claims)
  return (
    <section className="wty-dash-card">
      <div className="wty-dash-card__head">
        <h2>Job card × category matrix ({matrix.length} job cards)</h2>
        <button type="button" className="btn btn--sm" onClick={onExport}>
          Export Excel
        </button>
      </div>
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
                <td>
                  <button type="button" className="wty-dash-linknum wty-dash-mono" onClick={() => onDrill({ jobCard: row.jobCard })}>
                    {row.jobCard}
                  </button>
                </td>
                <td>{row.branch}</td>
                <td className="num">{row.totalClaims}</td>
                {MANAGEMENT_CATEGORIES.map((cat) => {
                  const cell = row.byCategory[cat]
                  if (!cell) return <td key={cat} className="num wty-dash-muted">—</td>
                  return (
                    <td key={cat} className="num">
                      <ClickNum
                        value={cell.count}
                        onClick={() => onDrill({ managementCategory: cat, jobCard: row.jobCard })}
                      />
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

export function WarrantyMonthlyPanel({
  claims,
  months,
  onExport,
}: {
  claims: WarrantyDashboardClaim[]
  months: string[]
  onExport: () => void
}) {
  const monthly = computeMonthlyMatrixFromClaims(claims, months)
  return (
    <section className="wty-dash-card">
      <div className="wty-dash-card__head">
        <h2>Monthly category matrix ({months[0] ?? '—'} – {months[months.length - 1] ?? '—'})</h2>
        <button type="button" className="btn btn--sm" onClick={onExport}>
          Export Excel
        </button>
      </div>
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