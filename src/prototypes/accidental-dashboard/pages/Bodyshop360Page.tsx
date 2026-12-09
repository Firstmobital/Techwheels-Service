import { useMemo, type ReactNode } from 'react'
import { useDashboard } from '../useAccidentalDashboard'
import { computeExecutiveKpis, computeInsuranceAgeingBucketsGlobal } from '../data/aggregates'
import { wipFloorGrid, wipVehicleRows, totalLiveOnFloor } from '../data/floorOpsMetrics'
import { dashboard360Period, dashboardLiveSnapshotFilters } from '../data/dashboardFilters'
import { todayIstYmd } from '../data/timeUtils'
import {
  computeCapacity,
  computeDueNext3,
  computeExceptions360,
  computeHeadlineKpis,
  computeHolds,
  computeInsurers,
  computeManpower,
  computeMoneyPending,
  computeParts,
  computeQuality,
  computeRevenue,
  computeSaLeaderboard,
  computeStageTat,
  computeSurveyors,
  computeTrend14,
  computeWipAgeing,
  formatHours,
  formatInr,
  formatPct,
  type Kpi360,
} from '../data/metrics360'
import {
  buildBillingMtdDrill,
  buildCardListDrill,
  buildInsuranceAgeingDrill,
  buildLiveWipDrill,
  buildProcessFlowDrill,
} from '../drill'
import { EXEC_FLOOR_WORK_LANE_COLORS } from '../laneLabels'
import { FloorReportCard } from '../components/FloorReportCard'
import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import { inferVehicleTypeFromModel } from '../../../lib/api/reception'

const KPI_PULSE_KEYS = new Set(['in1', 'wip', 'del1'])
const KPI_NOTE_CLASS: Record<Kpi360['tone'], string> = {
  good: 'bs360-kpi__note--good',
  warn: 'bs360-kpi__note--warn',
  bad: 'bs360-kpi__note--bad',
  neutral: '',
}
const TILE_VAL_CLASS: Record<'good' | 'warn' | 'bad' | 'neutral', string> = {
  good: 'bs360-tile__val--good',
  warn: 'bs360-tile__val--warn',
  bad: 'bs360-tile__val--bad',
  neutral: '',
}
const STATUS_PILL: Record<string, string> = {
  'On track': 'bs360-pill--good',
  Watch: 'bs360-pill--warn',
  Breach: 'bs360-pill--bad',
  'No vehicles': 'bs360-pill--muted',
}

