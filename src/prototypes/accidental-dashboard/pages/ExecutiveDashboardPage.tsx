import { useMemo, type ReactNode } from 'react'
import { useDashboard } from '../DashboardContext'
import {
  buildBillingMtdDrill,
  buildDentingOverdueDrill,
  buildFloorZoneDrill,
  buildInsuranceAgeingDrill,
  buildLiveWipDrill,
  buildProcessFlowDrill,
  buildFloorWorkLaneDrill,
  buildProcessPlaceholderDrill,
  countDentingOverdue,
} from '../drill'
import {
  computeEisStageMatrix,
  computeExecutiveKpis,
  computeExceptions,
  computeInsuranceAgeingBuckets,
  computeMtdTrend,
  computeProcessChevrons,
  computeSummaryRows,
  formatLakh,
} from '../data/aggregates'
import {
  floorWorkLaneCounts,
  floorZoneCountsLiveOnFloor,
  totalLiveOnFloor,
} from '../data/floorOpsMetrics'
import {
  EXEC_FLOOR_WORK_LANE_COLORS,
  EXEC_FLOOR_WORK_LANE_LABELS,
  EXEC_FLOOR_WORK_LANE_ORDER,
  FLOOR_WORK_LANE_LETTERS,
} from '../laneLabels'
import { DashboardKpiIcon } from '../components/DashboardKpiIcon'
import { dashboardFilterScopeLine } from '../data/filterScopeLabel'
import { BODYSHOP_EXEC_WIP_FLOOR_ZONES, type FloorZone } from '../types'

type KpiIconId = 'inflow' | 'trend' | 'vehicle' | 'check' | 'delivery' | 'rupee' | 'person' | 'shield'

const KPI_META: { key: string; label: string; icon: KpiIconId; ic: string; tint: string; primary?: boolean }[] = [
  { key: 'in1', label: 'Inflow Today', icon: 'inflow', ic: 'teal', tint: 'blue' },
  { key: 'in2', label: 'MTD Inflow', icon: 'trend', ic: 'teal', tint: 'blue' },
  { key: 'wip', label: 'Live WIP', icon: 'vehicle', ic: 'green', tint: 'green', primary: true },
  { key: 'del1', label: 'Delivery Today', icon: 'check', ic: 'green', tint: 'green' },
  { key: 'del2', label: 'MTD Delivery', icon: 'delivery', ic: 'green', tint: 'green' },
  { key: 'bill', label: 'MTD Billing', icon: 'rupee', ic: 'violet', tint: 'violet' },
  { key: 'cus', label: 'Customer O/s', icon: 'person', ic: 'amber', tint: 'amber' },
  { key: 'ins', label: 'Insurance O/s', icon: 'shield', ic: 'rose', tint: 'amber' },
]

