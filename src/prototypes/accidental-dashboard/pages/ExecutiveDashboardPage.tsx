import { useMemo, type ReactNode } from 'react'
import { useDashboard } from '../DashboardContext'
import {
  buildBillingMtdDrill,
  buildDentingOverdueDrill,
  buildFloorZoneDrill,
  buildInsuranceAgeingDrill,
  buildLiveWipDrill,
  buildPrimaryActivityDrill,
  buildProcessPlaceholderDrill,
  countDentingOverdue,
} from '../drill'
import {
  computeExecutiveKpis,
  computeExceptions,
  computeInsuranceAgeingBuckets,
  computeMtdTrend,
  computeProcessChevrons,
  computeSummaryRows,
  formatLakh,
} from '../data/aggregates'
import { floorZoneCounts, physicalWipTotal, primaryActivityCounts } from '../data/visitQuery'
import { DONUT_LEGEND_LABELS, EXEC_LANE_LABELS, EXEC_LANE_ORDER, LANE_COLORS, STAGE_LETTERS } from '../laneLabels'
import { BODYSHOP_EXEC_WIP_FLOOR_ZONES, type FloorZone } from '../types'

const KPI_META: { key: string; label: string; icon: string; ic: string; tint: string }[] = [
  { key: 'in1', label: 'Inflow Today', icon: '⇅', ic: 'teal', tint: 'blue' },
  { key: 'in2', label: 'MTD Inflow', icon: '📊', ic: 'teal', tint: 'blue' },
  { key: 'wip', label: 'Live WIP', icon: '🚗', ic: 'green', tint: 'green' },
  { key: 'del1', label: 'Delivery Today', icon: '✓', ic: 'green', tint: 'green' },
  { key: 'del2', label: 'MTD Delivery', icon: '📈', ic: 'green', tint: 'green' },
  { key: 'bill', label: 'MTD Billing', icon: '₹', ic: 'violet', tint: 'violet' },
  { key: 'cus', label: 'Customer O/s', icon: '👤', ic: 'amber', tint: 'amber' },
  { key: 'ins', label: 'Insurance O/s', icon: '⛨', ic: 'rose', tint: 'amber' },
]

