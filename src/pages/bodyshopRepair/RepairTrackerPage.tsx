// Repair Tracker — 9-step board (redesign phase 2). Visual source of truth: mockup-reference/Main.dc.html.
// Cards open the 9-step car screen (/bodyshop-repair/board/car/<id>). "+ Receive a new car" opens NewCarDialog.
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { currentMonthRange, type DateRange } from '../../components/DateRangeFilter'
import { listTrackerGaps } from '../../lib/api/bodyshopDmsMissing'
import {
  compareBoardCards,
  CUSTOMER_GROUP_LABEL,
  formatLimitLabel,
  formatRegNumber,
  formatStepTime,
  nextText,
  PAYMENT_TYPE_LABEL,
  shortJobCard,
  STEP_STATUS_LABEL,
  STEPS,
  visibleSteps,
  type CustomerGroup,
  type PaymentType,
  type StepDef,
  type WorkCalendar,
} from '../../lib/bodyshopSteps'
import type { StepSettingsRow } from '../../lib/api/bodyshopSteps'
import { downloadBoardExcel, downloadStatusReport, type ExportFilterLine } from './trackerExports'
import { oldStageLabel, useRepairBoard, type BoardCard, type PeriodPreset } from './useRepairBoard'
import { useTrackerAccess } from './useTrackerAccess'
import GapsHealth from './GapsHealth'
import ManagerControl from './ManagerControl'
import { NewCarDialog } from './NewCarDialog'
import TrackerSettings, { type MorningCounts } from './TrackerSettings'
import { DAMAGE_TONE_LABEL, DAMAGE_TONES, damageTone, fmtDateTime, type DamageTone } from './carFormat'
import { InvoiceMailDialog } from './InvoiceMail'
import './repairTracker.css'
import { useDebounced } from '../../hooks/useDebounced'

type Tab = 'tracker' | 'gaps' | 'control' | 'settings'
type TypeFilter = PaymentType | 'all'
type GroupFilter = CustomerGroup | 'all'
type ShowFilter = 'all' | 'overdue' | 'due_soon' | 'on_hold'
type StatusFilter = 'active' | 'delivered' | 'cancelled' | 'all'
type DamageFilter = DamageTone | 'unset' | 'all'

const PERIODS: { value: PeriodPreset; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'this-week', label: 'This week' },
  { value: 'last-30', label: 'Last 30 days' },
  { value: 'custom', label: 'Custom dates' },
]
const STATUSES: { value: StatusFilter; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'all', label: 'All status' },
]
const SHOWS: { value: ShowFilter; label: string }[] = [
  { value: 'all', label: 'All cars' },
  { value: 'overdue', label: 'Only overdue' },
  { value: 'due_soon', label: 'Only due soon' },
  { value: 'on_hold', label: 'Only on hold' },
]
const TYPE_NOTES: Record<PaymentType, string> = {
  insurance: 'Insurance: all 9 steps.',
  cash: 'Cash: steps 3, 4, 6, 8 hidden. Customer approves the estimate in step 2.',
  foc: 'FOC: steps 3, 4, 6, 8 hidden. Step 9 is hand-over only.',
}
const COLUMN_PAGE = 30
const DAMAGE_PILL: Record<DamageTone, string> = { minor: 'Minor', medium: 'Medium', major: 'Major' }

/** Step definitions with the live limits/owners from Settings when the migration is in. */
function mergeSteps(settings: StepSettingsRow[] | null): StepDef[] {
  if (!settings?.length) return [...STEPS]
  const byStep = new Map(settings.map((s) => [s.step, s]))
  return STEPS.map((d) => {
    const s = byStep.get(d.step)
    return s
      ? { ...d, name: s.label || d.name, owner: s.owner_label || d.owner, limitMinutes: s.limit_minutes, appliesTo: s.applies_to?.length ? s.applies_to : d.appliesTo, waitingOnInsurer: s.waiting_on_insurer }
      : d
  })
}

function floorLine(b: BoardCard): string | null {
  const c = b.card
  const parts = [c.floor_status ? c.floor_status.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase()) : null, c.bodyshop_floor]
    .filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

