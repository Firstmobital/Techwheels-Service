import { useMemo } from 'react'
import { ClickableMetric } from '../components/ClickableMetric'
import { useDashboard } from '../DashboardContext'
import {
  buildBillingMtdDrill,
  buildDentingAvgTatDrill,
  buildDentingOverdueDrill,
  buildDentingPendingDrill,
  buildDentingTodayCompletedDrill,
  buildInsuranceAgeingDrill,
  buildLaneDrill,
  buildPhysicalWipDrill,
  buildProcessPlaceholderDrill,
  buildStageDrill,
  buildTatComplianceDrill,
  countByStage,
  laneMetrics,
} from '../drill'
import { executiveKpis, formatInr, PROCESS_SNAPSHOT } from '../metrics'
import { FLOOR_LANES, MANAGEMENT_PROCESSES, WORKFLOW_STAGES } from '../types'

export function ExecutiveDashboardPage() {
  const { filters, openDrill } = useDashboard()
  const kpis = useMemo(() => executiveKpis(filters), [filters])
  const stages = useMemo(() => countByStage(filters), [filters])
  const denting = useMemo(() => laneMetrics('Denting Work', filters), [filters])

  return (
    <>
      <h2 className="ad-section-title" style={{ marginTop: 0 }}>Executive KPIs</h2>
      <div className="ad-kpi-row">
        <ClickableMetric label="Today's Inflow" value={kpis.todayInflow} sub="vehicles received today" payload={() => buildProcessPlaceholderDrill('Inflow', 'Today received', kpis.todayInflow)} />
        <ClickableMetric label="MTD Inflow" value={kpis.mtdInflow} sub="month to reporting date" payload={() => buildProcessPlaceholderDrill('Inflow', 'MTD received', kpis.mtdInflow)} />
        <ClickableMetric label="Physical WIP" value={kpis.physicalWip} sub="on premises at cutoff" tone="blue" payload={() => buildPhysicalWipDrill(filters)} />
        <ClickableMetric label="Today's Delivery" value={kpis.todayDelivery} sub="physical handovers" tone="green" payload={() => buildProcessPlaceholderDrill('Delivery', 'Today', kpis.todayDelivery)} />
        <ClickableMetric label="MTD Delivery" value={kpis.mtdDelivery} sub="month handovers" tone="green" payload={() => buildProcessPlaceholderDrill('Delivery', 'MTD', kpis.mtdDelivery)} />
        <ClickableMetric label="MTD Billing" value={formatInr(kpis.mtdBillingInr)} sub="net billed" payload={() => buildBillingMtdDrill(filters)} />
        <ClickableMetric label="Customer Outstanding" value={formatInr(kpis.customerOutstandingInr)} sub="receivable" tone="amber" payload={() => buildProcessPlaceholderDrill('Customer Payment', 'Outstanding', 5)} />
        <ClickableMetric label="Insurance Outstanding" value={formatInr(kpis.insuranceOutstandingInr)} sub="unsettled claims" tone="red" payload={() => buildInsuranceAgeingDrill('ALL', '31-60', filters)} />
        <ClickableMetric label="Avg Repair TAT" value={`${kpis.avgRepairTatHrs} h`} sub="receipt → delivery" payload={() => buildDentingAvgTatDrill(filters)} />
        <ClickableMetric
          label="TAT Compliance"
          value={`${kpis.tatCompliancePct}%`}
          sub="eligible completions"
          tone={kpis.tatCompliancePct >= 80 ? 'green' : 'amber'}
          payload={() => buildTatComplianceDrill(filters)}
        />
      </div>

      <p className="ad-muted">
        Physical WIP = unique visits on site · Open workflow may include financial closure · Open floor activities may count concurrent lanes on one vehicle.
      </p>

      <h2 className="ad-section-title">18 workflow stages — which vehicle is where?</h2>
      <StageBoard stages={stages} onStage={(stage) => openDrill(buildStageDrill(stage, filters))} />

      <h2 className="ad-section-title">Urgent — management process snapshot</h2>
      <div className="ad-flow-scroll">
        {(['Estimate', 'Intimation', 'Survey'] as const).map((name) => {
          const snap = PROCESS_SNAPSHOT[name]
          return (
            <div key={name} className="ad-flow-card">
              <strong>{name}</strong>
              <div className="ad-lane-metrics" style={{ marginTop: 8 }}>
                <ClickableMetric label="Today completed" value={snap.todayCompleted} tone="green" payload={() => buildProcessPlaceholderDrill(name, 'Today completed', snap.todayCompleted)} />
                <ClickableMetric label="Pending" value={snap.totalPending} payload={() => buildProcessPlaceholderDrill(name, 'Pending', snap.totalPending)} />
                <ClickableMetric label="Beyond TAT" value={snap.beyondTatOpen} tone="red" payload={() => buildProcessPlaceholderDrill(name, 'Beyond TAT', snap.beyondTatOpen)} />
              </div>
              <div className="ad-muted" style={{ marginTop: 8 }}>MTD done {snap.mtdCompleted} · Target {snap.targetTat} · Avg {snap.avgTatMtd}</div>
            </div>
          )
        })}
        {MANAGEMENT_PROCESSES.filter((p) => !['Estimate', 'Intimation', 'Survey'].includes(p)).slice(0, 4).map((p) => (
          <div key={p} className="ad-flow-card">
            <strong>{p}</strong>
            <p className="ad-muted">Full metrics in sidebar module.</p>
          </div>
        ))}
      </div>

      <h2 className="ad-section-title">Floor repair Kanban (by activity)</h2>
      <div className="ad-lanes">
        {FLOOR_LANES.map((lane) => {
          const m = laneMetrics(lane, filters)
          const isDenting = lane === 'Denting Work'
          return (
            <div key={lane} className="ad-lane">
              <h3>{lane}</h3>
              <div className="ad-lane-metrics">
                <ClickableMetric
                  label="Pending"
                  value={m.pending}
                  sub={`${m.uniqueVehicles} vehicles`}
                  tone="blue"
                  payload={() => (isDenting ? buildDentingPendingDrill(filters) : buildLaneDrill(lane, 'pending', filters))}
                />
                <ClickableMetric
                  label="Overdue"
                  value={m.overdue}
                  tone="red"
                  payload={() => (isDenting ? buildDentingOverdueDrill(filters) : buildLaneDrill(lane, 'overdue', filters))}
                />
                {isDenting ? (
                  <>
                    <ClickableMetric label="Today done" value={3} tone="green" payload={() => buildDentingTodayCompletedDrill(filters)} />
                    <ClickableMetric label="Avg TAT" value="5.2 h" payload={() => buildDentingAvgTatDrill(filters)} />
                  </>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>

      {denting.pending === 8 && denting.overdue === 3 ? (
        <p className="ad-muted">Reference snapshot: Denting pending 8 · overdue 3 — click to open those exact vehicles.</p>
      ) : (
        <p className="ad-muted">Denting: {denting.pending} pending · {denting.overdue} overdue (after active filters).</p>
      )}
    </>
  )
}

function StageBoard({ stages, onStage }: { stages: Record<string, number>; onStage: (stage: string) => void }) {
  return (
    <div className="ad-stage-grid">
      {WORKFLOW_STAGES.map((stage) => (
        <button key={stage} type="button" className="ad-stage-btn" onClick={() => onStage(stage)}>
          <div className="ad-stage-btn__n">{stages[stage] ?? 0}</div>
          <div className="ad-stage-btn__l">{stage}</div>
        </button>
      ))}
    </div>
  )
}