export function ExecutiveDashboardPage() {
  const { filters, openDrill, dataset } = useDashboard()
  const kpis = useMemo(() => computeExecutiveKpis(dataset, filters), [dataset, filters])
  const laneCounts = useMemo(() => primaryActivityCounts(dataset, filters), [dataset, filters])
  const floors = useMemo(() => floorZoneCounts(dataset, filters), [dataset, filters])
  const processChevron = useMemo(() => computeProcessChevrons(dataset, filters), [dataset, filters])
  const summaryRows = useMemo(() => computeSummaryRows(dataset, filters), [dataset, filters])
  const insuranceAgeing = useMemo(() => computeInsuranceAgeingBuckets(dataset, filters), [dataset, filters])
  const trendMtdDays = useMemo(() => computeMtdTrend(dataset, filters), [dataset, filters])
  const dentingOverdue = useMemo(() => countDentingOverdue(dataset, filters), [dataset, filters])
  const exceptions = useMemo(() => computeExceptions(dataset, filters, dentingOverdue), [dataset, filters, dentingOverdue])
  const totalWip = physicalWipTotal(dataset, filters)
  const floorWiseTotal = useMemo(
    () => BODYSHOP_EXEC_WIP_FLOOR_ZONES.reduce((sum, zone) => sum + (floors[zone] ?? 0), 0),
    [floors],
  )
  const donutDenom = Math.max(totalWip, 1)
  const floorDenom = Math.max(floorWiseTotal, 1)
  const floorOrder: FloorZone[] = BODYSHOP_EXEC_WIP_FLOOR_ZONES

  const donutSegments = EXEC_LANE_ORDER.map((lane) => ({
    lane,
    label: DONUT_LEGEND_LABELS[lane],
    count: laneCounts[lane] ?? 0,
    color: LANE_COLORS[lane],
  }))

  let angle = 0
  const donutPaths = donutSegments.filter((s) => s.count > 0).map((s) => {
    const sweep = (s.count / donutDenom) * 360
    const path = describeArc(50, 50, 40, angle, angle + sweep)
    angle += sweep
    return { ...s, path }
  })

  const kpiValues: Record<string, string> = {
    in1: String(kpis.todayInflow),
    in2: String(kpis.mtdInflow),
    wip: String(kpis.physicalWip),
    del1: String(kpis.todayDelivery),
    del2: String(kpis.mtdDelivery),
    bill: formatLakh(kpis.mtdBillingInr),
    cus: formatLakh(kpis.customerOutstandingInr),
    ins: formatLakh(kpis.insuranceOutstandingInr),
  }

  function openKpi(key: string) {
    if (key === 'wip') openDrill(buildLiveWipDrill(dataset, filters, 'physical'))
    else if (key === 'bill') openDrill(buildBillingMtdDrill(dataset, filters))
    else if (key === 'ins') openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', '31-60', filters))
    else if (key === 'in1') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Inflow', 'Today', kpis.todayInflow))
    else if (key === 'in2') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Inflow', 'MTD', kpis.mtdInflow))
    else if (key === 'del1') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Delivery', 'Today', kpis.todayDelivery))
    else if (key === 'del2') openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Delivery', 'MTD', kpis.mtdDelivery))
    else openDrill(buildProcessPlaceholderDrill(dataset, filters, 'Customer Payment', 'Outstanding', Number(summaryRows.customerPay[2][1]) || 0))
  }

  return (
    <div className="ad-exec">
      <section className="ad-kpi8">
        {KPI_META.map((m) => (
          <button key={m.key} type="button" className={`ad-kpi-card ad-kpi-card--tint-${m.tint}`} onClick={() => openKpi(m.key)} aria-label={`${m.label} ${kpiValues[m.key]}`}>
            <div className="ad-kpi-card__row">
              <span className={`ad-kpi-ic ad-kpi-ic--${m.ic}`}>{m.icon}</span>
              <div>
                <div className="ad-kpi-card__head">{m.label}</div>
                <div className="ad-kpi-card__val">{kpiValues[m.key]}</div>
              </div>
            </div>
          </button>
        ))}
      </section>

      <section className="ad-ribbon">
        <div className="ad-ribbon__lead">Process Flow (Vehicle Journey)</div>
        {processChevron.map((p, i) => (
          <button
            key={p.key}
            type="button"
            className={`ad-chevron${i % 2 === 0 ? ' ad-chevron--mint' : ' ad-chevron--blue'}`}
            onClick={() => {
              if (p.key === 'Repair WIP') openDrill(buildLiveWipDrill(dataset, filters, 'physical'))
              else openDrill(buildProcessPlaceholderDrill(dataset, filters, p.key, p.unit, p.count))
            }}
          >
            <div className="ad-chevron__n">{p.count}</div>
            <div className="ad-chevron__l">{p.label}</div>
          </button>
        ))}
      </section>

      <section className="ad-row3">
        <Panel title="Estimate / Intimation / Survey – Status & TAT">
          <table className="ad-matrix">
            <thead>
              <tr><th>Particulars</th><th>Estimate</th><th>Intimation</th><th>Survey</th></tr>
            </thead>
            <tbody>
              <MatrixRow label="Today Completed" values={[7, 6, 8]} />
              <MatrixRow label="MTD Completed" values={[79, 74, 69]} />
              <MatrixRow label="Total Pending" values={[6, 5, 5]} pending />
              <tr><td>Target TAT</td><td>2 h</td><td>2 h</td><td>24 h</td></tr>
              <tr><td>Actual Avg. TAT</td><td>3 h</td><td>1.5 h</td><td>28 h</td></tr>
              <MatrixRow label="TAT Compliance" values={['80%', '92%', '85%']} ok />
            </tbody>
          </table>
        </Panel>

        <Panel title={`WIP – Floor Wise (Total: ${floorWiseTotal})`}>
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
        </Panel>

        <Panel title="WIP – Stage Wise (Repair Process)">
          {EXEC_LANE_ORDER.map((lane, idx) => {
            const n = laneCounts[lane] ?? 0
            const pct = Math.round((n / donutDenom) * 1000) / 10
            return (
              <div key={lane} className="ad-stage-row">
                <button type="button" onClick={() => openDrill(buildPrimaryActivityDrill(dataset, lane, filters))}>
                  <span className="ad-stage-letter">{STAGE_LETTERS[idx]}</span>
                  <span className="ad-stage-name">{EXEC_LANE_LABELS[lane]}</span>
                  <strong>{n}</strong>
                  <ServerStageBar color={LANE_COLORS[lane]} pct={pct} />
                  <span className="ad-bar-pct">{pct}%</span>
                </button>
              </div>
            )
          })}
        </Panel>

        <Panel title="WIP Distribution">
          <div className="ad-donut-wrap">
            <svg viewBox="0 0 100 100" className="ad-donut-svg" role="img" aria-label="WIP distribution">
              {donutPaths.map((s) => (
                <path key={s.lane} d={s.path} fill={s.color} onClick={() => openDrill(buildPrimaryActivityDrill(dataset, s.lane, filters))} />
              ))}
              <circle cx="50" cy="50" r="26" fill="#fff" />
              <text x="50" y="48" textAnchor="middle" fontSize="9" fontWeight="700" fill="#0c2744">{totalWip}</text>
              <text x="50" y="56" textAnchor="middle" fontSize="6" fill="#5c6b7a">Vehicles</text>
            </svg>
            <div className="ad-donut-legend">
              {donutSegments.map((s) => (
                <button key={s.lane} type="button" onClick={() => openDrill(buildPrimaryActivityDrill(dataset, s.lane, filters))}>
                  <span className="ad-swatch" style={{ background: s.color }} />
                  <span>{s.label}</span>
                  <strong>{s.count}</strong>
                </button>
              ))}
            </div>
          </div>
        </Panel>
      </section>

      <section className="ad-row5">
        <SummaryCard title="Billing" tone="blue" rows={summaryRows.billing} tatRow={-1} onOpen={() => openDrill(buildBillingMtdDrill(dataset, filters))} />
        <SummaryCard title="Delivery Order" tone="lavender" rows={summaryRows.do} tatRow={3} tatStyle="warn" />
        <SummaryCard title="Customer Payment" tone="amber" rows={summaryRows.customerPay} />
        <SummaryCard title="Vehicle Delivery" tone="green" rows={summaryRows.delivery} />
        <SummaryCard title="Insurance Payment" tone="lavender" rows={summaryRows.insurance} tatRow={3} tatStyle="danger" />
      </section>

      <section className="ad-row5b">
        <ChartPanel title="Inflow vs Delivery Trend (MTD)">
          <svg viewBox="0 0 160 72" className="ad-chart-svg">
            {trendMtdDays.map((d, i) => {
              const scale = 1.6
              const inH = Math.min(60, d.inflow * scale)
              const delH = Math.min(60, d.delivery * scale)
              return (
              <g key={d.day}>
                <rect x={18 + i * 48} y={72 - inH} width={14} height={inH} fill="#4b7fd4" />
                <rect x={34 + i * 48} y={72 - delH} width={14} height={delH} fill="#3d9a6a" />
                <text x={28 + i * 48} y={70} fontSize="7" textAnchor="middle" fill="#64748b">{d.day}</text>
              </g>
              )
            })}
          </svg>
        </ChartPanel>
        <ChartPanel title="Revenue Target vs Achievement">
          <svg viewBox="0 0 120 70" className="ad-chart-svg">
            <path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="#e2e8f0" strokeWidth="9" />
            <path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="#3d9a6a" strokeWidth="9" strokeDasharray="100 200" />
            <text x="60" y="40" textAnchor="middle" fontSize="16" fontWeight="700">{formatLakh(kpis.mtdBillingInr)}</text>
            <text x="60" y="52" textAnchor="middle" fontSize="9">MTD billed</text>
          </svg>
        </ChartPanel>
        <ChartPanel title="Stage TAT Compliance">
          <p className="ad-muted" style={{ margin: 0, fontSize: 12 }}>TAT compliance by process — available when stage timing history is wired.</p>
        </ChartPanel>
        <ChartPanel title="Insurance Outstanding – Ageing">
          <svg viewBox="0 0 180 70" className="ad-chart-svg">
            {insuranceAgeing.map((b, i) => {
              const h = Math.min(55, b.amount / 12_000)
              return (
                <g key={b.bucket} onClick={() => openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', b.bucket, filters))} style={{ cursor: 'pointer' }}>
                  <rect x={6 + i * 34} y={62 - h} width={26} height={h} fill={b.color} rx={2} />
                  <text x={19 + i * 34} y={68} fontSize="6.5" textAnchor="middle" fill="#64748b">{b.label}</text>
                </g>
              )
            })}
          </svg>
        </ChartPanel>
        <div className="ad-chart-panel ad-chart-panel--ex">
          <div className="ad-ex-panel__head">⚠ Exceptions &amp; Escalations ({exceptions.total})</div>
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
      </section>
    </div>
  )
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="ad-panel">
      <div className="ad-panel__title">{title}</div>
      <div className="ad-panel__body">{children}</div>
    </div>
  )
}