export function Bodyshop360Page({ onOpenInputs }: { onOpenInputs?: () => void }) {
  const { filters, dataset, openDrill, openVisit, dataLoading, loadProgress } = useDashboard()
  const showInitialLoad = dataLoading && dataset.repairCards.length === 0
  const period = useMemo(() => dashboard360Period(filters), [filters])
  const liveFilters = useMemo(() => dashboardLiveSnapshotFilters(filters), [filters.reportingDate])

  const base = useMemo(() => computeExecutiveKpis(dataset, filters), [dataset, filters])
  const kpis = useMemo(() => computeHeadlineKpis(dataset, filters, base), [dataset, filters, base])
  const tat = useMemo(() => computeStageTat(dataset, filters), [dataset, filters])
  const ageing = useMemo(() => computeWipAgeing(dataset, filters), [dataset, filters])
  const holds = useMemo(() => computeHolds(dataset, filters), [dataset, filters])
  const onFloor = useMemo(() => totalLiveOnFloor(dataset, filters), [dataset, filters])
  const wipGrid = useMemo(() => wipFloorGrid(dataset, filters), [dataset, filters])
  const floorRows = useMemo(() => wipVehicleRows(dataset, filters), [dataset, filters])
  const capacity = useMemo(() => computeCapacity(dataset, filters, onFloor), [dataset, filters, onFloor])
  const trend = useMemo(() => computeTrend14(dataset, filters), [dataset, filters])
  const due = useMemo(() => computeDueNext3(dataset, filters), [dataset, filters])
  const insurers = useMemo(() => computeInsurers(dataset, filters), [dataset, filters])
  const surveyors = useMemo(() => computeSurveyors(dataset, filters), [dataset, filters])
  const revenue = useMemo(() => computeRevenue(dataset, filters), [dataset, filters])
  const money = useMemo(() => computeMoneyPending(dataset, filters, base.customerOutstandingInr), [dataset, filters, base.customerOutstandingInr])
  const insAgeing = useMemo(() => computeInsuranceAgeingBucketsGlobal(dataset, filters), [dataset, filters])
  const parts = useMemo(() => computeParts(dataset, filters), [dataset, filters])
  const manpower = useMemo(() => computeManpower(dataset, filters), [dataset, filters])
  const quality = useMemo(() => computeQuality(dataset, filters), [dataset, filters])
  const exceptions = useMemo(() => computeExceptions360(dataset, filters), [dataset, filters])
  const sas = useMemo(() => computeSaLeaderboard(dataset, filters), [dataset, filters])

  const listDrill = (title: string, cards: RepairCard[], subtitle = 'Click a vehicle to see its details') =>
    openDrill(buildCardListDrill(dataset, title, subtitle, cards))

  const openKpi = (key: string) => {
    if (key === 'wip') openDrill(buildLiveWipDrill(dataset, liveFilters, 'physical'))
    else if (key === 'bill') openDrill(buildBillingMtdDrill(dataset, filters))
    else if (key === 'ins') openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', 'ALL', liveFilters))
    else if (key === 'in1') openDrill(buildProcessFlowDrill(dataset, filters, 'Inflow', 'Today (IST)', { receivedOnYmd: todayIstYmd() }))
    else if (key === 'in2') openDrill(buildProcessFlowDrill(dataset, filters, 'Inflow', 'Vehicles received'))
    else if (key === 'cus') openDrill(buildProcessFlowDrill(dataset, liveFilters, 'Customer payment', 'Outstanding', { kind: 'customer' }))
  }

  const maxAge = Math.max(1, ...ageing.map((a) => a.count))
  const maxTrend = Math.max(1, ...trend.map((d) => Math.max(d.inflow, d.delivery)))
  const maxIns = Math.max(1, ...insAgeing.map((b) => b.amount))
  const holdTotal = holds.reduce((s, h) => s + h.count, 0)
  const exceptionTotal = exceptions.reduce((s, e) => s + e.cards.length, 0)
  const wipTotal = ageing.reduce((s, a) => s + a.count, 0)

  return (
    <div className="bs360">
      {showInitialLoad ? (
        <div className="bs360-load" role="status" aria-live="polite">
          <p className="bs360-load__title">Loading bodyshop data</p>
          <p className="bs360-load__detail">
            {loadProgress?.detail ?? 'Fetching repair cards and floor assignments for the selected period.'}
          </p>
        </div>
      ) : null}

      {!dataset.extras.inputsAvailable && !dataLoading ? (
        <div className="bs360-banner" role="status">
          New input tables are not in the database yet, so parts, attendance, targets and hold reasons show as empty.
          They fill in once the latest database update is applied.
        </div>
      ) : null}

      {!showInitialLoad ? (
      <>
      <section className="bs360-kpis" aria-label="Headline numbers">
        {kpis.map((k) => (
          <button
            key={k.key}
            type="button"
            className={`bs360-card bs360-kpi${KPI_PULSE_KEYS.has(k.key) ? ' bs360-kpi--pulse' : ''}`}
            onClick={() => openKpi(k.key)}
          >
            <span className="bs360-kpi__label">{k.label}</span>
            <span className="bs360-kpi__val">{k.value}</span>
            <span className={`bs360-kpi__note ${KPI_NOTE_CLASS[k.tone]}`.trim()}>{k.note}</span>
          </button>
        ))}
      </section>

      <h2 className="bs360-sec">1 · Flow &amp; TAT</h2>
      <section className="bs360-row">
        <Card title="Stage-wise TAT vs target" sub="Live WIP vehicles · time in current stage" grow={2} min={540}>
          <div className="bs360-scroll">
            <table className="bs360-tbl">
              <thead>
                <tr><th>Stage</th><th className="num">Vehicles</th><th className="num">Target</th><th className="num">Avg time so far</th><th className="num">Within target</th><th>Status</th></tr>
              </thead>
              <tbody>
                {tat.map((t) => (
                  <tr key={t.key}>
                    <td>{t.label}<div className="bs360-sub">{t.stages}</div></td>
                    <td className="num">
                      <button type="button" className="bs360-link" onClick={() => listDrill(`${t.label} — Live WIP`, t.pendingCards, `${t.breachCards.length} already past ${formatHours(t.targetHours)} target`)}>
                        {t.pending}</button>{t.breachCards.length ? <> <button type="button" className="bs360-link bs360-mini-bad" onClick={() => listDrill(`${t.label} — past target`, t.breachCards, `In this stage longer than ${formatHours(t.targetHours)}`)}>({t.breachCards.length} late)</button></> : null}
                    </td>
                    <td className="num">{formatHours(t.targetHours)}</td>
                    <td className="num">{formatHours(t.avgHours)}</td>
                    <td className="num">{formatPct(t.compliance)}</td>
                    <td><span className={`bs360-pill ${STATUS_PILL[t.status]}`}>{t.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card title="WIP ageing" sub={`${wipTotal} vehicles`} min={300}>
          {ageing.map((a) => (
            <BarRow key={a.key} label={a.label} value={a.count} pct={(a.count / maxAge) * 100} color={a.color} onClick={() => listDrill(`WIP aged ${a.label}`, a.cards)} />
          ))}
          <div className="bs360-h3 bs360-mt">On hold <span className="bs360-sub">{holdTotal} vehicles</span></div>
          {holds.length === 0 ? <p className="bs360-empty">No vehicles on hold.</p> : holds.map((h) => (
            <ListRow key={h.code} label={h.label} value={`${h.count}${h.avgDays != null ? ` · ${h.avgDays.toFixed(1)} d avg` : ''}`} onClick={() => listDrill(`On hold — ${h.label}`, h.cards)} />
          ))}
        </Card>

        <Card title="Where Live WIP cars are" sub={`${wipGrid.total} Live WIP · ${onFloor} on floor`} min={420}>
          <div className="bs360-scroll">
          <table className="bs360-tbl">
            <thead><tr><th>Stage</th><th className="num">2nd floor</th><th className="num">3rd floor</th><th className="num">Floor not assigned</th><th className="num">Total</th></tr></thead>
            <tbody>
              {wipGrid.rows.map((r) => {
                const all = [...r.cells['Second Floor'], ...r.cells['Third Floor'], ...r.cells.none]
                const cell = (list: typeof all, where: string) => list.length
                  ? <button type="button" className="bs360-link" onClick={() => listDrill(`${where} — ${r.label}`, list)}>{list.length}</button>
                  : '·'
                const lane = r.group === 'floor' ? (r.key as keyof typeof EXEC_FLOOR_WORK_LANE_COLORS) : null
                return (
                  <tr key={r.key} className={all.length === 0 ? 'bs360-row-idle' : undefined}>
                    <td>{lane ? <span className="bs360-lane"><span className="bs360-sw" style={{ background: EXEC_FLOOR_WORK_LANE_COLORS[lane] }} />{r.label}</span> : r.label}</td>
                    <td className="num">{cell(r.cells['Second Floor'], '2nd floor')}</td>
                    <td className="num">{cell(r.cells['Third Floor'], '3rd floor')}</td>
                    <td className="num">{cell(r.cells.none, 'Floor not assigned')}</td>
                    <td className="num">{all.length ? <button type="button" className="bs360-link" onClick={() => listDrill(r.label, all)}><strong>{all.length}</strong></button> : '·'}</td>
                  </tr>
                )
              })}
              <tr>
                <td><strong>Total Live WIP</strong></td>
                {(['Second Floor', 'Third Floor', 'none'] as const).map((z) => {
                  const list = wipGrid.rows.flatMap((r) => r.cells[z])
                  const label = z === 'none' ? 'Floor not assigned' : z === 'Second Floor' ? '2nd floor' : '3rd floor'
                  return <td key={z} className="num">{list.length ? <button type="button" className="bs360-link" onClick={() => listDrill(`${label} — all Live WIP`, list)}><strong>{list.length}</strong></button> : <strong>0</strong>}</td>
                })}
                <td className="num"><button type="button" className="bs360-link" onClick={() => listDrill('All Live WIP', wipGrid.rows.flatMap((r) => [...r.cells['Second Floor'], ...r.cells['Third Floor'], ...r.cells.none]))}><strong>{wipGrid.total}</strong></button></td>
              </tr>
            </tbody>
          </table>
          </div>
          <h3 className="bs360-h3 bs360-mt">Each vehicle · time at current step</h3>
          {floorRows.length === 0 ? <p className="bs360-empty">No Live WIP vehicles.</p> : (
            <div className="bs360-scroll" style={{ maxHeight: 360, overflowY: 'auto' }}>
              <table className="bs360-tbl">
                <thead>
                  <tr>
                    <th>Reg no.</th>
                    <th>Job card</th>
                    <th>Floor</th>
                    <th>Current step</th>
                    <th>Worker</th>
                    <th className="num">At this step</th>
                    <th className="num">In workshop</th>
                    <th>Advisor</th>
                  </tr>
                </thead>
                <tbody>
                  {floorRows.map((r) => {
                    const reg = String(r.card.reg_number ?? '').trim() || '—'
                    const visit = dataset.visits.find((v) => v.visitId === `RC-${r.card.id}`)
                    const ev = isLiveWipEv(reg, visit?.model ?? '')
                    return (
                      <tr key={r.card.id}>
                        <td>
                          <button type="button" className={`bs360-link${ev ? ' bs360-reg-ev' : ''}`} onClick={() => openVisit(`RC-${r.card.id}`)}>
                            {reg}
                          </button>
                        </td>
                        <td className="bs360-sub">{r.card.job_card_no}</td>
                        <td>{r.zone === 'Second Floor' ? '2nd floor' : r.zone === 'Third Floor' ? '3rd floor' : <span className="bs360-mini-bad">Floor not assigned</span>}</td>
                        <td>
                          {r.lane ? (
                            <span className="bs360-lane">
                              <span className="bs360-sw" style={{ background: EXEC_FLOOR_WORK_LANE_COLORS[r.lane] }} />
                              {r.stageLabel}
                            </span>
                          ) : (
                            r.stageLabel
                          )}
                        </td>
                        <td>{r.worker || '—'}</td>
                        <td className="num">
                          {stepAgeCell(r.stageSince)}
                        </td>
                        <td className="num">{ageText(r.inWorkshopSince)}</td>
                        <td>{String(r.card.sa_name ?? '').trim() || <span className="bs360-mini-bad">Advisor not appointed</span>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="bs360-foot">
            {capacity.bays > 0 ? <>Bay capacity {capacity.bays} · Utilisation <strong>{capacity.utilisation}%</strong></> : <>Bay capacity not set{onOpenInputs ? <> · <button type="button" className="bs360-link" onClick={onOpenInputs}>Set in Inputs</button></> : null}</>}
          </div>
        </Card>
      </section>

      <section className="bs360-row">
        <Card title="Inflow vs delivery, last 14 days" sub={<><span className="bs360-sw" style={{ background: 'var(--bs360-accent)' }} /> Inflow <span className="bs360-sw" style={{ background: '#F97316' }} /> Delivery</>} grow={2} min={540}>
          <div className="bs360-trend" role="img" aria-label="Daily inflow and delivery for the last 14 days">
            {trend.map((d) => (
              <div key={d.ymd} className="bs360-trend__day" title={`${d.ymd}: ${d.inflow} in, ${d.delivery} delivered`}>
                <div className="bs360-trend__bars">
                  <div style={{ height: `${(d.inflow / maxTrend) * 100}%`, background: 'var(--bs360-accent)' }} />
                  <div style={{ height: `${(d.delivery / maxTrend) * 100}%`, background: '#F97316' }} />
                </div>
                <span>{d.label}</span>
              </div>
            ))}
          </div>
        </Card>
        <Card title="Deliveries due next 3 days" min={300}>
          {due.rows.map((r) => (
            <ListRow key={r.ymd} label={r.label} value={<><strong>{r.cards.length}</strong> <span className="bs360-sub">· {r.atRisk.length} at risk</span></>} onClick={() => listDrill(`Promised for ${r.label}`, r.cards, `${r.atRisk.length} not yet past floor work`)} />
          ))}
          <p className="bs360-note">At risk = still before QC on the promised day.{' '}
            {due.missingPromise.length ? <button type="button" className="bs360-link" onClick={() => listDrill('Active vehicles without promise date', due.missingPromise)}>{due.missingPromise.length} active vehicles have no promise date.</button> : null}
          </p>
        </Card>
      </section>

      <h2 className="bs360-sec">2 · Floor-wise report</h2>
      <section className="bs360-row">
        <FloorReportCard />
      </section>

      <h2 className="bs360-sec">3 · Insurance &amp; money</h2>
      <section className="bs360-row">
        <Card title="Insurer-wise performance" sub="Cases received in period" grow={2} min={560}>
          <div className="bs360-scroll">
            <table className="bs360-tbl">
              <thead><tr><th>Insurer</th><th className="num">Cases</th><th className="num">Estimate</th><th className="num">Approved</th><th className="num">Approval %</th><th className="num">Outstanding</th><th className="num">Approval TAT</th></tr></thead>
              <tbody>
                {insurers.length === 0 ? <tr><td colSpan={7} className="bs360-empty">No insurance cases in this period.</td></tr> : insurers.slice(0, 8).map((i) => (
                  <tr key={i.name}>
                    <td><button type="button" className="bs360-link" onClick={() => listDrill(`${i.name} — cases`, i.cards)}>{i.name}</button></td>
                    <td className="num">{i.cases}</td>
                    <td className="num">{formatInr(i.estimate)}</td>
                    <td className="num">{i.approved ? formatInr(i.approved) : '—'}</td>
                    <td className="num">{formatPct(i.approvalPct)}</td>
                    <td className="num">{formatInr(i.outstanding)}</td>
                    <td className="num">{formatHours(i.avgApprovalHours)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {surveyors.length ? (
            <>
              <div className="bs360-h3 bs360-mt">Surveyors</div>
              <div className="bs360-scroll">
                <table className="bs360-tbl">
                  <thead><tr><th>Surveyor</th><th className="num">Surveys done</th><th className="num">Avg survey TAT</th><th className="num">Pending</th></tr></thead>
                  <tbody>
                    {surveyors.map((s) => (
                      <tr key={s.name}>
                        <td>{s.name}</td><td className="num">{s.done}</td><td className="num">{formatHours(s.avgHours)}</td>
                        <td className="num"><button type="button" className="bs360-link" onClick={() => listDrill(`${s.name} — survey pending`, s.pendingCards)}>{s.pending}</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </Card>

        <Card title="Revenue split" sub={formatInr(revenue.total)} min={300}>
          {revenue.total > 0 ? (
            <>
              <div className="bs360-stack" aria-hidden>
                {revenue.slices.map((s) => <div key={s.label} style={{ width: `${s.pct}%`, background: s.color }} />)}
              </div>
              {revenue.slices.map((s) => (
                <div key={s.label} className="bs360-kv"><span><span className="bs360-sw" style={{ background: s.color }} /> {s.label}</span><span>{formatInr(s.amount)} <span className="bs360-sub">({s.pct}%)</span></span></div>
              ))}
              <div className="bs360-foot">
                {revenue.matched ? <>Labour/parts from CRM invoices ({revenue.matched} of {revenue.invoices}) · </> : null}Avg ticket {formatInr(revenue.avgTicket)} · Insurance {formatInr(revenue.avgInsurance)} · Cash {formatInr(revenue.avgCash)}
                {revenue.paintPctOfLabour != null ? <> · Paint material {revenue.paintPctOfLabour}% of labour</> : null}
              </div>
            </>
          ) : <p className="bs360-empty">No invoices in this period.</p>}
        </Card>

        <Card title="Money pending" min={270}>
          {money.map((m) => (
            <ListRow key={m.key} label={m.label} value={<strong>{m.value}</strong>} onClick={
              m.key === 'cus' ? () => openDrill(buildProcessFlowDrill(dataset, liveFilters, 'Customer payment', 'Outstanding', { kind: 'customer' }))
                  : () => listDrill(m.label, m.cards)
            } />
          ))}
          <div className="bs360-h3 bs360-mt">Insurance O/s ageing</div>
          {insAgeing.map((b) => (
            <BarRow key={b.bucket} label={b.label} value={formatInr(b.amount)} pct={(b.amount / maxIns) * 100} color={b.color} onClick={() => openDrill(buildInsuranceAgeingDrill(dataset, 'ALL', b.bucket, liveFilters))} />
          ))}
        </Card>
      </section>

      <h2 className="bs360-sec">4 · Parts, people &amp; quality</h2>
      <section className="bs360-row">
        <Card title="Parts" sub={parts.avgWaitDays != null ? `Avg wait ${parts.avgWaitDays.toFixed(1)} d` : undefined} min={280}>
          <div className="bs360-tiles">
            {parts.tiles.map((t) => (
              <Tile key={t.key} label={t.label} value={t.value} tone={t.tone} onClick={t.cards.length ? () => listDrill(`Parts — ${t.label}`, t.cards) : undefined} />
            ))}
          </div>
          {!parts.hasData ? <p className="bs360-note">Parts are entered per vehicle on the repair card (Overview → Dashboard details).</p> : null}
        </Card>

        <Card title="Manpower & productivity" sub={manpower.attendanceMarked ? `Present ${manpower.presentTotal} of ${manpower.strength}` : `Attendance not marked today · ${manpower.strength} staff`} grow={2} min={480}>
          <div className="bs360-scroll">
            <table className="bs360-tbl">
              <thead><tr><th>Role</th><th className="num">Present</th><th className="num">Working now</th><th className="num">Done today</th><th className="num">Done in period</th><th className="num">Panels / day</th><th className="num">Efficiency</th></tr></thead>
              <tbody>
                {manpower.rows.map((r) => (
                  <tr key={r.key}>
                    <td>{r.label}</td>
                    <td className="num">{r.presentToday == null ? '—' : `${r.presentToday} / ${r.strength}`}</td>
                    <td className="num">{r.activeNow}</td>
                    <td className="num">{r.doneToday}</td>
                    <td className="num">{r.doneInPeriod}</td>
                    <td className="num">{r.panelsPerDay ?? '—'}</td>
                    <td className="num">{formatPct(r.efficiency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="bs360-note">Efficiency = standard hours of jobs finished ÷ (days present × 8 h). Needs attendance and standard hours on cards.</p>
        </Card>

        <Card title="Quality & customer" min={300}>
          <div className="bs360-tiles">
            {quality.tiles.map((t) => (
              <Tile key={t.key} label={t.label} value={t.value} note={t.note} onClick={t.cards.length ? () => listDrill(t.label, t.cards) : undefined} />
            ))}
          </div>
        </Card>
      </section>

      <h2 className="bs360-sec">5 · Act now</h2>
      <section className="bs360-row">
        <Card title="Exceptions & escalations" sub={`${exceptionTotal} open`} grow={2} min={560}>
          <div className="bs360-grid2">
            {exceptions.map((e) => (
              <button key={e.key} type="button" className="bs360-list" onClick={() => listDrill(e.label, e.cards)}>
                <span>{e.label}</span>
                <span className={`bs360-pill ${e.cards.length === 0 ? 'bs360-pill--muted' : e.severity === 'high' ? 'bs360-pill--bad' : e.severity === 'medium' ? 'bs360-pill--warn' : 'bs360-pill--muted'}`}>{e.cards.length}</span>
              </button>
            ))}
          </div>
        </Card>
        <Card title="Service advisor leaderboard" sub={period.isAll ? 'All time · Live WIP now' : 'Completed in period · Live WIP now'} min={420}>
          <div className="bs360-scroll">
            <table className="bs360-tbl">
              <thead><tr><th>SA</th><th className="num">Inflow</th><th className="num">Live WIP</th><th className="num">Completed</th><th className="num">Avg time to complete</th><th className="num">Billing</th></tr></thead>
              <tbody>
                {sas.length === 0 ? <tr><td colSpan={6} className="bs360-empty">No advisor activity.</td></tr> : sas.map((s) => (
                  <tr key={s.key}>
                    <td>{s.key === '~' ? <span className="bs360-mini-bad">{s.name}</span> : s.name}</td>
                    <td className="num">{s.inflow}</td>
                    <td className="num">{s.liveWip ? <button type="button" className="bs360-link" onClick={() => listDrill(`${s.name} — Live WIP`, s.wipCards)}>{s.liveWip}</button> : 0}</td>
                    <td className="num">{s.completed ? <button type="button" className="bs360-link" onClick={() => listDrill(`${s.name} — completed`, s.completedCards, 'Billed in this period (bill = delivered)')}>{s.completed}</button> : 0}</td>
                    <td className="num">{s.avgDays == null ? '—' : `${s.avgDays.toFixed(1)} d`}</td>
                    <td className="num">{formatInr(s.billing)}</td>
                  </tr>
                ))}
                {sas.length ? (() => {
                  const wip = sas.flatMap((x) => x.wipCards)
                  const done = sas.flatMap((x) => x.completedCards)
                  const days = sas.filter((x) => x.avgDays != null).reduce((acc, x) => ({ d: acc.d + (x.avgDays as number) * x.completed, n: acc.n + x.completed }), { d: 0, n: 0 })
                  return (
                    <tr>
                      <td><strong>Total</strong></td>
                      <td className="num"><strong>{sas.reduce((t, x) => t + x.inflow, 0)}</strong></td>
                      <td className="num"><button type="button" className="bs360-link" onClick={() => listDrill('All advisors — Live WIP', wip)}><strong>{wip.length}</strong></button></td>
                      <td className="num"><button type="button" className="bs360-link" onClick={() => listDrill('All advisors — completed', done)}><strong>{done.length}</strong></button></td>
                      <td className="num"><strong>{days.n ? `${(days.d / days.n).toFixed(1)} d` : '—'}</strong></td>
                      <td className="num"><strong>{formatInr(sas.reduce((t, x) => t + x.billing, 0))}</strong></td>
                    </tr>
                  )
                })() : null}
              </tbody>
            </table>
          </div>
          <p className="bs360-note">Completed = billed in the period. Avg time = received → bill date.</p>
        </Card>
      </section>

      {dataset.extras.errors.length ? (
        <p className="bs360-note" role="status">Some sources could not load: {dataset.extras.errors.join(' · ')}</p>
      ) : null}
      </>
      ) : null}
    </div>
  )
}

function Card({ title, sub, children, grow = 1, min = 300 }: { title: string; sub?: ReactNode; children: ReactNode; grow?: number; min?: number }) {
  return (
    <section className="bs360-card" style={{ flex: `${grow} 1 ${min}px` }}>
      <h3 className="bs360-h3">{title}{sub ? <span className="bs360-sub">{sub}</span> : null}</h3>
      {children}
    </section>
  )
}

function BarRow({ label, value, pct, color, onClick }: { label: string; value: ReactNode; pct: number; color: string; onClick?: () => void }) {
  return (
    <button type="button" className="bs360-bar" onClick={onClick} disabled={!onClick}>
      <span className="bs360-bar__label">{label}</span>
      <span className="bs360-track"><span style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color }} /></span>
      <strong className="bs360-bar__val">{value}</strong>
    </button>
  )
}

function ListRow({ label, value, onClick }: { label: string; value: ReactNode; onClick?: () => void }) {
  return (
    <button type="button" className="bs360-list" onClick={onClick} disabled={!onClick}>
      <span>{label}</span><span>{value}</span>
    </button>
  )
}

function Tile({ label, value, note, tone, onClick }: { label: string; value: string; note?: string; tone?: 'good' | 'warn' | 'bad' | 'neutral'; onClick?: () => void }) {
  return (
    <button type="button" className="bs360-tile" onClick={onClick} disabled={!onClick}>
      <span className="bs360-tile__label">{label}</span>
      <span className={`bs360-tile__val${tone && tone !== 'neutral' ? ` ${TILE_VAL_CLASS[tone]}` : ''}`}>{value}</span>
      {note ? <span className="bs360-tile__note">{note}</span> : null}
    </button>
  )
}

function ageText(iso: string | null): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const h = Math.max(0, (Date.now() - t) / 3_600_000)
  if (h < 1) return `${Math.round(h * 60)} min`
  if (h < 48) return `${h.toFixed(1)} h`
  return `${(h / 24).toFixed(1)} d`
}

function stepAgeCell(iso: string | null): ReactNode {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const days = Math.max(0, Math.floor((Date.now() - t) / 86_400_000))
  const since = new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
  return (
    <>
      <strong>{days}d</strong>
      <span className="bs360-sub" style={{ display: 'block' }}>since {since}</span>
    </>
  )
}

function isLiveWipEv(reg: string, model: string): boolean {
  if (inferVehicleTypeFromModel(model) === 'EV') return true
  const r = reg.replace(/\s+/g, '').toUpperCase()
  return r.includes('EV') || /^\d{2}BH[A-Z0-9]/.test(r)
}
