/**
 * Manager control tab (phase 5), after mockup-reference/Control.dc.html.
 * Figures come from bodyshop_manager_control (one call per period) and the data-problem list
 * from bodyshop_step_data_problems. Every number only counts cards the manager can see.
 */
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  getManagerControl,
  isStepsNotInstalledError,
  listDataProblems,
  type DataProblemRow,
  type ManagerControl as ControlData,
} from '../../lib/api/bodyshopSteps'
import { formatWorkingDuration, type WorkCalendar } from '../../lib/bodyshopSteps/clock'
import { HOLD_REASONS } from '../../lib/bodyshopSteps/steps'
import { listFloorExceptions, type FloorExceptionRow } from '../../lib/api/bodyshopFloor'
import { fmtDateTime, inr } from './carFormat'

type Period = 'this_month' | 'last_month' | 'last_7' | 'last_30'
const PERIODS: { value: Period; label: string }[] = [
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_7', label: 'Last 7 days' },
  { value: 'last_30', label: 'Last 30 days' },
]

/** Period bounds in IST (the workshop's clock), as ISO instants. */
function periodRange(p: Period, now = new Date()): { from: string; to: string } {
  const IST = 330 * 60_000
  const local = new Date(now.getTime() + IST)
  const y = local.getUTCFullYear()
  const m = local.getUTCMonth()
  const atIst = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm, dd) - IST).toISOString()
  switch (p) {
    case 'this_month':
      return { from: atIst(y, m, 1), to: now.toISOString() }
    case 'last_month':
      return { from: atIst(y, m - 1, 1), to: atIst(y, m, 1) }
    case 'last_7':
      return { from: new Date(now.getTime() - 7 * 86_400_000).toISOString(), to: now.toISOString() }
    case 'last_30':
      return { from: new Date(now.getTime() - 30 * 86_400_000).toISOString(), to: now.toISOString() }
  }
}

const HOLD_CLEARED_BY: Record<string, string> = {
  parts: 'Parts incharge',
  insurance_approval: 'Insurance coordinator',
  customer_approval: 'Advisor',
  surveyor: 'Insurance coordinator',
  payment: 'Accounts',
  other: 'Manager',
}
const holdLabel = (code: string | null) => HOLD_REASONS.find((h) => h.value === code)?.label ?? code ?? ''

/** Calendar time, for holds (they pause the step clock, so working minutes would read 0). */
function clockDuration(minutes: number | null): string {
  if (minutes == null) return '—'
  if (minutes < 60) return `${Math.max(0, Math.round(minutes))} min`
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h`
  const d = Math.round(minutes / (24 * 60))
  return `${d} day${d === 1 ? '' : 's'}`
}

type Tone = 'ok' | 'warn' | 'late' | undefined
const tone = (t: Tone) => (t ? `rtc-tone rtc-tone--${t}` : undefined)
const pctTone = (v: number | null, target = 90): Tone => (v == null ? undefined : v >= target ? 'ok' : v >= target - 15 ? 'warn' : 'late')

type ProblemGroup = { category: string; label: string; fixedBy: string; cards: DataProblemRow[] }

/** Car link of a data-problem row; DO emails that match no car have nothing to open. */
function ProblemCar({ row }: { row: DataProblemRow }) {
  if (row.repair_card_id == null) return <b>{row.reg_number || 'No car'}</b>
  return <Link to={`/bodyshop-repair/board/car/${row.repair_card_id}`}>{row.reg_number || row.job_card_no || `#${row.repair_card_id}`}</Link>
}

