// Team load tab of the floor page (Floor v2, phase 4). Visual source: mockup-reference/floor/FloorTeam.dc.html.
// Built from the same board rows as the floor board, plus the floor staff list for people with no cars.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { getFloorWorkLimits, listFloorEmployees, type FloorBoardData, type FloorEmployee, type FloorWorkLimits } from '../../lib/api/bodyshopFloor'
import { NO_INCHARGE } from '../../lib/bodyshopFloor/board'
import {
  inchargeLoad,
  LOAD_LABEL,
  nextLine,
  TEAM_ROLE_LABEL,
  TEAM_ROLES,
  teamMatches,
  teamRows,
  type TeamFilters,
  type TeamRole,
} from '../../lib/bodyshopFloor/team'
import { parseBodyshopFloorRoles } from '../../lib/businessRoles'
import { PersonLimit, RoleLimits } from './TeamLimits'

export default function TeamLoad({ data, loading }: { data: FloorBoardData | null; loading: boolean }) {
  const [staff, setStaff] = useState<FloorEmployee[]>([])
  const [staffError, setStaffError] = useState<string | null>(null)
  const [f, setF] = useState<TeamFilters>({ show: 'all', role: 'all', floor: 'all' })

  const [limits, setLimits] = useState<FloorWorkLimits | null>(null)
  const [limitsError, setLimitsError] = useState<string | null>(null)
  const loadLimits = () => {
    getFloorWorkLimits().then((l) => { setLimits(l); setLimitsError(null) })
      .catch((e) => setLimitsError(e instanceof Error ? e.message : 'Could not load the car limits.'))
  }
  useEffect(loadLimits, [])

  useEffect(() => {
    listFloorEmployees().then(setStaff).catch((e) => setStaffError(e instanceof Error ? e.message : 'Could not load the floor staff.'))
  }, [])

  const rows = useMemo(
    () => (data ? teamRows(data.rows, staff, (s) => parseBodyshopFloorRoles(s.role), data.load, data.calendar) : []),
    [data, staff],
  )
  const incharges = useMemo(() => (data ? inchargeLoad(data.rows) : []), [data])
  const floors = useMemo(() => {
    const set = new Set<string>()
    for (const r of data?.rows ?? []) if (r.bodyshop_floor?.trim()) set.add(r.bodyshop_floor.trim())
    return [...set].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  }, [data])
  // Cars held by each worker across all their jobs: a car counts once, as the database counts it.
  const carsOf = useMemo(() => {
    const m = new Map<string, Set<number>>()
    for (const t of rows) {
      const set = m.get(t.code.toUpperCase()) ?? new Set<number>()
      for (const c of t.cars) set.add(c.cardId)
      m.set(t.code.toUpperCase(), set)
    }
    return m
  }, [rows])
  const base = rows.filter((t) => teamMatches(t, f, true))
  const shown = rows.filter((t) => teamMatches(t, f))
  const load = data?.load

  return (
    <>
      {staffError && <div className="rt-banner rt-banner--err" role="alert">{staffError} Workers with no cars may be missing.</div>}

      {limitsError && <div className="rt-banner rt-banner--err" role="alert">{limitsError}</div>}
      {limits && <RoleLimits limits={limits} onSaved={loadLimits} />}

      <section className="fl-incs" aria-label="Floor incharges">
        {loading && <div className="rt-skeleton fl-inc" aria-hidden="true" />}
        {incharges.map((p) => p.code === NO_INCHARGE ? (
          <div key={p.code} className="fl-inc fl-inc--static fl-inc--warn">
            <span className="fl-inc__label">No incharge yet</span>
            <span className="fl-inc__name">{p.cars} car{p.cars === 1 ? '' : 's'}</span>
            <span className="fl-inc__meta">Pick an incharge first, then the team</span>
          </div>
        ) : (
          <div key={p.code} className="fl-inc fl-inc--static">
            <span className="fl-inc__label">Floor incharge</span>
            <span className="fl-inc__name">{p.name}</span>
            <span className="fl-inc__meta">
              {p.cars} car{p.cars === 1 ? '' : 's'} · {p.late ? `${p.late} overdue` : 'none overdue'} · {p.waiting ? `${p.waiting} waiting for a team` : '0 waiting'}
            </span>
          </div>
        ))}
      </section>

      <section className="rt-filters" aria-label="Team filters">
        <span className="fl-floorlabel">Show</span>
        <button type="button" className="rt-pill" aria-pressed={f.show === 'all'} onClick={() => setF({ ...f, show: 'all' })}>
          All workers · {base.length}
        </button>
        <button type="button" className="rt-pill" aria-pressed={f.show === 'free'} onClick={() => setF({ ...f, show: 'free' })}>
          Free now · {base.filter((t) => t.load === 'free').length}
        </button>
        <button type="button" className="rt-pill" aria-pressed={f.show === 'overloaded'} onClick={() => setF({ ...f, show: 'overloaded' })}>
          Overloaded · {base.filter((t) => t.load === 'overloaded').length}
        </button>
        <select className="rt-select" aria-label="Job" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as TeamRole | 'all' })}>
          <option value="all">All jobs</option>
          {TEAM_ROLES.map((r) => <option key={r} value={r}>{TEAM_ROLE_LABEL[r]}</option>)}
        </select>
        <select className="rt-select" aria-label="Floor" value={f.floor} onChange={(e) => setF({ ...f, floor: e.target.value })}>
          <option value="all">{floors.length === 2 ? 'Both floors' : 'All floors'}</option>
          {floors.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </section>

      <section className="fl-loadwrap" aria-label="Team load" aria-busy={loading}>
        <table className="fl-load">
          <thead>
            <tr>
              <th scope="col" style={{ width: '15%' }}>Worker</th>
              <th scope="col" style={{ width: '10%' }}>Job</th>
              <th scope="col" style={{ width: '8%' }}>Cars given</th>
              <th scope="col" style={{ width: '15%' }}>Car limit</th>
              <th scope="col" style={{ width: '20%' }}>Working on now</th>
              <th scope="col" style={{ width: '20%' }}>Next in line</th>
              <th scope="col" style={{ width: '12%' }}>Load</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7}><div className="rt-skeleton" aria-hidden="true" /></td></tr>
            ) : shown.length === 0 ? (
              <tr><td colSpan={7} className="rtc-muted">No workers match these filters.</td></tr>
            ) : shown.map((t) => (
              <tr key={`${t.code}|${t.role}`}>
                <th scope="row">{t.name}</th>
                <td>{TEAM_ROLE_LABEL[t.role]}</td>
                <td>{t.cars.length}</td>
                <td>
                  <PersonLimit code={t.code} name={t.name} role={t.role} limits={limits}
                    cars={carsOf.get(t.code.toUpperCase())?.size ?? 0} onSaved={loadLimits} />
                </td>
                <td>
                  {t.now ? (
                    <Link to={`/bodyshop-floor/car/${t.now.cardId}`}>{t.now.text}</Link>
                  ) : t.waitingFirst ? (
                    <span className="rtc-muted">Waiting: <Link to={`/bodyshop-floor/car/${t.waitingFirst.cardId}`}>{t.waitingFirst.text}</Link></span>
                  ) : <span className="rtc-muted">—</span>}
                </td>
                <td>{t.next.length ? nextLine(t.next) : <span className="rtc-muted">—</span>}</td>
                <td><span className={`fl-badge fl-load--${t.load}`}>{LOAD_LABEL[t.load]}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rt-rules" aria-label="What the load words mean">
        <span><b>Free now:</b> no job running, even if cars are waiting for them later.</span>
        <span><b>Full:</b> one job running and {load?.full_waiting ?? 2} or more cars in line.</span>
        <span><b>Car limit:</b> cars the worker holds on all their jobs (one car counts once) against their own limit, or the job's limit.</span>
        <span><b>Overloaded:</b> {load?.overloaded_cars ?? 5} or more cars given. The incharge should move some to a free worker.</span>
      </section>
    </>
  )
}
