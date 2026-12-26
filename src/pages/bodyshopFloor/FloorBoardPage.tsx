// Bodyshop Floor board — Step 5 "Repair on the floor" (Floor v2, phase 2).
// Visual source: mockup-reference/floor/FloorBoard.dc.html. Every rule (job order, clocks, columns)
// comes from bodyshop_floor_board() in the database; this page only draws and filters.
// Until the Floor v2 database update is installed, /bodyshop-floor keeps showing the classic page.
// "?classic=1" also opens the classic page.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getFloorBoard, type FloorBoardData } from '../../lib/api/bodyshopFloor'
import {
  cardView,
  columnLimitLine,
  compareFloorCards,
  FLOOR_COLUMNS,
  floorTiles,
  inchargeTiles,
  matches,
  matchesBase,
  NO_INCHARGE,
  TIMING_LABEL,
  type FloorCardView,
  type FloorFilters,
  type FloorShow,
} from '../../lib/bodyshopFloor/board'
import { downloadFloorExcel, type FloorExportFilter } from './floorExport'
import TeamLoad from './TeamLoad'
import '../bodyshopRepair/repairTracker.css'
import './floorBoard.css'

const ClassicFloorPage = lazy(() => import('../BodyshopFloorPage'))

const SHOWS: { value: FloorShow; label: string }[] = [
  { value: 'all', label: 'All cars' },
  { value: 'late', label: 'Only overdue' },
  { value: 'soon', label: 'Only due soon' },
  { value: 'hold', label: 'Only on hold' },
]
const COLUMN_PAGE = 30
const REFRESH_MS = 120_000

type LoadState =
  | { kind: 'loading' }
  | { kind: 'not_installed' }
  | { kind: 'error'; message: string; data: FloorBoardData | null }
  | { kind: 'ready'; data: FloorBoardData; at: Date }

export default function FloorBoardPage() {
  const [params] = useSearchParams()
  const classic = params.get('classic') === '1'
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const seq = useRef(0)
  const notInstalled = useRef(false)

  const load = useCallback(async () => {
    const my = ++seq.current
    try {
      const data = await getFloorBoard()
      if (my !== seq.current) return
      notInstalled.current = data === null
      setState(data ? { kind: 'ready', data, at: new Date() } : { kind: 'not_installed' })
    } catch (e) {
      if (my !== seq.current) return
      setState((s) => ({
        kind: 'error',
        message: e instanceof Error ? e.message : 'Could not load the floor board.',
        data: s.kind === 'ready' ? s.data : s.kind === 'error' ? s.data : null,
      }))
    }
  }, [])

  useEffect(() => {
    if (classic) return undefined
    void load()
    const t = setInterval(() => {
      if (document.visibilityState === 'visible' && !notInstalled.current) void load()
    }, REFRESH_MS)
    return () => clearInterval(t)
  }, [load, classic])

  if (classic || state.kind === 'not_installed') {
    return (
      <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading…</div>}>
        <ClassicFloorPage />
      </Suspense>
    )
  }

  const data = state.kind === 'ready' ? state.data : state.kind === 'error' ? state.data : null
  return (
    <FloorBoard
      data={data}
      loading={state.kind === 'loading'}
      error={state.kind === 'error' ? state.message : null}
      updatedAt={state.kind === 'ready' ? state.at : null}
      onRefresh={() => void load()}
    />
  )
}

