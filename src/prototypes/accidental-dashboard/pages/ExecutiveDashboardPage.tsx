import { useMemo } from 'react'
import { useDashboard } from '../DashboardContext'
import {
  buildBillingMtdDrill,
  buildDentingOverdueDrill,
  buildFloorZoneDrill,
  buildInsuranceAgeingDrill,
  buildLiveWipDrill,
  buildPrimaryActivityDrill,
  buildProcessPlaceholderDrill,
} from '../drill'
import { EXEC_KPI, BILLING_ACHIEVEMENT_PCT, PROCESS_CHEVRON, SUMMARY_CARDS, INSURANCE_AGEING_BUCKETS, EXCEPTIONS, formatLakh } from '../executiveSnapshot'
import { EXEC_LANE_LABELS, EXEC_LANE_ORDER, LANE_COLORS } from '../laneLabels'
import { floorZoneCounts, primaryActivityCounts, PHYSICAL_WIP_TOTAL } from '../sampleData'
import type { FloorZone } from '../types'
import type { ReactNode } from 'react'

export function ExecutiveDashboardPage() {
  const { filters, openDrill } = useDashboard()
  const laneCounts = useMemo(() => primaryActivityCounts(), [])
  const floors = useMemo(() => floorZoneCounts(), [])
  const totalWip = PHYSICAL_WIP_TOTAL

  const floorOrder: FloorZone[] = ['Ground Floor', 'First Floor', 'Second Floor', 'Parking / Holding']

  const donutSegments = EXEC_LANE_ORDER.map((lane) => ({
    lane,
    label: EXEC_LANE_LABELS[lane],
    count: laneCounts[lane] ?? 0,
    color: LANE_COLORS[lane],
    pct: Math.round(((laneCounts[lane] ?? 0) / totalWip) * 1000) / 10,
  }))

  let angle = 0
  const donutPaths = donutSegments
    .filter((s) => s.count > 0)
    .map((s) => {
      const sweep = (s.count / totalWip) * 360
      const path = describeArc(50, 50, 40, angle, angle + sweep)
      angle += sweep
      return { ...s, path }
    })

  return (
    <div className="ad-exec">
      <section className="ad-kpi8" aria-label="Executive KPIs">
        <Kpi tint="blue" label="Inflow Today" value={String(EXEC_KPI.inflowToday)} trend="▲ vs yesterday" onClick={() => openDrill(buildProcessPlaceholderDrill('Inflow', 'Today', EXEC_KPI.inflowToday))} />
        <Kpi tint="blue" label="MTD Inflow" value={String(EXEC_KPI.mtdInflow)} onClick={() => openDrill(buildProcessPlaceholderDrill('Inflow', 'MTD', EXEC_KPI.mtdInflow))} />
        <Kpi tint="green" label="Live WIP" value={String(EXEC_KPI.liveWip)} onClick={() => openDrill(buildLiveWipDrill(filters, 'physical'))} />
        <Kpi tint="green" label="Delivery Today" value={String(EXEC_KPI.deliveryToday)} onClick={() => openDrill(buildProcessPlaceholderDrill('Delivery', 'Today', EXEC_KPI.deliveryToday))} />
        <Kpi tint="green" label="MTD Delivery" value={String(EXEC_KPI.mtdDelivery)} onClick={() => openDrill(buildProcessPlaceholderDrill('Delivery', 'MTD', EXEC_KPI.mtdDelivery))} />
        <Kpi tint="violet" label="MTD Billing" value={formatLakh(EXEC_KPI.mtdBillingInr)} trend={`Target ${formatLakh(EXEC_KPI.billingTargetInr)}`} onClick={() => openDrill(buildBillingMtdDrill(filters))} badge={`${BILLING_ACHIEVEMENT_PCT}%`} />
        <Kpi tint="amber" label="Customer O/s" value={formatLakh(EXEC_KPI.customerOsInr)} onClick={() => openDrill(buildProcessPlaceholderDrill('Customer Payment', 'Outstanding', 6))} />
        <Kpi tint="amber" label="Insurance O/s" value={formatLakh(EXEC_KPI.insuranceOsInr)} onClick={() => openDrill(buildInsuranceAgeingDrill('ALL', '31-60', filters))} />
      </section>

      <section className="ad-ribbon" aria-label="Process flow">
        <div className="ad-ribbon__lead">Process Flow<br />(Vehicle Journey)</div>
        {PROCESS_CHEVRON.map((p) => (
          <button
            key={p.key}
            type="button"
            className="ad-chevron"
            aria-label={`${p.label} ${p.count}`}
            onClick={() => {
              if (p.key === 'Repair WIP') openDrill(buildLiveWipDrill(filters, 'physical'))
              else openDrill(buildProcessPlaceholderDrill(p.key, p.unit, p.count))
            }}
          >
            <div className="ad-chevron__n">{p.count}</div>
            <div className="ad-chevron__l">{p.label}</div>
          </button>
        ))}
      </section>

      <section className="ad-row3">
        <div className="ad-panel">
          <div className="ad-panel__title">Estimate / Intimation / Survey – Status &amp; TAT</div>
          <div className="ad-panel__body">
            <table className="ad-matrix">
              <thead>
                <tr><th>Particulars</th><th>Estimate</th><th>Intimation</th><th>Survey</th></tr>
              </thead>
              <tbody>
                <MatrixRow label="Today Completed" values={[7, 6, 8]} onCell={(i) => openDrill(buildProcessPlaceholderDrill(['Estimate', 'Intimation', 'Survey'][i], 'Today completed', [7, 6, 8][i]))} />
                <MatrixRow label="MTD Completed" values={[79, 74, 69]} />
                <MatrixRow label="Total Pending" values={[6, 5, 5]} pending onCell={(i) => openDrill(buildProcessPlaceholderDrill(['Estimate', 'Intimation', 'Survey'][i], 'Pending', [6, 5, 5][i]))} />
                <tr><td>Target TAT</td><td>2 h</td><td>2 h</td><td>24 h</td></tr>
                <tr><td>Actual Avg. TAT</td><td>3 h</td><td>1.5 h</td><td>28 h</td></tr>
                <MatrixRow label="TAT Compliance" values={['80%', '92%', '85%']} ok />
              </tbody>
            </table>
          </div>
        </div>

        <div className="ad-panel">
          <div className="ad-panel__title">WIP – Floor Wise (Total: {totalWip})</div>
          <div className="ad-panel__body">
            {floorOrder.map((zone) => {
              const n = floors[zone]
              const pct = Math.round((n / totalWip) * 100)
              return (
                <div key={zone} className="ad-bar-row">
                  <button type="button" onClick={() => openDrill(buildFloorZoneDrill(zone, filters))} aria-label={`${zone} ${n}`}>
                    <span className="ad-bar-label">{zone}</span>
                    <div className="ad-bar-track"><div className="ad-bar-fill" style={{ width: `${pct}%` }} /></div>
                    <span className="ad-bar-pct">{n} ({pct}%)</span>
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        <div className="ad-panel">
          <div className="ad-panel__title">WIP – Stage Wise (Repair Process)</div>
          <div className="ad-panel__body">
            {EXEC_LANE_ORDER.map((lane) => {
              const n = laneCounts[lane] ?? 0
              const pct = Math.round((n / totalWip) * 1000) / 10
              return (
                <div key={lane} className="ad-stage-row">
                  <button type="button" onClick={() => openDrill(buildPrimaryActivityDrill(lane, filters))} aria-label={`${EXEC_LANE_LABELS[lane]} ${n}`}>
                    <span>{EXEC_LANE_LABELS[lane]}</span>
                    <strong>{n}</strong>
                    <div className="ad-stage-bar" style={{ width: '100%', background: LANE_COLORS[lane], opacity: 0.85, maxWidth: `${Math.max(pct, 8)}%` }} />
                    <span className="ad-bar-pct">{pct}%</span>
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        <div className="ad-panel">
          <div className="ad-panel__title">WIP Distribution</div>
          <div className="ad-panel__body ad-donut-wrap">
            <svg viewBox="0 0 100 100" width="120" height="120" role="img" aria-label="WIP donut">
              {donutPaths.map((s) => (
                <path
                  key={s.lane}
                  d={s.path}
                  fill={s.color}
                  style={{ cursor: 'pointer' }}
                  onClick={() => openDrill(buildPrimaryActivityDrill(s.lane, filters))}
                />
              ))}
              <circle cx="50" cy="50" r="26" fill="#fff" />
              <text x="50" y="48" textAnchor="middle" fontSize="7" fontWeight="700" fill="#0c2744">{totalWip}</text>
              <text x="50" y="56" textAnchor="middle" fontSize="4.5" fill="#5c6b7a">Vehicles</text>
            </svg>
            <div className="ad-donut-legend">
              {donutSegments.map((s) => (
                <button key={s.lane} type="button" onClick={() => openDrill(buildPrimaryActivityDrill(s.lane, filters))}>
                  <span className="ad-swatch" style={{ background: s.color }} />
                  <span>{s.label}</span>
                  <strong style={{ marginLeft: 'auto' }}>{s.count}</strong>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="ad-row5">
        <SummaryCard title="Billing" tone="blue" rows={[
          ['Completed MTD', String(SUMMARY_CARDS.billing.completedMtd)],
          ['Pending', String(SUMMARY_CARDS.billing.pending)],
          ['Billing Value MTD', SUMMARY_CARDS.billing.valueMtd],
          ['Avg. TAT', SUMMARY_CARDS.billing.avgTat],
        ]} onRow={(i) => openDrill(i === 2 ? buildBillingMtdDrill(filters) : buildProcessPlaceholderDrill('Billing', 'row', 4))} tatRow={3} />
        <SummaryCard title="Delivery Order" tone="lavender" rows={SUMMARY_CARDS.do} />
        <SummaryCard title="Customer Payment" tone="amber" rows={SUMMARY_CARDS.customerPay} />
        <SummaryCard title="Vehicle Delivery" tone="green" rows={SUMMARY_CARDS.delivery} />
        <SummaryCard title="Insurance Payment" tone="lavender" rows={SUMMARY_CARDS.insurance} />
      </section>

      <section className="ad-row5b">
        <ChartPanel title="Inflow vs Delivery Trend (MTD)">
          <svg viewBox="0 0 200 80" width="100%">
            {[40, 55, 48, 62, 50, 58].map((h, i) => (
              <g key={i} onClick={() => openDrill(buildProcessPlaceholderDrill('Trend', `Day ${i + 1}`, h))} style={{ cursor: 'pointer' }}>
                <rect x={12 + i * 30} y={80 - h} width={10} height={h} fill="#3b82f6" />
                <rect x={24 + i * 30} y={80 - h * 0.85} width={10} height={h * 0.85} fill="#22c55e" />
              </g>
            ))}
          </svg>
        </ChartPanel>
        <ChartPanel title="Revenue Target vs Achievement">
          <svg viewBox="0 0 120 70" width="100%">
            <path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="#e5e7eb" strokeWidth="10" />
            <path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="#22c55e" strokeWidth="10" strokeDasharray={`${BILLING_ACHIEVEMENT_PCT * 1.57} 200`} />
            <text x="60" y="42" textAnchor="middle" fontSize="14" fontWeight="700">{BILLING_ACHIEVEMENT_PCT}%</text>
            <text x="60" y="55" textAnchor="middle" fontSize="8">₹27.50 L / ₹30.00 L</text>
          </svg>
          <button type="button" className="ad-btn ad-btn--ghost" style={{ marginTop: 4, fontSize: 10 }} onClick={() => openDrill(buildBillingMtdDrill(filters))}>View lines</button>
        </ChartPanel>
        <ChartPanel title="Stage TAT Compliance">
          {['Estimate 80%', 'Intimation 92%', 'Survey 85%', 'Repair 76%'].map((t) => (
            <div key={t} className="ad-bar-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <span>{t.split(' ')[0]}</span>
              <div className="ad-bar-track"><div className="ad-bar-fill" style={{ width: t.split(' ')[1], background: '#22c55e' }} /></div>
            </div>
          ))}
        </ChartPanel>
        <ChartPanel title="Insurance Outstanding – Ageing">
          <svg viewBox="0 0 200 70" width="100%">
            {INSURANCE_AGEING_BUCKETS.map((b, i) => {
              const h = b.amount / 25_000
              return (
                <rect
                  key={b.bucket}
                  x={8 + i * 38}
                  y={70 - h}
                  width={28}
                  height={h}
                  fill={b.color}
                  style={{ cursor: 'pointer' }}
                  onClick={() => openDrill(buildInsuranceAgeingDrill('ALL', b.bucket, filters))}
                />
              )
            })}
          </svg>
        </ChartPanel>
        <div className="ad-chart-panel" style={{ padding: 0 }}>
          <div className="ad-ex-panel__head">⚠ Exceptions &amp; Escalations</div>
          {EXCEPTIONS.map((ex) => (
            <div key={ex.label} className="ad-ex-row">
              <button type="button" style={{ border: 'none', background: 'none', cursor: 'pointer', font: 'inherit', textAlign: 'left' }} onClick={() => {
                if (ex.label.includes('Denting')) openDrill(buildDentingOverdueDrill(filters))
                else openDrill(buildProcessPlaceholderDrill('Exception', ex.label, ex.count))
              }}>{ex.label}</button>
              <span className="ad-ex-badge">{ex.count}</span>
            </div>
          ))}
        </div>
      </section>

      <p className="ad-muted" style={{ marginTop: 4 }}>
        18-stage workflow available from Live WIP drill-down · sample cutoff 03-12-2026 IST · Denting Work shows {laneCounts['Denting Work']} vehicles (click bar, donut or stage row).
      </p>
    </div>
  )
}

function Kpi({ label, value, trend, tint, badge, onClick }: { label: string; value: string; trend?: string; tint: string; badge?: string; onClick: () => void }) {
  return (
    <button type="button" className={`ad-kpi-card ad-kpi-card--tint-${tint}`} onClick={onClick} aria-label={`${label} ${value}`}>
      <div className="ad-kpi-card__head">{label}</div>
      <div className="ad-kpi-card__val">{value}</div>
      {trend ? <div className="ad-kpi-card__trend">{trend}</div> : null}
      {badge ? <span className="ad-badge-achieve">{badge} achieved</span> : null}
    </button>
  )
}

function MatrixRow({ label, values, pending, ok, onCell }: { label: string; values: (number | string)[]; pending?: boolean; ok?: boolean; onCell?: (i: number) => void }) {
  return (
    <tr className={pending ? 'is-pending' : undefined}>
      <td>{label}</td>
      {values.map((v, i) => (
        <td key={i} className={ok ? 'is-ok' : undefined}>
          {onCell ? <button type="button" onClick={() => onCell(i)}>{v}</button> : v}
        </td>
      ))}
    </tr>
  )
}

function SummaryCard({ title, tone, rows, onRow, tatRow }: { title: string; tone: string; rows: Record<string, string | number> | string[][]; onRow?: (i: number) => void; tatRow?: number }) {
  const entries = Array.isArray(rows)
    ? rows
    : Object.entries(rows).map(([k, v]) => [k.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase()), String(v)])
  return (
    <div className="ad-summary">
      <div className={`ad-summary__head ad-summary__head--${tone}`}>{title}</div>
      <table>
        <tbody>
          {entries.map(([l, v], i) => (
            <tr key={l} className={tatRow === i ? 'is-tat' : undefined}>
              <td>
                {onRow ? (
                  <button type="button" onClick={() => onRow(i)}>{l}</button>
                ) : l}
              </td>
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

function polarToCartesian(cx: number, cy: number, r: number, angle: number) {
  const rad = ((angle - 90) * Math.PI) / 180
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) }
}

function describeArc(cx: number, cy: number, r: number, start: number, end: number) {
  if (end - start >= 360) end = start + 359.99
  const s = polarToCartesian(cx, cy, r, end)
  const e = polarToCartesian(cx, cy, r, start)
  const large = end - start <= 180 ? '0' : '1'
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 0 ${e.x} ${e.y} L ${cx} ${cy} Z`
}