function MatrixRow({ label, values, pending, ok }: { label: string; values: (number | string)[]; pending?: boolean; ok?: boolean }) {
  return (
    <tr className={pending ? 'is-pending' : undefined}>
      <td>{label}</td>
      {values.map((v, i) => (
        <td key={i} className={ok ? 'is-ok' : undefined}>{v}</td>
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
    <div className="ad-summary">
      <div className={`ad-summary__head ad-summary__head--${tone}`}>{title}</div>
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
  )
}

function ChartPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="ad-chart-panel">
      <h4>{title}</h4>
      {children}
    </div>
  )
}

function ServerStageBar({ color, pct }: { color: string; pct: number }) {
  return <div className="ad-stage-bar" style={{ width: `${Math.max(pct, 6)}%`, background: color }} />
}

function polarToCartesian(cx: number, cy: number, r: number, ang: number) {
  const rad = ((ang - 90) * Math.PI) / 180
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) }
}

function describeArc(cx: number, cy: number, r: number, start: number, end: number) {
  if (end - start >= 360) end = start + 359.99
  const s = polarToCartesian(cx, cy, r, end)
  const e = polarToCartesian(cx, cy, r, start)
  const large = end - start <= 180 ? '0' : '1'
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 0 ${e.x} ${e.y} L ${cx} ${cy} Z`
}