export function ExecutiveDashboardPage() {
  const { filters, openDrill, dataset } = useDashboard()
  const kpis = useMemo(() => computeExecutiveKpis(dataset, filters), [dataset, filters])
  const onFloorTotal = useMemo(() => totalLiveOnFloor(dataset, filters), [dataset, filters])
  const floorWorkLanes = useMemo(() => floorWorkLaneCounts(dataset, filters), [dataset, filters])
  const floors = useMemo(() => floorZoneCountsLiveOnFloor(dataset, filters), [dataset, filters])
  const processChevron = useMemo(() => computeProcessChevrons(dataset, filters), [dataset, filters])
  const summaryRows = useMemo(() => computeSummaryRows(dataset, filters), [dataset, filters])
  const insuranceAgeing = useMemo(() => computeInsuranceAgeingBuckets(dataset, filters), [dataset, filters])
  const trendMtdDays = useMemo(() => computeMtdTrend(dataset, filters), [dataset, filters])
  const dentingOverdue = useMemo(() => countDentingOverdue(dataset, filters), [dataset, filters])
  const exceptions = useMemo(() => computeExceptions(dataset, filters, dentingOverdue), [dataset, filters, dentingOverdue])
  const eisMatrix = useMemo(() => computeEisStageMatrix(dataset, filters), [dataset, filters])
  const floorWiseTotal = useMemo(
    () => BODYSHOP_EXEC_WIP_FLOOR_ZONES.reduce((sum, zone) => sum + (floors[zone] ?? 0), 0),
    [floors],
  )
  const floorDenom = Math.max(floorWiseTotal, 1)
  const onFloorDenom = Math.max(onFloorTotal, 1)
  const floorOrder: FloorZone[] = BODYSHOP_EXEC_WIP_FLOOR_ZONES
  const filterScope = useMemo(() => dashboardFilterScopeLine(filters), [filters])

  const kpiValues: Record<string, string> = {
    in1: String(kpis.todayInflow),
    in2: String(kpis.mtdInflow),
    wip: String(kpis.physicalWip),
    del1: String(kpis.todayDelivery),
    del2: String(kpis.mtdDelivery),
    bill: formatLakh(kpis.mtdBillingInr),
    cus: kpis.customerOutstandingInr == null ? '—' : formatLakh(kpis.customerOutstandingInr),
    ins: formatLakh(kpis.insuranceOutstandingInr),
  }

  function openKpi(key: string) {
    if (key === 'wip') openDrill(buildLiveWipDrill(dataset, filters, 'physical'))
    else if (key === 'bill') openDrill(buildBillingMtdDrill(dataset, filters))
    else if (key === 'ins') openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', 'ALL', filters))
    else if (key === 'in1') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Inflow', 'Today', kpis.todayInflow))
    else if (key === 'in2') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Inflow', 'MTD', kpis.mtdInflow))
    else if (key === 'del1') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Delivery', 'Today', kpis.todayDelivery))
    else if (key === 'del2') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Delivery', 'MTD', kpis.mtdDelivery))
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
      <p className="ad-exec__scope" aria-live="polite">
        Tracker metrics use period filters: <span>{filterScope}</span>
      </p>

      <section className="ad-ribbon" aria-label="Process flow by stage">
        <div className="ad-ribbon__lead">
          <span className="ad-ribbon__lead-title">Process flow</span>
          <span className="ad-ribbon__lead-sub">Stages 1–18 · stage queue · {filterScope}</span>
        </div>
        {processChevron.map((p, i) => (
          <button
            key={p.key}
            type="button"
            className={`ad-chevron${p.count > 0 ? (i % 2 === 0 ? ' ad-chevron--mint' : ' ad-chevron--blue') : ' ad-chevron--idle'}${p.count > 0 ? ' ad-chevron--active' : ''}`}
            onClick={() => {
              openDrill(
                buildProcessFlowDrill(dataset, filters, `Stage ${p.stage} — ${p.label}`, p.unit, { stage: p.stage }),
              )
            }}
            title={`Stage ${p.stage} — ${p.label}`}
            aria-label={`Stage ${p.stage} ${p.label}, ${p.count} vehicles`}
          >
            <div className="ad-chevron__n">{p.count}</div>
            <div className="ad-chevron__s">S{p.stage}</div>
            <div className="ad-chevron__l">{p.label}</div>
          </button>
        ))}
      </section>

      <section className="ad-row3 ad-row3--hero">
        <Panel
          title="Estimate / Intimation / Survey – Status & TAT"
          subtitle={`Pre-floor stages · ${filterScope}`}
          className="ad-panel--eis"
        >
          <div className="ad-panel__fill ad-panel__fill--eis">
            <table className="ad-matrix ad-matrix--eis">
              <thead>
                <tr><th>Particulars</th><th>Estimate</th><th>Intimation</th><th>Survey</th></tr>
              </thead>
              <tbody>
                <MatrixRow label="Today Completed" values={eisMatrix.todayCompleted} />
                <MatrixRow label="MTD Completed" values={eisMatrix.mtdCompleted} />
                <MatrixRow label="Total Pending" values={eisMatrix.totalPending} pending />
                <tr><td>Target TAT</td><td>2 h</td><td>2 h</td><td>24 h</td></tr>
                <MatrixRow label="Actual Avg. TAT" values={eisMatrix.actualAvgTat} />
                <MatrixRow label="TAT Compliance" values={eisMatrix.tatCompliance} ok />
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel
          title="WIP – Floor Wise"
          subtitle={`On floor ${onFloorTotal} · Floor 2+3 = ${floorWiseTotal} · Bodyshop Floor stages 11–14 (branch filters apply, not period)`}
          className="ad-panel--floor"
        >
          <div className="ad-panel__fill ad-panel__fill--floor">
            {onFloorTotal === 0 ? (
              <p className="ad-panel-empty">No vehicles on floor for current branch/status filters.</p>
            ) : null}
            {floorOrder.map((zone) => {
              const n = floors[zone]
              const pct = Math.round((n / floorDenom) * 100)
              return (
                <div key={zone} className="ad-bar-row">
                  <button type="button" onClick={() => openDrill(buildFloorZoneDrill(dataset, zone, filters))}>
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
          title="WIP – Stage Wise (Floor Assignment)"
          subtitle={`Work lanes on ${onFloorTotal} vehicles · same rules as Bodyshop Floor`}
          className="ad-panel--stage"
        >
          <div className="ad-panel__fill ad-panel__fill--stage">
            {EXEC_FLOOR_WORK_LANE_ORDER.map((lane, idx) => {
              const n = floorWorkLanes[lane] ?? 0
              const pct = Math.round((n / onFloorDenom) * 1000) / 10
              return (
                <div key={lane} className={`ad-stage-row${n === 0 ? ' ad-stage-row--idle' : ''}`}>
                  <button type="button" onClick={() => openDrill(buildFloorWorkLaneDrill(dataset, lane, filters))}>
                    <span className="ad-stage-letter">{FLOOR_WORK_LANE_LETTERS[idx] ?? '—'}</span>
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
        <div className="ad-exec__footer-title">Additional metrics (billing · trends · exceptions)</div>
        <div className="ad-exec__footer-screen">
          <section className="ad-row5 ad-row5--footer">
            <SummaryCard title="Billing" tone="blue" rows={summaryRows.billing} tatRow={-1} onOpen={() => openDrill(buildBillingMtdDrill(dataset, filters))} />
            <SummaryCard title="Delivery Order" tone="lavender" rows={summaryRows.do} tatRow={3} tatStyle="warn" />
            <SummaryCard title="Customer Payment" tone="amber" rows={summaryRows.customerPay} />
            <SummaryCard title="Vehicle Delivery" tone="green" rows={summaryRows.delivery} />
            <SummaryCard title="Insurance Payment" tone="lavender" rows={summaryRows.insurance} tatRow={3} tatStyle="danger" />
          </section>

          <section className="ad-row5b ad-row5b--footer">
            <ChartPanel title="Inflow vs Delivery Trend (MTD)">
              <svg viewBox="0 0 160 72" className="ad-chart-svg" preserveAspectRatio="xMidYMid meet">
                {trendMtdDays.map((d, i) => {
                  const scale = 1.6
                  const inH = Math.min(60, d.inflow * scale)
                  const delH = Math.min(60, d.delivery * scale)
                  return (
                    <g key={d.day}>
                      <rect x={18 + i * 48} y={72 - inH} width={14} height={inH} fill="#4b7fd4" />
                      <rect x={34 + i * 48} y={72 - delH} width={14} height={delH} fill="#3d9a6a" />
                      <text x={28 + i * 48} y={70} fontSize="9" textAnchor="middle" fill="#64748b">{d.day}</text>
                    </g>
                  )
                })}
              </svg>
            </ChartPanel>
            <ChartPanel title="Period billing">
              <svg viewBox="0 0 120 70" className="ad-chart-svg" preserveAspectRatio="xMidYMid meet">
                <text x="60" y="34" textAnchor="middle" fontSize="18" fontWeight="700">{formatLakh(kpis.mtdBillingInr)}</text>
                <text x="60" y="52" textAnchor="middle" fontSize="10">Invoice amount in selected period. No billing target is stored.</text>
              </svg>
            </ChartPanel>
            <ChartPanel title="Stage TAT Compliance">
              <p className="ad-chart-placeholder">TAT compliance by process — available when stage timing history is wired.</p>
            </ChartPanel>
            <ChartPanel title="Insurance Outstanding – Ageing">
              <svg viewBox="0 0 180 70" className="ad-chart-svg" preserveAspectRatio="xMidYMid meet">
                {insuranceAgeing.map((b, i) => {
                  const h = Math.min(55, b.amount / 12_000)
                  return (
                    <g key={b.bucket} onClick={() => openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', b.bucket, filters))} style={{ cursor: 'pointer' }}>
                      <rect x={6 + i * 34} y={62 - h} width={26} height={h} fill={b.color} rx={2} />
                      <text x={19 + i * 34} y={68} fontSize="8.5" textAnchor="middle" fill="#64748b">{b.label}</text>
                    </g>
                  )
                })}
              </svg>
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
  subtitle,
  children,
  className,
}: {
  title: string
  subtitle?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={className ? `ad-panel ${className}` : 'ad-panel'}>
      <div className="ad-panel__title">
        <span className="ad-panel__title-text">{title}</span>
        {subtitle ? <span className="ad-panel__subtitle">{subtitle}</span> : null}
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
