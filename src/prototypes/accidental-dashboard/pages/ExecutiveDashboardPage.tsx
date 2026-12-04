import { useCallback, useMemo, type CSSProperties, type ReactNode } from 'react'
import { useDashboard } from '../DashboardContext'
import {
  buildBillingMtdDrill,
  buildDentingOverdueDrill,
  buildFloorZoneDrill,
  buildInsuranceAgeingDrill,
  buildLiveWipDrill,
  buildLiveWipAgeBucketDrill,
  buildWipFloorAssignPendingDrill,
  buildProcessFlowDrill,
  buildFloorWorkLaneDrill,
  buildProcessPlaceholderDrill,
  countDentingOverdue,
} from '../drill'
import {
  computeEisStageMatrix,
  computeExecutiveKpis,
  computeExceptions,
  computeInsuranceAgeingBucketsGlobal,
  computeMtdTrend,
  computeProcessChevrons,
  computeSummaryRows,
  formatLakh,
} from '../data/aggregates'
import {
  countAssignFloorPending,
  floorWorkLaneCounts,
  floorZoneCountsLiveOnFloor,
  totalLiveOnFloor,
} from '../data/floorOpsMetrics'
import {
  EXEC_FLOOR_WORK_LANE_COLORS,
  EXEC_FLOOR_WORK_LANE_LABELS,
  EXEC_FLOOR_WORK_LANE_ORDER,
} from '../laneLabels'
import type { FloorWorkPipelineStageBucket } from '../../../lib/bodyshopFloorWork/pipelineStageFilter'
import type { AccidentalDashboardDataset } from '../data/datasetTypes'
import type { DrillDownPayload } from '../types'
import { DashboardKpiIcon } from '../components/DashboardKpiIcon'
import { getGroupForStage } from '../../../lib/api/bodyshopRepair'
import { dashboardLiveSnapshotFilters } from '../data/dashboardFilters'
import { computeLiveWipVehicleAgeBuckets } from '../data/liveWipAgeBuckets'
import { BODYSHOP_EXEC_WIP_FLOOR_ZONES, type FloorZone } from '../types'

type KpiIconId = 'inflow' | 'trend' | 'vehicle' | 'check' | 'delivery' | 'rupee' | 'person' | 'shield'

const KPI_META: { key: string; label: string; icon: KpiIconId; ic: string; tint: string; primary?: boolean }[] = [
  { key: 'in1', label: 'Inflow Today', icon: 'inflow', ic: 'teal', tint: 'blue' },
  { key: 'in2', label: 'Total Inflow', icon: 'trend', ic: 'teal', tint: 'blue' },
  { key: 'wip', label: 'Live WIP', icon: 'vehicle', ic: 'green', tint: 'green', primary: true },
  { key: 'del1', label: 'Delivery Today', icon: 'check', ic: 'green', tint: 'green' },
  { key: 'del2', label: 'Total Delivery', icon: 'delivery', ic: 'green', tint: 'green' },
  { key: 'bill', label: 'Total Billing', icon: 'rupee', ic: 'violet', tint: 'violet' },
  { key: 'cus', label: 'Customer O/s', icon: 'person', ic: 'amber', tint: 'amber' },
  { key: 'ins', label: 'Insurance O/s', icon: 'shield', ic: 'rose', tint: 'amber' },
]

