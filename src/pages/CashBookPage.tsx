import { useCallback, useEffect, useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import DateRangeFilter, { type DateRange } from '../components/DateRangeFilter'
import {
  fetchCashBookContext,
  fetchCashBookDaily,
  fetchCashBookSummary,
  type CashBookContext,
  type CashBookDay,
  type CashBookEntry,
  type CashBookSummary,
} from '../lib/api/cashBook'
import { formatDate, formatInr } from '../lib/cashBook/core'
import { CashBookEntryModal, ReverseEntryModal, type EntryFormKind } from './cashbook/CashBookForms'
import { DayBookView, LedgerView, type LedgerPreset } from './cashbook/CashBookLedger'
import { HeadsView, StaffAdvancesView, VehiclesView } from './cashbook/CashBookReports'
import { SettingsView } from './cashbook/CashBookSettings'
import './cashbook/cashBook.css'

type Tab = 'ledger' | 'day' | 'heads' | 'staff' | 'vehicles' | 'settings'

const TABS: Array<{ id: Tab; label: string; admin?: boolean }> = [
  { id: 'ledger', label: 'Ledger' },
  { id: 'day', label: 'Day book' },
  { id: 'heads', label: 'Expense heads' },
  { id: 'staff', label: 'Staff advances' },
  { id: 'vehicles', label: 'Vehicle expenses' },
  { id: 'settings', label: 'Settings', admin: true },
]

const BRANCH_KEY = 'cash-book:branch'

function shortInr(v: number): string {
  if (Math.abs(v) >= 100000) return `${(v / 100000).toFixed(v % 100000 === 0 ? 0 : 1)}L`
  if (Math.abs(v) >= 1000) return `${Math.round(v / 1000)}k`
  return String(v)
}

function ClosingChart({ days, limit, opening }: { days: CashBookDay[]; limit: number; opening: number }) {
  const data = useMemo(() => [
    ...(days.length ? [{ day: 'open', label: 'Opening', closing: days[0].opening, deposits: 0 }] : [{ day: 'open', label: 'Opening', closing: opening, deposits: 0 }]),
    ...days.map((d) => ({ day: d.day, label: formatDate(d.day), closing: d.closing, deposits: d.deposits })),
  ], [days, opening])
  return (
    <div className="cb-chart" aria-label="Daily closing cash balance">
      <ResponsiveContainer width="100%" height={220}>
        <AreaChart data={data} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--muted)' }} interval="preserveStartEnd" minTickGap={40} tickLine={false} axisLine={false} />
          <YAxis tickFormatter={shortInr} tick={{ fontSize: 11, fill: 'var(--muted)' }} width={44} tickLine={false} axisLine={false} />
          <Tooltip
            formatter={(v: unknown) => [formatInr(Number(v)), 'Closing cash']}
            labelFormatter={(l: unknown, p) => {
              const dep = (p?.[0]?.payload as { deposits?: number } | undefined)?.deposits ?? 0
              return `${String(l)}${dep ? ` · deposited ${formatInr(dep)}` : ''}`
            }}
          />
          <ReferenceLine y={limit} stroke="var(--danger)" strokeDasharray="4 4" label={{ value: `Holding limit ${formatInr(limit)}`, position: 'insideTopLeft', fontSize: 11, fill: 'var(--danger)' }} />
          <Area type="monotone" dataKey="closing" stroke="var(--success)" strokeWidth={2.2} fill="var(--success)" fillOpacity={0.12} dot={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

export default function CashBookPage() {
  const [ctx, setCtx] = useState<CashBookContext | null>(null)
  const [ctxErr, setCtxErr] = useState<string | null>(null)
  const [branchName, setBranchName] = useState<string>(() => localStorage.getItem(BRANCH_KEY) ?? '')
  const [range, setRange] = useState<DateRange>({ from: '', to: '' })
  const [summary, setSummary] = useState<CashBookSummary | null>(null)
  const [days, setDays] = useState<CashBookDay[]>([])
  const [tab, setTab] = useState<Tab>('ledger')
  const [form, setForm] = useState<{ kind: EntryFormKind; staff?: string | null } | null>(null)
  const [reverse, setReverse] = useState<CashBookEntry | null>(null)
  const [preset, setPreset] = useState<LedgerPreset | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const loadCtx = useCallback(async () => {
    try {
      const c = await fetchCashBookContext()
      setCtx(c)
      setCtxErr(null)
      setBranchName((cur) => (c.branches.some((b) => b.branch === cur) ? cur : c.branches.find((b) => b.is_active)?.branch ?? c.branches[0]?.branch ?? ''))
    } catch (e) {
      setCtxErr(e instanceof Error ? e.message : 'Could not load the cash book')
    }
  }, [])

  useEffect(() => { void loadCtx() }, [loadCtx])
  useEffect(() => { if (branchName) localStorage.setItem(BRANCH_KEY, branchName) }, [branchName])

  const branch = ctx?.branches.find((b) => b.branch === branchName) ?? null
  const from = range.from || null
  const to = range.to || null

  useEffect(() => {
    if (!branch) return
    let live = true
    Promise.all([fetchCashBookSummary(branch.branch, from, to), fetchCashBookDaily(branch.branch, from, to)])
      .then(([s, d]) => { if (live) { setSummary(s); setDays(d) } })
      .catch((e) => { if (live) setToast({ msg: e instanceof Error ? e.message : 'Could not load the summary', ok: false }) })
    return () => { live = false }
  }, [branch?.branch, from, to, refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 8000)
    return () => clearTimeout(t)
  }, [toast])

  const refresh = useCallback(async (msg?: string) => {
    await loadCtx()
    setRefreshKey((k) => k + 1)
    if (msg) setToast({ msg, ok: true })
  }, [loadCtx])

  const onPosted = (e: CashBookEntry & { advance_outstanding?: number }) => {
    setForm(null)
    void refresh(
      `${e.voucher_no} posted · cash in hand ${formatInr(e.cash_in_hand)}` +
      (e.advance_outstanding != null && e.employee_code ? ` · ${e.employee_name ?? e.employee_code} advance ${formatInr(e.advance_outstanding)}` : ''),
    )
  }

  const openLedger = (p: LedgerPreset) => { setPreset(p); setTab('ledger') }

  if (ctxErr) {
    return <div className="page"><div className="brx-settle-banner is-error">{ctxErr}</div></div>
  }
  if (!ctx) {
    return <div className="page"><div className="card"><div className="card__body">Loading cash book…</div></div></div>
  }
  if (ctx.branches.length === 0) {
    return (
      <div className="page cb-page">
        <div className="pagehead"><div><h1>Cash Book</h1><p>No cash book branch is set up for you yet.</p></div></div>
        {ctx.is_admin ? <SettingsView ctx={ctx} branch={null} onSaved={(m) => void refresh(m)} /> : (
          <div className="card"><div className="card__body">Ask an admin to link your employee record to a branch that has a cash book.</div></div>
        )}
      </div>
    )
  }

  const cash = branch?.cash_in_hand ?? 0
  const limit = branch?.holding_limit ?? 150000
  const over = cash > limit
  const canPost = Boolean(branch?.can_post && branch.is_active)

  return (
    <div className="page cb-page">
      <div className="pagehead">
        <div>
          <p className="greet">Accounts</p>
          <h1>Cash Book</h1>
        </div>
        <div className="cb-head-actions">
          {ctx.branches.length > 1 ? (
            <select className="sel inp--compact" value={branchName} onChange={(e) => { setBranchName(e.target.value); setPreset(null) }} aria-label="Branch">
              {ctx.branches.map((b) => <option key={b.branch} value={b.branch}>{b.branch}{b.is_active ? '' : ' (inactive)'}</option>)}
            </select>
          ) : <span className="cb-branch-name">{branchName}</span>}
          <DateRangeFilter range={range} onChange={setRange} label="Period:" includeAll allLabel="Since opening" />
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => void refresh()}>Refresh</button>
        </div>
      </div>

      {toast ? <div className={`brx-settle-banner ${toast.ok ? '' : 'is-error'} cb-toast`} role="status">{toast.msg}</div> : null}

      <section className="cb-hero card">
        <div className="cb-hero__main">
          <div className="cb-hero__label">Cash in hand · {branchName}</div>
          <div className={`cb-hero__value ${cash < 0 ? 'cb-neg' : ''}`}>{formatInr(cash)}</div>
          <div className="cb-hero__sub">As of {formatDate(ctx.today)} · opening {formatInr(branch?.opening_balance)} on {formatDate(branch?.opening_date)} · auto receipts from {formatDate(branch?.auto_post_from)}</div>
          {canPost ? (
            <div className="cb-hero__actions">
              <button type="button" className="btn cb-act cb-act--in" onClick={() => setForm({ kind: 'RCPT' })}>+ Other cash receipt</button>
              <button type="button" className="btn cb-act cb-act--out" onClick={() => setForm({ kind: 'PYMT' })}>− Expense / payment</button>
              <button type="button" className="btn cb-act cb-act--out" onClick={() => setForm({ kind: 'STAFF' })}>− Salary / staff advance</button>
              <button type="button" className="btn cb-act" onClick={() => setForm({ kind: 'CNTR' })}>⇄ Deposit to bank</button>
            </div>
          ) : (
            <div className="cb-muted cb-small cb-mt">You can view this cash book. Posting needs modify access for this branch.</div>
          )}
        </div>
        <div className="cb-hero__kpis">
          <div><span>Opening{summary && from ? ` (${formatDate(summary.from)})` : ''}</span><strong className="num">{formatInr(summary?.opening)}</strong></div>
          <div><span>Receipts</span><strong className="num cb-in">{formatInr(summary?.receipts)}</strong><small>{summary ? `${formatInr(summary.auto_receipts)} auto from Accounts` : ''}</small></div>
          <div><span>Payments</span><strong className="num cb-out">{formatInr(summary?.payments)}</strong></div>
          <div><span>Bank deposits</span><strong className="num">{formatInr(summary?.deposits)}</strong></div>
          <div><span>Closing{summary ? ` (${formatDate(summary.to)})` : ''}</span><strong className="num">{formatInr(summary?.closing)}</strong></div>
        </div>
      </section>

      <div className={`cb-alert ${over ? 'is-warn' : ''}`} role={over ? 'alert' : undefined}>
        {over
          ? `Cash in hand is above the ${formatInr(limit)} holding limit. Deposit ${formatInr(cash - limit)} or more to the bank.`
          : `Cash is within the ${formatInr(limit)} holding limit. ${formatInr(limit - cash)} of headroom.`}
        {over && canPost ? <button type="button" className="btn btn--sm btn--soft cb-alert__btn" onClick={() => setForm({ kind: 'CNTR' })}>Deposit now</button> : null}
      </div>

      <section className="card cb-chart-card">
        <div className="card__head"><div><h3>Daily closing balance</h3><div className="sub">Cash in hand at the end of each day, against the holding limit</div></div></div>
        <div className="card__body"><ClosingChart days={days} limit={limit} opening={branch?.opening_balance ?? 0} /></div>
      </section>

      <div className="tabs cb-tabs" role="tablist">
        {TABS.filter((t) => !t.admin || ctx.is_admin).map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'is-active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {branch ? (
        <div className="cb-tabpanel">
          {tab === 'ledger' ? (
            <LedgerView ctx={ctx} branch={branch.branch} refreshKey={refreshKey} preset={preset} onClearPreset={() => setPreset(null)} onReverse={setReverse} />
          ) : null}
          {tab === 'day' ? (
            <DayBookView branch={branch.branch} from={from} to={to} refreshKey={refreshKey} onOpenDay={(d) => openLedger({ from: d, to: d, label: formatDate(d) })} />
          ) : null}
          {tab === 'heads' ? <HeadsView branch={branch.branch} from={from} to={to} refreshKey={refreshKey} onOpen={openLedger} /> : null}
          {tab === 'staff' ? (
            <StaffAdvancesView
              branch={branch.branch} from={from} to={to} refreshKey={refreshKey} canPost={canPost}
              onPay={(code) => setForm({ kind: 'STAFF', staff: code })} onLedger={openLedger}
            />
          ) : null}
          {tab === 'vehicles' ? <VehiclesView branch={branch.branch} from={from} to={to} refreshKey={refreshKey} onOpen={openLedger} /> : null}
          {tab === 'settings' && ctx.is_admin ? <SettingsView ctx={ctx} branch={branch} onSaved={(m) => void refresh(m)} /> : null}
        </div>
      ) : null}

      {form && branch ? (
        <CashBookEntryModal
          key={`${form.kind}-${form.staff ?? ''}`}
          kind={form.kind}
          staffPick={form.staff}
          ctx={ctx}
          branch={branch}
          onClose={() => setForm(null)}
          onPosted={onPosted}
        />
      ) : null}
      {reverse ? (
        <ReverseEntryModal
          entry={reverse}
          onClose={() => setReverse(null)}
          onDone={(e) => { setReverse(null); void refresh(`${e.voucher_no ?? 'Reversal'} posted · cash in hand ${formatInr(e.cash_in_hand)}`) }}
        />
      ) : null}
    </div>
  )
}