function matchesQuery(b: BoardCard, q: string): boolean {
  if (!q) return true
  const c = b.card
  const hay = `${c.reg_number ?? ''} ${(c.reg_number ?? '').replace(/\s+/g, '')} ${c.job_card_no ?? ''} ${c.customer_name ?? ''} ${c.customer_phone ?? ''}`.toLowerCase()
  return hay.includes(q)
}

export default function RepairTrackerPage() {
  const access = useTrackerAccess()
  const [params, setParams] = useSearchParams()
  const tabParam = params.get('tab')
  const tab: Tab = tabParam === 'gaps' || (access.isManager && (tabParam === 'control' || tabParam === 'settings')) ? tabParam : 'tracker'
  const setTab = (t: Tab) => {
    const next = new URLSearchParams(params)
    if (t === 'tracker') next.delete('tab')
    else next.set('tab', t)
    setParams(next, { replace: true })
  }

  const [query, setQuery] = useState(params.get('q') ?? '')
  const [period, setPeriod] = useState<PeriodPreset>('all')
  const [custom, setCustom] = useState<DateRange>({ from: '', to: '' })
  const [status, setStatus] = useState<StatusFilter>('active')
  const [branch, setBranch] = useState('all')
  const [advisor, setAdvisor] = useState('all')
  const [group, setGroup] = useState<GroupFilter>('all')
  const [show, setShow] = useState<ShowFilter>('all')
  const [type, setType] = useState<TypeFilter>('all')
  const [damage, setDamage] = useState<DamageFilter>('all')
  const [expanded, setExpanded] = useState<Record<number, boolean>>({})
  const [busy, setBusy] = useState<'report' | 'excel' | null>(null)
  const [exportMsg, setExportMsg] = useState<string | null>(null)

  const debouncedQuery = useDebounced(query, 350)
  const board = useRepairBoard({ period, custom, status, query: debouncedQuery })
  const steps = useMemo(() => mergeSteps(board.settings), [board.settings])
  const cal: WorkCalendar = board.calendar
  const [mailCard, setMailCard] = useState<number | null>(null)
  const [showNew, setShowNew] = useState(params.get('new') === '1')

  // Tile count for this month. Loads on its own; the board never waits for it.
  const [gapCount, setGapCount] = useState<number | null>(null)
  useEffect(() => {
    let cancelled = false
    listTrackerGaps({ ...currentMonthRange(), includeInvoicePending: true })
      .then((r) => { if (!cancelled) setGapCount(r.length) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [])

  const branches = useMemo(
    () => [...new Set(board.cards.map((b) => b.card.branch).filter((x): x is string => !!x))].sort(),
    [board.cards],
  )
  const advisors = useMemo(
    () => [...new Set(board.cards.map((b) => b.card.sa_name?.trim()).filter((x): x is string => !!x))].sort(),
    [board.cards],
  )

  // Everything except the payment-type pill, so the pill counts stay meaningful.
  const base = useMemo(() => {
    const q = query.trim().toLowerCase()
    return board.cards.filter((b) => {
      if (branch !== 'all' && b.card.branch !== branch) return false
      if (advisor !== 'all' && (b.card.sa_name?.trim() ?? '') !== advisor) return false
      if (group !== 'all' && b.customerGroup !== group) return false
      if (show === 'overdue' && b.status !== 'overdue') return false
      if (show === 'due_soon' && b.status !== 'due_soon') return false
      if (show === 'on_hold' && !b.holdLabel) return false
      return matchesQuery(b, q)
    })
  }, [board.cards, branch, advisor, group, show, query])

  const ofType = useMemo(() => base.filter((b) => type === 'all' || b.paymentType === type), [base, type])

  const shown = useMemo(
    () => ofType
      .filter((b) => damage === 'all' || (damageTone(b.card.damage_severity) ?? 'unset') === damage)
      .sort(compareBoardCards),
    [ofType, damage],
  )

  const damageCounts = useMemo(() => {
    const m: Record<DamageFilter, number> = { all: ofType.length, minor: 0, medium: 0, major: 0, unset: 0 }
    for (const b of ofType) m[damageTone(b.card.damage_severity) ?? 'unset']++
    return m
  }, [ofType])

  const typeCounts = useMemo(() => {
    const m: Record<TypeFilter, number> = { all: base.length, insurance: 0, cash: 0, foc: 0 }
    for (const b of base) if (b.paymentType) m[b.paymentType]++
    return m
  }, [base])

  const columns = useMemo(() => {
    const vis = type === 'all' ? steps : visibleSteps(type, steps)
    return vis.map((d) => {
      const cards = shown.filter((b) => b.step === d.step)
      return { def: d, cards, late: cards.filter((b) => b.status === 'overdue').length }
    })
  }, [steps, shown, type])

  // Whole workshop, ignoring filters: what the morning summary would say today.
  const morning = useMemo<MorningCounts>(() => {
    const act = board.cards.filter((b) => b.card.overall_status === 'active')
    return {
      active: act.length,
      overdue: act.filter((b) => b.status === 'overdue').length,
      dueSoon: act.filter((b) => b.status === 'due_soon').length,
      onHold: act.filter((b) => b.holdLabel).length,
      dataProblems: board.dataProblemCards,
    }
  }, [board.cards, board.dataProblemCards])

  const tiles = useMemo(() => ({
    total: shown.length,
    late: shown.filter((b) => b.status === 'overdue').length,
    soon: shown.filter((b) => b.status === 'due_soon').length,
    hold: shown.filter((b) => b.holdLabel).length,
  }), [shown])

  const filterLines = (): ExportFilterLine[] => [
    { label: 'Search', value: query.trim() || '—' },
    { label: 'Period', value: PERIODS.find((p) => p.value === period)?.label ?? period },
    ...(period === 'custom' ? [{ label: 'Dates', value: `${custom.from || '…'} to ${custom.to || '…'}` }] : []),
    { label: 'Branch', value: branch === 'all' ? 'All branches' : branch },
    { label: 'Advisor', value: advisor === 'all' ? 'All advisors' : advisor },
    { label: 'Customer group', value: group === 'all' ? 'Individual + Firm' : CUSTOMER_GROUP_LABEL[group] },
    { label: 'Status', value: STATUSES.find((s) => s.value === status)?.label ?? status },
    { label: 'Show', value: SHOWS.find((s) => s.value === show)?.label ?? show },
    { label: 'Payment type', value: type === 'all' ? 'All' : PAYMENT_TYPE_LABEL[type] },
    { label: 'Damage size', value: damage === 'all' ? 'All' : damage === 'unset' ? 'Not set' : DAMAGE_PILL[damage] },
  ]

  const runExport = async (kind: 'report' | 'excel') => {
    if (!shown.length) {
      setExportMsg('No cars match these filters.')
      return
    }
    setBusy(kind)
    setExportMsg(null)
    try {
      if (kind === 'excel') downloadBoardExcel(shown, cal, filterLines())
      else await downloadStatusReport(shown, cal, filterLines())
    } catch (e) {
      setExportMsg(e instanceof Error ? e.message : 'Could not create the file.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="rt">
      <header className="rt-bar">
        <div className="rt-bar__left">
          <span className="rt-bar__eyebrow">Bodyshop</span>
          <h1 className="rt-bar__title">Repair Tracker</h1>
          <nav className="rt-tabs" aria-label="Repair Tracker sections">
            <button type="button" className="rt-tab" aria-current={tab === 'tracker' ? 'page' : undefined} onClick={() => setTab('tracker')}>Tracker</button>
            <button type="button" className="rt-tab" aria-current={tab === 'gaps' ? 'page' : undefined} onClick={() => setTab('gaps')}>Gaps &amp; health</button>
            {access.isManager && (
              <>
                <button type="button" className="rt-tab" aria-current={tab === 'control' ? 'page' : undefined} onClick={() => setTab('control')}>Manager control</button>
                <button type="button" className="rt-tab" aria-current={tab === 'settings' ? 'page' : undefined} onClick={() => setTab('settings')}>Settings</button>
              </>
            )}
          </nav>
        </div>
        <div className="rt-bar__actions">
          <button type="button" className="rt-btn-dark" disabled={busy !== null} onClick={() => void runExport('report')}>
            {busy === 'report' ? 'Making report…' : 'Generate report'}
          </button>
          <button type="button" className="rt-btn-dark" disabled={busy !== null} onClick={() => void runExport('excel')}>
            {busy === 'excel' ? 'Preparing…' : 'Download Excel'}
          </button>
          <button type="button" className="rt-btn-primary-dark" onClick={() => setShowNew(true)}>+ Receive a new car</button>
        </div>
      </header>

      <main className="rt-main">
        {tab === 'gaps' ? (
          <GapsHealth periods={PERIODS} branches={branches} isAdmin={access.isAdmin} />
        ) : tab === 'control' ? (
          <ManagerControl calendar={cal} />
        ) : tab === 'settings' ? (
          <TrackerSettings calendar={cal} counts={morning} />
        ) : (
          <>
            {!board.loading && !board.stepsInstalled && (
              <div className="rt-banner" role="status">
                The 9-step database update isn't installed yet. Steps are worked out from the old stage; time limits,
                checklists and holds will show once it is.
              </div>
            )}
            {board.refreshing && <div className="rtc-muted" role="status">Updating the board…</div>}
            {board.error && <div className="rt-banner rt-banner--err" role="alert">{board.error}</div>}
            {exportMsg && <div className="rt-banner rt-banner--err" role="alert">{exportMsg}</div>}

            <section className="rt-tiles" aria-label="Summary">
              <div className="rt-tile">
                <div className="rt-tile__label">In the workshop</div>
                <div className="rt-tile__num">{board.loading ? '…' : tiles.total}</div>
                <div className="rt-tile__meta">
                  {board.deliveredThisMonth != null ? `Delivered this month: ${board.deliveredThisMonth}` : ' '}
                </div>
              </div>
              <button type="button" className="rt-tile rt-tile--late" aria-pressed={show === 'overdue'} onClick={() => setShow(show === 'overdue' ? 'all' : 'overdue')}>
                <div className="rt-tile__label">Overdue</div>
                <div className="rt-tile__num">{board.loading ? '…' : tiles.late}</div>
                <div className="rt-tile__meta">Alert sent to whole team</div>
              </button>
              <button type="button" className="rt-tile rt-tile--soon" aria-pressed={show === 'due_soon'} onClick={() => setShow(show === 'due_soon' ? 'all' : 'due_soon')}>
                <div className="rt-tile__label">Due soon</div>
                <div className="rt-tile__num">{board.loading ? '…' : tiles.soon}</div>
                <div className="rt-tile__meta">{board.config?.due_soon_pct ?? 75}% of time used</div>
              </button>
              <button type="button" className="rt-tile" aria-pressed={show === 'on_hold'} onClick={() => setShow(show === 'on_hold' ? 'all' : 'on_hold')}>
                <div className="rt-tile__label">On hold</div>
                <div className="rt-tile__num">{board.loading ? '…' : tiles.hold}</div>
                <div className="rt-tile__meta">Parts, approval, payment</div>
              </button>
              {access.isManager ? (
                <button type="button" className="rt-tile rt-tile--data" onClick={() => setTab('control')}>
                  <div className="rt-tile__label">Data problems</div>
                  <div className="rt-tile__num">{board.dataProblemCards ?? '—'}</div>
                  <div className="rt-tile__meta">Fix list →</div>
                </button>
              ) : (
                <div className="rt-tile rt-tile--data">
                  <div className="rt-tile__label">Data problems</div>
                  <div className="rt-tile__num">{board.dataProblemCards ?? '—'}</div>
                  <div className="rt-tile__meta">Manager fixes these</div>
                </div>
              )}
              <button type="button" className="rt-tile rt-tile--data" onClick={() => setTab('gaps')}>
                <div className="rt-tile__label">Gaps &amp; health</div>
                <div className="rt-tile__num">{gapCount ?? '—'}</div>
                <div className="rt-tile__meta">This month, DMS vs tracker →</div>
              </button>
            </section>

            <section className="rt-filters" aria-label="Filters">
              <label className="rt-search">
                <span className="rt-sr">Search repair cards</span>
                <input
                  type="search"
                  className="rt-input"
                  placeholder="Search job card, car number or customer"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <select className="rt-select" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as PeriodPreset)}>
                {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
              {period === 'custom' && (
                <span className="rt-dates">
                  <input type="date" className="rt-input" aria-label="From date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
                  to
                  <input type="date" className="rt-input" aria-label="To date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
                </span>
              )}
              <select className="rt-select" aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="all">All branches</option>
                {branches.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <select className="rt-select" aria-label="Advisor" value={advisor} onChange={(e) => setAdvisor(e.target.value)}>
                <option value="all">All advisors</option>
                {advisors.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
              <select className="rt-select" aria-label="Customer group" value={group} onChange={(e) => setGroup(e.target.value as GroupFilter)}>
                <option value="all">Individual + Firm</option>
                <option value="individual">Individual</option>
                <option value="firm">Firm</option>
              </select>
              <select className="rt-select" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
                {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
              <select className="rt-select" aria-label="Show" value={show} onChange={(e) => setShow(e.target.value as ShowFilter)}>
                {SHOWS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </section>

            {board.searchHiddenByStatus > 0 && (
              <p className="rt-note" role="status">
                Found {board.searchHiddenByStatus} repair card
                {board.searchHiddenByStatus === 1 ? '' : 's'} for “{query.trim()}”, but none match Status “
                {STATUSES.find((s) => s.value === status)?.label ?? status}”. Try <strong>All status</strong> or{' '}
                <strong>Delivered</strong>.
              </p>
            )}

            <section className="rt-types" aria-label="Payment type">
              <span className="rt-types__label">Payment type</span>
              {(['all', 'insurance', 'cash', 'foc'] as TypeFilter[]).map((t) => (
                <button key={t} type="button" className="rt-pill" aria-pressed={type === t} onClick={() => setType(t)}>
                  {t === 'all' ? 'All' : PAYMENT_TYPE_LABEL[t]} · {typeCounts[t]}
                </button>
              ))}
              {type !== 'all' && <span className="rt-note">{TYPE_NOTES[type]}</span>}
            </section>

            <section className="rt-types" aria-label="Damage size">
              <span className="rt-types__label">Damage size</span>
              <button type="button" className="rt-pill" aria-pressed={damage === 'all'} onClick={() => setDamage('all')}>
                All · {damageCounts.all}
              </button>
              {DAMAGE_TONES.map((t) => (
                <button key={t} type="button" className={`rt-pill rt-pill--dmg-${t}`} aria-pressed={damage === t} onClick={() => setDamage(t)}>
                  <span className={`rt-swatch rt-swatch--${t}`} aria-hidden="true" />
                  {DAMAGE_PILL[t]} · {damageCounts[t]}
                </button>
              ))}
              <button type="button" className="rt-pill" aria-pressed={damage === 'unset'} onClick={() => setDamage('unset')}>
                <span className="rt-swatch" aria-hidden="true" />
                Not set · {damageCounts.unset}
              </button>
              {damage === 'minor' && <span className="rt-note">Minor damage: quick jobs. Finish these first to keep the floor moving.</span>}
              {damage === 'unset' && <span className="rt-note">Open a car and pick its damage size at the top of the car screen.</span>}
            </section>

            <section className="rt-board-scroll" aria-label="Cars by step" aria-busy={board.loading || board.refreshing}>
              <div className="rt-board">
                {columns.map(({ def, cards, late }) => {
                  const open = expanded[def.step]
                  const visible = open ? cards : cards.slice(0, COLUMN_PAGE)
                  return (
                    <div className="rt-col" key={def.step}>
                      <div className="rt-col__head">
                        <div className="rt-col__top">
                          <span className="rt-col__step">STEP {def.step}</span>
                          <span className="rt-col__count" aria-label={`${cards.length} cars`}>{board.loading ? '…' : cards.length}</span>
                        </div>
                        <h2 className="rt-col__name">{def.name}</h2>
                        <div className="rt-col__owner">{def.owner} · limit {formatLimitLabel(def.limitMinutes, cal)}</div>
                        {(def.waitingOnInsurer || late > 0) && (
                          <div className="rt-col__tags">
                            {def.waitingOnInsurer && <span className="rt-tag rt-tag--insurer">Waiting on insurer</span>}
                            {late > 0 && <span className="rt-tag rt-tag--late">{late} overdue</span>}
                          </div>
                        )}
                      </div>
                      {board.loading ? (
                        <div className="rt-skeleton" aria-hidden="true" />
                      ) : cards.length === 0 ? (
                        <div className="rt-col__empty">No cars here</div>
                      ) : (
                        <>
                          {visible.map((b) => <CarCard key={b.card.id} b={b} cal={cal} onMail={setMailCard} />)}
                          {cards.length > COLUMN_PAGE && (
                            <button type="button" className="rt-col__more" onClick={() => setExpanded((e) => ({ ...e, [def.step]: !open }))}>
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

            <section className="rt-rules" aria-label="How the tracker works">
              <span><b>Rule 1:</b> a car moves on only when its step's checklist is complete.</span>
              <span>
                <b>Rule 2:</b> every step has a time limit. "Due soon" at {board.config?.due_soon_pct ?? 75}%, "Overdue" after,
                with an alert to the whole team. Clock runs 9 am – 7 pm, all 7 days.
              </span>
              <span><b>Rule 3:</b> the advisor can move a car back one step, with a reason.</span>
              <span><b>Rule 4:</b> "On hold" needs a reason. The floor's clock pauses, the hold's clock runs.</span>
            </section>
          </>
        )}
      </main>
      {mailCard != null && <InvoiceMailDialog cardId={mailCard} onClose={() => setMailCard(null)} onSent={board.reload} />}
      {showNew && <NewCarDialog branches={branches} onClose={() => setShowNew(false)} />}
    </div>
  )
}

function CarCard({ b, cal, onMail }: { b: BoardCard; cal: WorkCalendar; onMail: (cardId: number) => void }) {
  const c = b.card
  const jc = shortJobCard(c.job_card_no, c.reg_number) ?? 'No job card yet'
  const groupLabel = b.customerGroup ? CUSTOMER_GROUP_LABEL[b.customerGroup] : 'Group not set'
  const next = nextText({
    step: b.step,
    paymentType: b.paymentType,
    missing: b.missing ? b.missing.map((m) => m.label) : null,
    overallStatus: c.overall_status,
    floor: b.step === 5 ? floorLine(b) : null,
    customerSettlementKind: c.customer_settlement_kind,
    customerDiffAmount: c.customer_diff_amount,
    oldStageLabel: oldStageLabel(c),
  })
  const tone = damageTone(c.damage_severity)
  const time = b.usedMinutes != null && b.limitMinutes != null && b.status
    ? formatStepTime({ usedMinutes: b.usedMinutes, limitMinutes: b.limitMinutes, status: b.status }, cal)
    : null
  const mail = b.invoiceMail && (b.invoiceMail.needed || b.invoiceMail.sentAt) ? b.invoiceMail : null
  const link = (
    <Link className={tone ? `rt-card rt-card--dmg-${tone}` : 'rt-card'} to={`/bodyshop-repair/board/car/${c.id}`}>
      <div className="rt-card__top">
        <span className="rt-card__reg">{formatRegNumber(c.reg_number) || 'No car number'}</span>
        <span className="rt-chip">{b.paymentType ? PAYMENT_TYPE_LABEL[b.paymentType] : 'Type not set'}</span>
      </div>
      <div className="rt-card__meta">{jc} · {groupLabel}</div>
      {tone && <span className={`rt-dmg rt-dmg--${tone}`}>{DAMAGE_TONE_LABEL[tone]}</span>}
      <div className="rt-card__who">{c.customer_name || 'No name'} · Adv. {c.sa_name?.split(' ')[0] || '—'}</div>
      {next && <div className="rt-card__next">{next}</div>}
      {b.holdLabel && <div className="rt-card__hold">On hold: {b.holdLabel}</div>}
      {(time || b.status) && (
        <div className="rt-card__foot">
          <span className="rt-card__time">{time ?? ''}</span>
          {b.status && <span className={`rt-status rt-status--${b.status}`}>{STEP_STATUS_LABEL[b.status]}</span>}
        </div>
      )}
    </Link>
  )
  if (!mail) return link
  // The button sits next to the link, not inside it.
  return (
    <div className="rt-cardwrap">
      {link}
      <div className="rt-mail">
        {mail.sentAt && <span className="rt-mail__sent">✓ Mail sent on {fmtDateTime(mail.sentAt)}</span>}
        {!mail.sentAt && mail.note && <span className="rt-mail__note">{mail.note}</span>}
        {mail.needed && (
          <button type="button" className={`rtc-btn rtc-btn--small${mail.sentAt ? '' : ' rtc-btn--primary'}`} onClick={() => onMail(c.id)}>
            {mail.sentAt ? 'Send mail again' : 'Send mail to insurance company & surveyor'}
          </button>
        )}
      </div>
    </div>
  )
}