export function ExecutiveDashboardPage() {
  const { filters, openDrill, reloadDataset, dataset, dataLoading, loadProgress } = useDashboard()
  const footerBillingLoading =
    !dataset.settlementBalancesLoaded
    && (dataLoading || loadProgress?.phase === 'recovery')
  const liveFilters = useMemo(() => dashboardLiveSnapshotFilters(filters), [filters.reportingDate])
  const kpis = useMemo(() => computeExecutiveKpis(dataset, filters), [dataset, filters])
  const onFloorTotal = useMemo(() => totalLiveOnFloor(dataset, filters), [dataset, filters])
  const assignFloorPending = useMemo(
    () => countAssignFloorPending(dataset, filters),
    [dataset, filters.reportingDate],
  )
  const floorWorkLanes = useMemo(() => floorWorkLaneCounts(dataset, filters), [dataset, filters])
  const floors = useMemo(() => floorZoneCountsLiveOnFloor(dataset, filters), [dataset, filters])
  const processChevron = useMemo(() => computeProcessChevrons(dataset, filters), [dataset, filters.reportingDate])
  const summaryRows = useMemo(() => computeSummaryRows(dataset, filters), [dataset, filters])
  const insuranceAgeing = useMemo(
    () => computeInsuranceAgeingBucketsGlobal(dataset, filters),
    [dataset, filters.reportingDate],
  )
  const trendMtdDays = useMemo(() => computeMtdTrend(dataset, filters), [dataset, filters])
  const dentingOverdue = useMemo(() => countDentingOverdue(dataset, filters), [dataset, filters])
  const exceptions = useMemo(() => computeExceptions(dataset, filters, dentingOverdue), [dataset, filters, dentingOverdue])
  const eisMatrix = useMemo(() => computeEisStageMatrix(dataset, filters), [dataset, filters])
  const liveWipAgeBuckets = useMemo(
    () => computeLiveWipVehicleAgeBuckets(dataset, filters),
    [dataset, filters.reportingDate],
  )
  const liveWipAgeTotal = useMemo(
    () => liveWipAgeBuckets.reduce((s, b) => s + b.count, 0),
    [liveWipAgeBuckets],
  )
  const floorWiseTotal = useMemo(
    () => BODYSHOP_EXEC_WIP_FLOOR_ZONES.reduce((sum, zone) => sum + (floors[zone] ?? 0), 0),
    [floors],
  )
  const floorDenom = Math.max(floorWiseTotal, 1)
  const onFloorDenom = Math.max(onFloorTotal, 1)
  const floorOrder: FloorZone[] = BODYSHOP_EXEC_WIP_FLOOR_ZONES

  const kpiValues: Record<string, string> = {
    in1: String(kpis.todayInflow),
    in2: String(kpis.mtdInflow),
    wip: String(kpis.physicalWip),
    del1: String(kpis.todayDelivery),
    del2: String(kpis.mtdDelivery),
    bill: formatLakh(kpis.mtdBillingInr),
    cus: kpis.customerOutstandingInr == null ? 'N/A' : formatLakh(kpis.customerOutstandingInr),
    ins: formatLakh(kpis.insuranceOutstandingInr),
  }

  const ensureFloorDrill = useCallback(
    async (panelCount: number, buildPayload: (ds: AccidentalDashboardDataset) => DrillDownPayload) => {
      let payload = buildPayload(dataset)
      if (panelCount > 0 && payload.rows.length === 0) {
        openDrill({
          title: payload.title,
          subtitle: payload.subtitle,
          unitLabel: 'Loading vehicles…',
          rows: [],
          columnSet: 'floor',
          emptyExplanation: 'Loading vehicle list from Bodyshop Floor…',
        })
        const fresh = await reloadDataset()
        payload = buildPayload(fresh)
      }
      openDrill(payload)
    },
    [dataset, openDrill, reloadDataset],
  )

  const openFloorZoneDrill = useCallback(
    (zone: FloorZone) => {
      const panelCount = floors[zone] ?? 0
      void ensureFloorDrill(panelCount, (ds) => buildFloorZoneDrill(ds, zone, filters))
    },
    [ensureFloorDrill, filters, floors],
  )

  const openFloorLaneDrill = useCallback(
    (lane: FloorWorkPipelineStageBucket) => {
      const panelCount = floorWorkLanes[lane] ?? 0
      void ensureFloorDrill(panelCount, (ds) => buildFloorWorkLaneDrill(ds, lane, filters))
    },
    [ensureFloorDrill, filters, floorWorkLanes],
  )

  function openKpi(key: string) {
    if (key === 'wip') openDrill(buildLiveWipDrill(dataset, liveFilters, 'physical'))
    else if (key === 'bill') openDrill(buildBillingMtdDrill(dataset, filters))
    else if (key === 'ins') openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', 'ALL', liveFilters))
    else if (key === 'in1') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Inflow', 'Today', kpis.todayInflow))
    else if (key === 'in2') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Inflow', 'Total', kpis.mtdInflow))
    else if (key === 'del1') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Delivery', 'Today', kpis.todayDelivery))
    else if (key === 'del2') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Delivery', 'Total', kpis.mtdDelivery))
    else openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Customer Payment', 'Outstanding', Number(summaryRows.customerPay[2][1]) || 0))
  }

  return (
    <div className="ad-exec">
      <div className="ad-exec__hero" aria-label="Executive overview">
      <section className="ad-kpi8">
        {KPI_META.map((m) => (
          <button
            key={m.key}
            type="button"
            className={`ad-kpi-card ad-kpi-card--tint-${m.tint}${m.primary ? ' ad-kpi-card--primary' : ''}`}
            onClick={() => openKpi(m.key)}
            aria-label={`${m.label} ${kpiValues[m.key]}`}
          >
            <div className="ad-kpi-card__row">
              <span className={`ad-kpi-ic ad-kpi-ic--${m.ic}`}>
                <DashboardKpiIcon id={m.icon} />
              </span>
              <div>
                <div className="ad-kpi-card__head">{m.label}</div>
                <div className="ad-kpi-card__val">{kpiValues[m.key]}</div>
              </div>
            </div>
          </button>
        ))}
      </section>

      <section className="ad-ribbon" aria-label="Process flow by stage">
        <div className="ad-ribbon__lead">
          <span className="ad-ribbon__lead-title">Stage queue</span>
          <span className="ad-ribbon__lead-sub">All scope · not affected by toolbar filters</span>
        </div>
        <div className="ad-ribbon__track" role="list">
          {processChevron.map((p) => {
            const hot = p.count > 0
            const group = getGroupForStage(p.stage)
            return (
              <button
                key={p.key}
                type="button"
                role="listitem"
                className={`ad-stage-tile${hot ? ' ad-stage-tile--hot' : ' ad-stage-tile--idle'}`}
                style={{ '--stage-accent': group.color } as CSSProperties}
                onClick={() => {
                  openDrill(
                    buildProcessFlowDrill(dataset, liveFilters, `Stage ${p.stage}: ${p.label}`, p.unit, { stage: p.stage }),
                  )
                }}
                title={`Stage ${p.stage}: ${p.label}`}
                aria-label={`Stage ${p.stage} ${p.label}, ${p.count} vehicles`}
              >
                <span className="ad-stage-tile__stage">Stage {p.stage}</span>
                <span className="ad-stage-tile__count">{p.count}</span>
                <span className="ad-stage-tile__label">{p.label}</span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="ad-row3 ad-row3--hero">
        <Panel title="Estimate, intimation, survey" meta="Status and TAT (period filters)" className="ad-panel--eis">
          <div className="ad-panel__fill ad-panel__fill--eis">
            <table className="ad-matrix ad-matrix--eis">
              <thead>
                <tr><th>Particulars</th><th>Estimate</th><th>Intimation</th><th>Survey</th></tr>
              </thead>
              <tbody>
                <MatrixRow label="Today Completed" values={eisMatrix.todayCompleted} />
                <MatrixRow label="Completed in period" values={eisMatrix.mtdCompleted} />
                <MatrixRow label="Total Pending" values={eisMatrix.totalPending} pending />
                <tr><td>Target TAT</td><td>2 h</td><td>2 h</td><td>24 h</td></tr>
                <MatrixRow label="Actual Avg. TAT" values={eisMatrix.actualAvgTat} />
                <MatrixRow label="TAT Compliance" values={eisMatrix.tatCompliance} ok />
              </tbody>
            </table>
            <div className="ad-live-wip-age" aria-label="Live WIP vehicles by workshop age">
              <div className="ad-live-wip-age__head">
                <span className="ad-live-wip-age__title">Live WIP · workshop age</span>
                <span className="ad-live-wip-age__meta">{liveWipAgeTotal} vehicles · All scope</span>
              </div>
              {liveWipAgeTotal === 0 ? (
                <p className="ad-panel-empty ad-live-wip-age__empty">No live WIP vehicles in stage queues.</p>
              ) : (
                <svg
                  viewBox="0 0 220 88"
                  className="ad-chart-svg ad-chart-svg--live-wip-age"
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label="Live WIP vehicle count by workshop age bucket"
                >
                  {liveWipAgeBuckets.map((b, i) => {
                    const max = Math.max(1, ...liveWipAgeBuckets.map((x) => x.count))
                    const h = Math.round((b.count / max) * 48)
                    const x = 8 + i * 52
                    return (
                      <g
                        key={b.id}
                        onClick={() => openDrill(buildLiveWipAgeBucketDrill(dataset, liveFilters, b.id, b.label))}
                        style={{ cursor: b.count > 0 ? 'pointer' : 'default' }}
                      >
                        <rect
                          x={x}
                          y={58 - h}
                          width={40}
                          height={Math.max(h, b.count > 0 ? 4 : 0)}
                          fill={b.color}
                          rx={3}
                        />
                        <text x={x + 20} y={52 - h} fontSize="10" fontWeight="700" textAnchor="middle" fill="var(--ink-2, #1e293b)">
                          {b.count}
                        </text>
                        <text x={x + 20} y={72} fontSize="7.5" textAnchor="middle" fill="var(--muted)">
                          {b.label}
                        </text>
                      </g>
                    )
                  })}
                </svg>
              )}
            </div>
          </div>
        </Panel>

        <Panel
          title="WIP floor split"
          meta={`Assign Floor pending ${assignFloorPending} · On floor ${onFloorTotal} · 2F+3F ${floorWiseTotal}`}
          className="ad-panel--floor"
        >
          <div className="ad-panel__fill ad-panel__fill--floor">
            <div className="ad-bar-row ad-bar-row--pending">
              <button
                type="button"
                onClick={() => openDrill(buildWipFloorAssignPendingDrill(dataset, liveFilters))}
              >
                <span className="ad-bar-label ad-bar-label--pending">Assign Floor pending</span>
                <div className="ad-bar-track ad-bar-track--muted" aria-hidden />
                <span className="ad-bar-pct ad-bar-pct--pending">{assignFloorPending}</span>
              </button>
            </div>
            {onFloorTotal === 0 && assignFloorPending === 0 ? (
              <p className="ad-panel-empty">No vehicles on floor for current branch/status filters.</p>
            ) : null}
            {floorOrder.map((zone) => {
              const n = floors[zone]
              const pct = Math.round((n / floorDenom) * 100)
              return (
                <div key={zone} className="ad-bar-row">
                  <button type="button" onClick={() => openFloorZoneDrill(zone)}>
                    <span className="ad-bar-label">{zone}</span>
                    <div className="ad-bar-track"><div className="ad-bar-fill" style={{ width: `${pct}%` }} /></div>
                    <span className="ad-bar-pct">{n} ({pct}%)</span>
                  </button>
                </div>
              )
            })}
          </div>
        </Panel>

        <Panel
          title="Floor work lanes"
          meta={`${onFloorTotal} vehicles · Bodyshop Floor rules`}
          className="ad-panel--stage"
        >
          <div className="ad-panel__fill ad-panel__fill--stage">
            {EXEC_FLOOR_WORK_LANE_ORDER.map((lane) => {
              const n = floorWorkLanes[lane] ?? 0
              const pct = Math.round((n / onFloorDenom) * 1000) / 10
              return (
                <div key={lane} className={`ad-stage-row${n === 0 ? ' ad-stage-row--idle' : ''}`}>
                  <button type="button" onClick={() => openFloorLaneDrill(lane)}>
                    <span
                      className="ad-lane-dot"
                      style={{ background: EXEC_FLOOR_WORK_LANE_COLORS[lane] }}
                      aria-hidden
                    />
                    <span className="ad-stage-name">{EXEC_FLOOR_WORK_LANE_LABELS[lane]}</span>
                    <strong>{n}</strong>
                    <ServerStageBar color={EXEC_FLOOR_WORK_LANE_COLORS[lane]} pct={pct} />
                    <span className="ad-bar-pct">{pct}%</span>
                  </button>
                </div>
              )
            })}
          </div>
        </Panel>
      </section>
      </div>

      <footer className="ad-exec__footer" aria-label="Billing, charts and exceptions">
        <div className="ad-exec__footer-title">
          Additional metrics: billing, trends, exceptions
          {footerBillingLoading ? (
            <span className="ad-exec__footer-loading" role="status"> · Loading billing data…</span>
          ) : null}
        </div>
        <div className={`ad-exec__footer-screen${footerBillingLoading ? ' ad-exec__footer-screen--loading' : ''}`}>
          <section className="ad-row5 ad-row5--footer">
            <SummaryCard title="Billing" tone="blue" rows={summaryRows.billing} tatRow={-1} onOpen={() => openDrill(buildBillingMtdDrill(dataset, filters))} />
            <SummaryCard title="Delivery Order" tone="lavender" rows={summaryRows.do} tatRow={3} tatStyle="warn" />
            <SummaryCard title="Customer Payment" tone="amber" rows={summaryRows.customerPay} />
            <SummaryCard title="Vehicle Delivery" tone="green" rows={summaryRows.delivery} />
            <SummaryCard title="Insurance Payment" tone="lavender" rows={summaryRows.insurance} tatRow={3} tatStyle="danger" />
          </section>

          <section className="ad-row5b ad-row5b--footer">
            <ChartPanel title="Inflow vs delivery">
              {trendMtdDays.length === 0 ? (
                <p className="ad-chart-placeholder">No inflow or delivery days in the selected period yet.</p>
              ) : (
                <div className="ad-trend-chart">
                  <svg
                    viewBox={`0 0 ${Math.max(120, trendMtdDays.length * 40 + 24)} 72`}
                    className="ad-chart-svg ad-chart-svg--trend"
                    preserveAspectRatio="xMidYMid meet"
                    role="img"
                    aria-label="Inflow and delivery counts by day"
                  >
                    {trendMtdDays.map((d, i) => {
                      const scale = 1.6
                      const inH = Math.min(52, d.inflow * scale)
                      const delH = Math.min(52, d.delivery * scale)
                      const x = 12 + i * 40
                      return (
                        <g key={d.day}>
                          <rect x={x} y={62 - inH} width={12} height={inH} fill="var(--accent)" rx={2} />
                          <rect x={x + 14} y={62 - delH} width={12} height={delH} fill="var(--tata-royal-blue)" rx={2} />
                          <text x={x + 13} y={70} fontSize="8" textAnchor="middle" fill="var(--muted)">{d.day}</text>
                        </g>
                      )
                    })}
                  </svg>
                  <div className="ad-trend-chart__legend" aria-hidden>
                    <span><span className="ad-trend-chart__swatch ad-trend-chart__swatch--in" aria-hidden /> Inflow</span>
                    <span><span className="ad-trend-chart__swatch ad-trend-chart__swatch--del" aria-hidden /> Delivery</span>
                  </div>
                </div>
              )}
            </ChartPanel>
            <ChartPanel title="Period billing">
              <div className="ad-stat-spotlight">
                <div className="ad-stat-spotlight__val">{formatLakh(kpis.mtdBillingInr)}</div>
                <p className="ad-stat-spotlight__cap">
                  Invoice amount in the selected period. No billing target is stored.
                </p>
              </div>
            </ChartPanel>
            <ChartPanel title="Stage TAT Compliance">
              <p className="ad-chart-placeholder">TAT compliance by process will appear when stage timing history is wired.</p>
            </ChartPanel>
            <ChartPanel title="Insurance outstanding ageing">
              {insuranceAgeing.every((b) => b.amount <= 0) ? (
                <p className="ad-chart-placeholder">No insurance outstanding (all-scope).</p>
              ) : (
                <svg viewBox="0 0 180 72" className="ad-chart-svg ad-chart-svg--ageing" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Insurance outstanding by age bucket">
                  {insuranceAgeing.map((b, i) => {
                    const h = Math.min(48, b.amount / 12_000)
                    return (
                      <g key={b.bucket} onClick={() => openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', b.bucket, liveFilters))} style={{ cursor: 'pointer' }}>
                        <rect x={6 + i * 34} y={62 - h} width={26} height={Math.max(h, b.amount > 0 ? 3 : 0)} fill={b.color} rx={2} />
                        <text x={19 + i * 34} y={70} fontSize="7.5" textAnchor="middle" fill="var(--muted)">{b.label}</text>
                      </g>
                    )
                  })}
                </svg>
              )}
            </ChartPanel>
            <div className="ad-chart-panel ad-chart-panel--footer ad-chart-panel--ex">
              <div className="ad-ex-panel__head">Exceptions &amp; escalations ({exceptions.total})</div>
              <div className="ad-ex-panel__fill">
                {exceptions.rows.map((ex) => (
                  <div key={ex.label} className="ad-ex-row">
                    <button
                      type="button"
                      onClick={() => openDrill(ex.label.includes('Repair') ? buildDentingOverdueDrill(dataset, filters) : buildProcessPlaceholderDrill(dataset, filters, 'Exception', ex.label, ex.count))}
                    >
                      {ex.label}
                    </button>
                    <span className="ad-ex-badge">{ex.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
      </footer>
    </div>
  )
}

function Panel({
  title,
  meta,
  children,
  className,
}: {
  title: string
  meta?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={className ? `ad-panel ${className}` : 'ad-panel'}>
      <div className="ad-panel__head">
        <h3 className="ad-panel__title-text">{title}</h3>
        {meta ? <p className="ad-panel__meta">{meta}</p> : null}
      </div>
      <div className="ad-panel__body">{children}</div>
    </div>
  )
}

function MatrixRow({ label, values, pending, ok }: { label: string; values: readonly (number | string)[]; pending?: boolean; ok?: boolean }) {
  return (
    <tr className={pending ? 'is-pending' : undefined}>
      <td>{label}</td>
      {values.map((v, i) => (
        <td key={i} className={ok && i > 0 ? 'is-ok' : undefined}>{v}</td>
      ))}
    </tr>
  )
}

function SummaryCard({
  title,
  tone,
  rows,
  tatRow,
  tatStyle,
  onOpen,
}: {
  title: string
  tone: string
  rows: readonly (readonly [string, string])[]
  tatRow?: number
  tatStyle?: 'warn' | 'danger'
  onOpen?: () => void
}) {
  return (
    <div className="ad-summary ad-summary--footer">
      <div className={`ad-summary__head ad-summary__head--${tone}`}>{title}</div>
      <div className="ad-summary__fill">
        <table>
          <tbody>
            {rows.map(([l, v], i) => (
              <tr
                key={l}
                className={tatRow === i ? (tatStyle === 'danger' ? 'is-tat-danger' : tatStyle === 'warn' ? 'is-tat-warn' : 'is-tat') : undefined}
              >
                <td>{onOpen && i === 2 ? <button type="button" className="ad-link-btn" onClick={onOpen}>{l}</button> : l}</td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function ChartPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="ad-chart-panel ad-chart-panel--footer">
      <h4>{title}</h4>
      <div className="ad-chart-panel__fill">{children}</div>
    </div>
  )
}

function ServerStageBar({ color, pct }: { color: string; pct: number }) {
  return <div className="ad-stage-bar" style={{ width: `${Math.max(pct, 6)}%`, background: color }} />
}