export default function ManagerControl({ calendar, branch }: { calendar: WorkCalendar; branch?: string | null }) {
  const [period, setPeriod] = useState<Period>('this_month')
  const [data, setData] = useState<ControlData | null>(null)
  const [problems, setProblems] = useState<DataProblemRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notInstalled, setNotInstalled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [openProblem, setOpenProblem] = useState<string | null>(null)
  /** null = the floor alerts update (DBL-0211) isn't installed: the section stays hidden. */
  const [exceptions, setExceptions] = useState<FloorExceptionRow[] | null>(null)

  useEffect(() => {
    let live = true
    const { from, to } = periodRange(period)
    setLoading(true)
    setError(null)
    Promise.all([getManagerControl(from, to, branch), listDataProblems(branch)])
      .then(([d, p]) => {
        if (!live) return
        setData(d)
        setProblems(p)
      })
      .catch((e: unknown) => {
        if (!live) return
        if (isStepsNotInstalledError(e as { message?: string })) setNotInstalled(true)
        else setError(e instanceof Error ? e.message : 'Could not load Manager control.')
      })
      .finally(() => live && setLoading(false))
    // Floor exceptions load on their own, so an older database never blocks the page.
    listFloorExceptions(from, to)
      .then((x) => live && setExceptions(x))
      .catch(() => live && setExceptions(null))
    return () => {
      live = false
    }
  }, [period, branch])

  const groups = useMemo<ProblemGroup[]>(() => {
    const m = new Map<string, ProblemGroup>()
    for (const r of problems ?? []) {
      const g = m.get(r.category) ?? { category: r.category, label: r.category_label, fixedBy: r.fixed_by, cards: [] }
      g.cards.push(r)
      m.set(r.category, g)
    }
    return [...m.values()].sort((a, b) => b.cards.length - a.cards.length)
  }, [problems])
  const problemCars = useMemo(() => new Set((problems ?? []).filter((p) => p.repair_card_id != null).map((p) => p.repair_card_id)).size, [problems])

  const dur = (m: number | null | undefined) => (m == null ? '—' : formatWorkingDuration(m, calendar))
  const periodLabel = PERIODS.find((p) => p.value === period)?.label.toLowerCase() ?? ''

  if (notInstalled) {
    return (
      <section className="rt-panel">
        <h2>Manager control</h2>
        <p>The Manager control database update (DBL-0206) isn't installed yet. It needs the 9-step update (DBL-0204) first.</p>
      </section>
    )
  }

  const k = data?.kpis

  return (
    <div className="rtm">
      <div className="rtm-head">
        <h2>Manager control</h2>
        <label className="rtm-period">
          <span className="rt-sr">Period</span>
          <select className="rtc-in" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
            {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </label>
      </div>

      {error && <div className="rt-banner rt-banner--err" role="alert">{error}</div>}
      {loading && !data && <div className="rt-skeleton" aria-label="Loading" />}

      {k && data && (
        <>
          <section className="rt-tiles" aria-label="This period">
            <div className="rt-tile">
              <div className="rt-tile__label">Average days, car in → out</div>
              <div className={`rt-tile__num ${tone(k.avg_days_in_out == null ? undefined : k.avg_days_in_out <= 5 ? 'ok' : k.avg_days_in_out <= 7 ? 'warn' : 'late') ?? ''}`}>
                {k.avg_days_in_out ?? '—'}
              </div>
              <div className="rt-tile__meta">Target 5 · {k.delivered} delivered</div>
            </div>
            <div className="rt-tile">
              <div className="rt-tile__label">Steps finished on time</div>
              <div className={`rt-tile__num ${tone(pctTone(k.steps_on_time_pct)) ?? ''}`}>{k.steps_on_time_pct == null ? '—' : `${k.steps_on_time_pct}%`}</div>
              <div className="rt-tile__meta">Target 90% · {k.steps_finished} steps</div>
            </div>
            <div className="rt-tile">
              <div className="rt-tile__label">Promised delivery missed</div>
              <div className={`rt-tile__num ${tone(k.promised_missed ? 'late' : k.promised_known ? 'ok' : undefined) ?? ''}`}>
                {k.promised_missed} <span className="rtm-of">of {k.promised_known}</span>
              </div>
              <div className="rt-tile__meta">Delivered cars with a promised date</div>
            </div>
            <div className="rt-tile">
              <div className="rt-tile__label">QC failed first time</div>
              <div className={`rt-tile__num ${tone(k.qc_fail_cards ? 'warn' : 'ok') ?? ''}`}>{k.qc_fail_cards}</div>
              <div className="rt-tile__meta">{k.qc_top_reason ? `Most common: ${k.qc_top_reason}` : 'No QC fails'}</div>
            </div>
            <div className="rt-tile">
              <div className="rt-tile__label">Short payment, {periodLabel}</div>
              <div className="rt-tile__num">{inr(k.short_total)}</div>
              <div className="rt-tile__meta">{k.short_top_reason ? `Top reason: ${k.short_top_reason}` : 'No short payments recorded'}</div>
            </div>
          </section>

          <section className="rtc-card" aria-labelledby="rtm-steps">
            <h2 id="rtm-steps">Where cars get late: by step</h2>
            <div className="rtc-tablewrap">
              <table className="rtc-table">
                <thead>
                  <tr><th>Step</th><th>Owner</th><th>Cars now</th><th>Overdue now</th><th>Average time</th><th>Limit</th><th>On time, {periodLabel}</th></tr>
                </thead>
                <tbody>
                  {data.by_step.map((s) => (
                    <tr key={s.step}>
                      <th scope="row">{s.step}. {s.label}</th>
                      <td>{s.owner}</td>
                      <td>{s.cars_now}</td>
                      <td className={tone(s.overdue_now ? 'late' : undefined)}>{s.overdue_now}</td>
                      <td className={tone(s.avg_minutes != null && s.avg_minutes > s.limit_minutes ? 'late' : undefined)}>{dur(s.avg_minutes)}</td>
                      <td>{dur(s.limit_minutes)}</td>
                      <td className={tone(pctTone(s.on_time_pct))}>{s.on_time_pct == null ? '—' : `${s.on_time_pct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="rtc-muted">Times are working time (shop hours), with time on hold taken out.</p>
          </section>

          <div className="rtm-grid">
            <section className="rtc-card" aria-labelledby="rtm-overdue">
              <h2 id="rtm-overdue">Overdue now: who was alerted</h2>
              {data.overdue.length ? (
                <div className="rtc-tablewrap">
                  <table className="rtc-table">
                    <thead><tr><th>Car</th><th>Step</th><th>Over by</th><th>Alert sent to</th></tr></thead>
                    <tbody>
                      {data.overdue.map((o) => (
                        <tr key={o.repair_card_id}>
                          <th scope="row">
                            <Link to={`/bodyshop-repair/board/car/${o.repair_card_id}`}>{o.reg_number || o.job_card_no || `#${o.repair_card_id}`}</Link>
                            {o.sa_name && <div className="rtc-muted">{o.sa_name}</div>}
                          </th>
                          <td>{o.step}{o.hold_reason && <div className="rtc-muted">On hold: {holdLabel(o.hold_reason)}</div>}</td>
                          <td className="rtc-tone rtc-tone--late">{dur(o.over_minutes)}</td>
                          <td>{o.alerts ? `Whole team · ${o.alerts} alert${o.alerts === 1 ? '' : 's'}` : <span className="rtc-muted">Not yet (queued with the next check)</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="rtc-muted">No car is overdue right now.</p>}
            </section>

            <section className="rtc-card" aria-labelledby="rtm-holds">
              <h2 id="rtm-holds">Cars on hold: why</h2>
              <div className="rtc-tablewrap">
                <table className="rtc-table">
                  <thead><tr><th>Hold reason</th><th>Cars</th><th>Longest hold</th><th>Who clears it</th></tr></thead>
                  <tbody>
                    {data.holds.map((h) => (
                      <tr key={h.reason}>
                        <th scope="row">{holdLabel(h.reason)}</th>
                        <td>{h.cars}</td>
                        <td className={tone(h.longest_minutes != null && h.longest_minutes > 3 * 24 * 60 ? 'late' : undefined)}>{h.cars ? clockDuration(h.longest_minutes) : '—'}</td>
                        <td>{HOLD_CLEARED_BY[h.reason] ?? 'Manager'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <section className="rtc-card" aria-labelledby="rtm-advisors">
            <h2 id="rtm-advisors">Advisors</h2>
            {data.advisors.length ? (
              <div className="rtc-tablewrap">
                <table className="rtc-table">
                  <thead>
                    <tr><th>Advisor</th><th>Active cars</th><th>Overdue</th><th>Car in → estimate</th><th>Share told before repair</th><th>Data problems</th></tr>
                  </thead>
                  <tbody>
                    {data.advisors.map((a) => (
                      <tr key={a.name}>
                        <th scope="row">{a.name}</th>
                        <td>{a.active}</td>
                        <td className={tone(a.overdue ? 'late' : undefined)}>{a.overdue}</td>
                        <td>{dur(a.in_to_estimate_minutes)}</td>
                        <td className={tone(pctTone(a.told_pct, 100))}>{a.told_pct == null ? '—' : `${a.told_pct}%`}</td>
                        <td className={tone(a.data_problems ? 'warn' : undefined)}>{a.data_problems}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="rtc-muted">No advisor has cars in this period.</p>}
          </section>

          <section className="rtc-card" aria-labelledby="rtm-floor">
            <h2 id="rtm-floor">Floor team</h2>
            {data.floor.length ? (
              <div className="rtc-tablewrap">
                <table className="rtc-table">
                  <thead><tr><th>Person</th><th>Role</th><th>Jobs now</th><th>Done, {periodLabel}</th><th>QC fails</th></tr></thead>
                  <tbody>
                    {data.floor.map((f) => (
                      <tr key={`${f.code ?? f.name}-${f.role}`}>
                        <th scope="row">{f.name}{f.code && f.code !== f.name && <span className="rtc-muted"> · {f.code}</span>}</th>
                        <td>{f.role}</td>
                        <td>{f.jobs_now}</td>
                        <td>{f.done_in_period}</td>
                        <td className={tone(f.qc_fails ? 'late' : undefined)}>{f.qc_fails}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="rtc-muted">No floor work assigned in this period.</p>}
            <p className="rtc-muted">Hours against standard time will show once standard hours per job are set up.</p>
          </section>

          {exceptions && (
            <section className="rtc-card" aria-labelledby="rtm-floor-exc">
              <h2 id="rtm-floor-exc">Floor exceptions</h2>
              <p className="rtc-muted">Cars a manager marked “floor done” although a job was not finished, {periodLabel}.</p>
              {exceptions.length ? (
                <div className="rtc-tablewrap">
                  <table className="rtc-table">
                    <thead><tr><th>When</th><th>Car</th><th>Reason</th><th>By</th></tr></thead>
                    <tbody>
                      {exceptions.map((x) => (
                        <tr key={`${x.repair_card_id}-${x.at}`}>
                          <td>{fmtDateTime(x.at)}</td>
                          <th scope="row">
                            <Link to={`/bodyshop-floor/car/${x.repair_card_id}`}>{x.reg_number || `Card ${x.repair_card_id}`}</Link>
                            {x.job_card_no && <span className="rtc-muted"> · {x.job_card_no}</span>}
                          </th>
                          <td>{x.reason || '—'}</td>
                          <td>{x.by_name || x.by_code || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="rtc-muted">No exceptions in this period.</p>}
            </section>
          )}

          <section className="rtc-card" aria-labelledby="rtm-surveyors">
            <h2 id="rtm-surveyors">Surveyors</h2>
            {data.surveyors.length ? (
              <div className="rtc-tablewrap">
                <table className="rtc-table">
                  <thead>
                    <tr><th>Surveyor</th><th>Phone</th><th>Cars, {periodLabel}</th><th>Car in → survey</th><th>Invoice → DO</th><th>Short payment, % of invoice</th></tr>
                  </thead>
                  <tbody>
                    {data.surveyors.map((s) => (
                      <tr key={s.name}>
                        <th scope="row">{s.name}</th>
                        <td>{s.phone ? <a href={`tel:${s.phone}`}>{s.phone}</a> : '—'}</td>
                        <td>{s.cars}</td>
                        <td>{s.in_to_survey_days == null ? '—' : `${s.in_to_survey_days} days`}</td>
                        <td className={tone(s.invoice_to_do_days != null && s.invoice_to_do_days > 7 ? 'late' : undefined)}>
                          {s.invoice_to_do_days == null ? '—' : `${s.invoice_to_do_days} days`}
                        </td>
                        <td className={tone(s.short_pct != null && s.short_pct > 10 ? 'warn' : undefined)}>{s.short_pct == null ? '—' : `${s.short_pct}%`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="rtc-muted">No surveys in this period.</p>}
          </section>
        </>
      )}

      {problems && (
        <section className="rtc-card rtm-problems" aria-labelledby="rtm-problems">
          <div className="rtc-card__head">
            <h2 id="rtm-problems">Data problems to fix ({problemCars} car{problemCars === 1 ? '' : 's'})</h2>
            <span className="rtc-muted">Active cars only</span>
          </div>
          {groups.length ? (
            <div className="rtc-tablewrap">
              <table className="rtc-table">
                <thead><tr><th>Problem</th><th>Cars</th><th>Example</th><th>Who fixes</th><th><span className="rt-sr">Show cars</span></th></tr></thead>
                <tbody>
                  {groups.map((g) => {
                    const ex = g.cards[0]
                    const open = openProblem === g.category
                    return (
                      <Fragment key={g.category}>
                        <tr>
                          <th scope="row">{g.label}</th>
                          <td>{g.cards.length}</td>
                          <td>
                            <ProblemCar row={ex} />
                            {ex.detail && <span className="rtc-muted"> · {ex.detail}</span>}
                          </td>
                          <td>{g.fixedBy}</td>
                          <td>
                            <button type="button" className="rtc-btn rtc-btn--small" aria-expanded={open} onClick={() => setOpenProblem(open ? null : g.category)}>
                              {open ? 'Hide' : g.cards[0]?.repair_card_id == null ? 'Show emails' : 'Show cars'}
                            </button>
                          </td>
                        </tr>
                        {open && (
                          <tr className="rtm-problem-list">
                            <td colSpan={5}>
                              <ul>
                                {g.cards.map((c) => (
                                  <li key={`${c.repair_card_id}-${c.detail ?? ''}`}>
                                    <ProblemCar row={c} />
                                    <span className="rtc-muted"> · {[c.customer_name, c.sa_name, c.detail].filter(Boolean).join(' · ')}</span>
                                  </li>
                                ))}
                              </ul>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="rtc-ok">No data problems on active cars.</p>}
          <p className="rtc-muted">“DO email not matched”: DO emails from the last 30 days whose claim no. matches no car (Accounts and Recovery see these).</p>
        </section>
      )}
    </div>
  )
}