function FloorBoard({ data, loading, error, updatedAt, onRefresh }: {
  data: FloorBoardData | null
  loading: boolean
  error: string | null
  updatedAt: Date | null
  onRefresh: () => void
}) {
  const [params, setParams] = useSearchParams()
  const tab: 'board' | 'team' = params.get('tab') === 'team' ? 'team' : 'board'
  const setTab = (t: 'board' | 'team') => setParams(t === 'team' ? { tab: 'team' } : {}, { replace: true })
  const [filters, setFilters] = useState<FloorFilters>({ floor: 'all', incharge: 'all', show: 'all', q: '' })
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const cal = data?.calendar
  const set = (patch: Partial<FloorFilters>) => setFilters((f) => ({ ...f, ...patch }))

  const rows = useMemo(() => (data ? [...data.rows].sort(compareFloorCards) : []), [data])
  const views = useMemo(
    () => rows.map((r) => ({ row: r, view: cardView(r, data?.models.get(r.repair_card_id) ?? null, cal) })),
    [rows, data, cal],
  )
  const shown = useMemo(() => views.filter((v) => matches(v.view, filters)), [views, filters])
  const tiles = useMemo(() => floorTiles(shown.map((v) => v.view)), [shown])
  const incharges = useMemo(() => inchargeTiles(rows), [rows])
  const floors = useMemo(() => {
    const names = [...new Set(views.map((v) => v.view.floor))].sort((a, b) =>
      (a === 'No floor' ? 1 : 0) - (b === 'No floor' ? 1 : 0) || a.localeCompare(b, 'en', { numeric: true }))
    const base = views.filter((v) => matchesBase(v.view, filters))
    return [
      { id: 'all', label: 'All', count: base.length },
      ...names.map((n) => ({ id: n, label: n, count: base.filter((v) => v.view.floor === n).length })),
    ]
  }, [views, filters])
  const columns = useMemo(() => FLOOR_COLUMNS.map((def) => {
    const cards = shown.filter((v) => v.view.column === def.key)
    return { def, cards, late: cards.filter((v) => v.view.timing === 'overdue').length }
  }), [shown])

  const exportFilters = (): FloorExportFilter[] => [
    { label: 'Search', value: filters.q.trim() || '—' },
    { label: 'Floor', value: filters.floor === 'all' ? 'All floors' : filters.floor },
    { label: 'Floor incharge', value: filters.incharge === 'all' ? 'All' : incharges.find((i) => i.code === filters.incharge)?.name ?? filters.incharge },
    { label: 'Show', value: SHOWS.find((s) => s.value === filters.show)?.label ?? filters.show },
  ]

  const runExport = () => {
    if (!data) return
    if (!shown.length) {
      setExportMsg('No cars match these filters.')
      return
    }
    setExportMsg(null)
    try {
      downloadFloorExcel(shown.map((v) => v.row), data.models, data.calendar, exportFilters())
    } catch (e) {
      setExportMsg(e instanceof Error ? e.message : 'Could not create the file.')
    }
  }

  const n = (v: number) => (loading ? '…' : v)

  return (
    <div className="rt">
      <header className="rt-bar">
        <div className="rt-bar__left">
          <span className="rt-bar__eyebrow">Bodyshop · Step 5</span>
          <h1 className="rt-bar__title">Repair on the floor</h1>
          <nav className="rt-tabs" aria-label="Floor sections">
            <button type="button" className="rt-tab" aria-current={tab === 'board' ? 'page' : undefined} onClick={() => setTab('board')}>Floor board</button>
            <button type="button" className="rt-tab" aria-current={tab === 'team' ? 'page' : undefined} onClick={() => setTab('team')}>Team load</button>
            <Link className="rt-tab" to="/bodyshop-repair/board">Repair Tracker</Link>
            <Link className="rt-tab" to="/bodyshop-floor?classic=1">Classic view</Link>
          </nav>
        </div>
        <div className="rt-bar__actions">
          {updatedAt && (
            <span className="fl-updated">
              Updated {updatedAt.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()}
            </span>
          )}
          {tab === 'board' && (
            <button type="button" className="rt-btn-dark" disabled={!data || loading} onClick={runExport}>Download Excel</button>
          )}
          <button type="button" className="rt-btn-dark" disabled={loading} onClick={onRefresh}>Refresh</button>
        </div>
      </header>

      <main className="rt-main">
        {error && <div className="rt-banner rt-banner--err" role="alert">{error}</div>}
        {exportMsg && <div className="rt-banner rt-banner--err" role="alert">{exportMsg}</div>}

        {tab === 'team' ? <TeamLoad data={data} loading={loading} /> : (
        <>
        <section className="rt-tiles" aria-label="Summary">
          <div className="rt-tile">
            <div className="rt-tile__label">On the floor</div>
            <div className="rt-tile__num">{n(tiles.total)}</div>
            <div className="rt-tile__meta">
              {loading ? ' ' : tiles.byFloor.map(([f, c]) => `${f}: ${c}`).join(' · ') || ' '}
            </div>
          </div>
          <div className="rt-tile rt-tile--soon">
            <div className="rt-tile__label">Waiting for a team</div>
            <div className="rt-tile__num">{n(tiles.waiting)}</div>
            <div className="rt-tile__meta">{data ? columnLimitLine('waiting_team', data.limits) : ' '}</div>
          </div>
          <button type="button" className="rt-tile rt-tile--late" aria-pressed={filters.show === 'late'}
            onClick={() => set({ show: filters.show === 'late' ? 'all' : 'late' })}>
            <div className="rt-tile__label">Overdue</div>
            <div className="rt-tile__num">{n(tiles.late)}</div>
            <div className="rt-tile__meta">Alert sent to whole team</div>
          </button>
          <button type="button" className="rt-tile" aria-pressed={filters.show === 'hold'}
            onClick={() => set({ show: filters.show === 'hold' ? 'all' : 'hold' })}>
            <div className="rt-tile__label">On hold</div>
            <div className="rt-tile__num">{n(tiles.hold)}</div>
            <div className="rt-tile__meta">Parts, extra approval</div>
          </button>
          <div className="rt-tile fl-tile--ok">
            <div className="rt-tile__label">Passed QC today</div>
            <div className="rt-tile__num">{n(tiles.passed)}</div>
            <div className="rt-tile__meta">Moved to the invoice step</div>
          </div>
        </section>

        {incharges.length > 0 && (
          <section className="fl-incs" aria-label="Floor incharges">
            {incharges.map((p) => (
              <button
                key={p.code}
                type="button"
                className={`fl-inc${p.code === NO_INCHARGE ? ' fl-inc--none' : ''}`}
                aria-pressed={filters.incharge === p.code}
                onClick={() => set({ incharge: filters.incharge === p.code ? 'all' : p.code })}
              >
                <span className="fl-inc__label">{p.code === NO_INCHARGE ? 'Not picked yet' : 'Floor incharge'}</span>
                <span className="fl-inc__name">{p.name}</span>
                <span className="fl-inc__meta">{p.cars} car{p.cars === 1 ? '' : 's'} · {p.late ? `${p.late} overdue` : 'none overdue'}</span>
              </button>
            ))}
          </section>
        )}

        <section className="rt-filters" aria-label="Filters">
          <label className="rt-search">
            <span className="rt-sr">Search floor cars</span>
            <input
              type="search"
              className="rt-input"
              placeholder="Search car number, job card or worker"
              value={filters.q}
              onChange={(e) => set({ q: e.target.value })}
            />
          </label>
          <span className="fl-floorlabel">Floor</span>
          {floors.map((f) => (
            <button key={f.id} type="button" className="rt-pill" aria-pressed={filters.floor === f.id} onClick={() => set({ floor: f.id })}>
              {f.label} · {loading ? '…' : f.count}
            </button>
          ))}
          <select className="rt-select" aria-label="Show" value={filters.show} onChange={(e) => set({ show: e.target.value as FloorShow })}>
            {SHOWS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </section>

        <section className="rt-board-scroll" aria-label="Cars by job" aria-busy={loading}>
          <div className="rt-board">
            {columns.map(({ def, cards, late }) => {
              const open = expanded[def.key]
              const visible = open ? cards : cards.slice(0, COLUMN_PAGE)
              return (
                <div className="rt-col fl-col" key={def.key}>
                  <div className="rt-col__head">
                    <div className="rt-col__top">
                      <span className="rt-col__step">{def.tag}</span>
                      <span className="rt-col__count" aria-label={`${cards.length} cars`}>{loading ? '…' : cards.length}</span>
                    </div>
                    <h2 className="rt-col__name">{def.name}</h2>
                    <div className="rt-col__owner">{data ? columnLimitLine(def.key, data.limits) : ' '}</div>
                    {late > 0 && (
                      <div className="rt-col__tags"><span className="rt-tag rt-tag--late">{late} overdue</span></div>
                    )}
                  </div>
                  {loading ? (
                    <div className="rt-skeleton" aria-hidden="true" />
                  ) : cards.length === 0 ? (
                    <div className="rt-col__empty">No cars here</div>
                  ) : (
                    <>
                      {visible.map((v) => <FloorCard key={v.view.id} c={v.view} />)}
                      {cards.length > COLUMN_PAGE && (
                        <button type="button" className="rt-col__more" onClick={() => setExpanded((e) => ({ ...e, [def.key]: !open }))}>
                          {open ? 'Show fewer' : `Show ${cards.length - COLUMN_PAGE} more`}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </section>

        <section className="rt-rules" aria-label="How the floor board works">
          <span><b>Rule 1:</b> a car sits in the column of the job being done now. Jobs go in order: denting → painting → fitting → rubbing → QC.</span>
          <span><b>Rule 2:</b> "Not needed" jobs are skipped, never counted as assigned.</span>
          <span><b>Rule 3:</b> each job has a time limit from the damage size. Due soon at {data?.dueSoonPct ?? 75}%, overdue after.</span>
          <span><b>Rule 4:</b> a car leaves the floor the moment it passes QC; it shows in the last column until the end of the day.</span>
        </section>
        </>
        )}
      </main>
    </div>
  )
}

function FloorCard({ c }: { c: FloorCardView }) {
  return (
    <Link className="rt-card" to={`/bodyshop-floor/car/${c.id}`}>
      <div className="rt-card__top">
        <span className="rt-card__reg">{c.reg}</span>
        <span className="rt-chip">{c.floor}</span>
      </div>
      <div className="rt-card__meta">{c.meta}</div>
      <div className="rt-card__next"><b>{c.who}</b></div>
      <div className="rt-card__who">{c.next}</div>
      <div className="fl-crew">{c.crew}</div>
      {c.hold && <div className="rt-card__hold">On hold: {c.hold}</div>}
      {(c.time || c.timing) && (
        <div className="rt-card__foot">
          <span className="rt-card__time">{c.time}</span>
          {c.timing && <span className={`rt-status rt-status--${c.timing}`}>{TIMING_LABEL[c.timing]}</span>}
        </div>
      )}
    </Link>
  )
}
