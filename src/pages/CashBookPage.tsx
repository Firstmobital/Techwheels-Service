import { useCallback, useEffect, useState } from 'react'
import DateRangeFilter, { type DateRange } from '../components/DateRangeFilter'
import {
  fetchCashBookContext,
  fetchCashBookSummary,
  fetchDmsInvoices,
  type CashBookContext,
  type CashBookEntry,
  type CashBookSummary,
  type DmsInvoiceSummary,
} from '../lib/api/cashBook'
import { formatDate, formatInr } from '../lib/cashBook/core'
import { CashBookEntryPanel, ReverseEntryModal, type EntryFormKind } from './cashbook/CashBookForms'
import { DmsCaptureView } from './cashbook/CashBookDmsCapture'
import { DriverPaymentsView } from './cashbook/CashBookDriverPayments'
import { DayBookView, LedgerView, type LedgerPreset } from './cashbook/CashBookLedger'
import { HeadsView, StaffAdvancesView, VehiclesView } from './cashbook/CashBookReports'
import { SettingsView } from './cashbook/CashBookSettings'
import './cashbook/cashBook.css'

type Tab = 'ledger' | 'drivers' | 'dms' | 'day' | 'heads' | 'staff' | 'vehicles' | 'settings'

const TABS: Array<{ id: Tab; label: string; admin?: boolean; dms?: boolean }> = [
  { id: 'ledger', label: 'Ledger' },
  { id: 'drivers', label: 'Driver payments' },
  { id: 'dms', label: 'DMS invoice capture', dms: true },
  { id: 'day', label: 'Day book' },
  { id: 'heads', label: 'Expense heads' },
  { id: 'staff', label: 'Staff advances' },
  { id: 'vehicles', label: 'Vehicle expenses' },
  { id: 'settings', label: 'Settings', admin: true },
]

const BRANCH_KEY = 'cash-book:branch'

export default function CashBookPage() {
  const [ctx, setCtx] = useState<CashBookContext | null>(null)
  const [ctxErr, setCtxErr] = useState<string | null>(null)
  const [branchName, setBranchName] = useState<string>(() => localStorage.getItem(BRANCH_KEY) ?? '')
  const [range, setRange] = useState<DateRange>({ from: '', to: '' })
  const [summary, setSummary] = useState<CashBookSummary | null>(null)
  const [dmsSummary, setDmsSummary] = useState<DmsInvoiceSummary | null>(null)
  const [tab, setTab] = useState<Tab>('ledger')
  const [form, setForm] = useState<{ kind: EntryFormKind; staff?: string | null }>({ kind: 'PYMT' })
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
  const isDms = branch?.receipt_source === 'dms_capture'
  const from = range.from || null
  const to = range.to || null

  useEffect(() => {
    if (!branch) return
    let live = true
    // The cash strip always shows today; reports use their own period.
    const today = ctx?.today ?? null
    fetchCashBookSummary(branch.branch, today, today)
      .then((s) => { if (live) setSummary(s) })
      .catch((e) => { if (live) setToast({ msg: e instanceof Error ? e.message : 'Could not load the summary', ok: false }) })
    return () => { live = false }
  }, [branch?.branch, ctx?.today, refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // DMS-capture branches (DBL-0219): pending invoices from the uploaded DMS sheet, for the cash strip.
  useEffect(() => {
    if (!branch || !isDms) { setDmsSummary(null); return }
    let live = true
    fetchDmsInvoices(branch.branch, { state: 'pending', limit: 1 })
      .then((r) => { if (live) setDmsSummary(r.summary) })
      .catch(() => { if (live) setDmsSummary(null) })
    return () => { live = false }
  }, [branch?.branch, isDms, refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tab === 'dms' && !isDms) setTab('ledger')
  }, [tab, isDms])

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
    if (form.staff) setForm({ kind: form.kind })
    void refresh(
      `${e.voucher_no} posted · cash in hand ${formatInr(e.cash_in_hand)}` +
      (e.advance_outstanding != null && e.employee_code ? ` · ${e.employee_name ?? e.employee_code} advance ${formatInr(e.advance_outstanding)}` : ''),
    )
  }

  const openLedger = (p: LedgerPreset) => { setPreset(p); setTab('ledger') }
  const openForm = (kind: EntryFormKind, staff?: string | null) => {
    setForm({ kind, staff: staff ?? null })
    requestAnimationFrame(() => document.querySelector('.cb-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
  }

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

  const usedPct = limit > 0 ? Math.min(100, Math.round((Math.min(cash, limit) / Math.max(cash, limit)) * 100)) : 100
  const showPanel = canPost && tab !== 'settings' && tab !== 'dms' && Boolean(branch)

  return (
    <div className="page cb-page">
      <div className="pagehead cb-pagehead">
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
          <span className="cb-muted cb-small">Today · {formatDate(ctx.today)}</span>
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => void refresh()}>Refresh</button>
        </div>
      </div>

      {toast ? <div className={`brx-settle-banner ${toast.ok ? '' : 'is-error'} cb-toast`} role="status">{toast.msg}</div> : null}

      <section className="cb-strip card" aria-label="Cash position">
        <div className="cb-strip__cash">
          <span className="cb-strip__label">Cash in hand</span>
          <strong className={`cb-strip__value num ${cash < 0 ? 'cb-neg' : ''}`}>{formatInr(cash)}</strong>
          <span className="cb-muted cb-small">Opening {formatInr(branch?.opening_balance)} on {formatDate(branch?.opening_date)}</span>
        </div>
        <div className="cb-strip__limit">
          <div className="cb-strip__limitrow">
            <span className="cb-muted">Holding limit {formatInr(limit)}</span>
            {over ? <strong className="cb-warn-text">{formatInr(cash - limit)} over</strong> : <span className="cb-muted">{formatInr(limit - cash)} headroom</span>}
          </div>
          <div className="cb-meter" role="img" aria-label={over ? `${formatInr(cash - limit)} over the holding limit` : `${formatInr(limit - cash)} below the holding limit`}>
            <span className="cb-meter__ok" style={{ width: `${usedPct}%` }} />
            {over ? <span className="cb-meter__over" style={{ width: `${100 - usedPct}%` }} /> : null}
          </div>
          {canPost ? (
            <div className="cb-strip__btns">
              <button type="button" className={`btn btn--sm ${over ? 'btn--primary' : 'btn--ghost'}`} onClick={() => openForm('CNTR')}>Deposit to bank</button>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => openForm('HO')}>Send to head office</button>
            </div>
          ) : <span className="cb-muted cb-small">View only: posting needs modify access for this branch.</span>}
        </div>
        <dl className="cb-strip__kpis">
          <div><dt>Opening today</dt><dd className="num">{formatInr(summary?.opening)}</dd></div>
          <div><dt>Received today</dt><dd className="num cb-in">{formatInr(summary?.receipts)}</dd>{summary?.auto_receipts ? <small>{formatInr(summary.auto_receipts)} from {isDms ? 'DMS capture' : 'Accounts'}</small> : null}</div>
          <div><dt>Paid out today</dt><dd className="num cb-out">{formatInr(summary?.payments)}</dd></div>
          <div><dt>Bank / HO today</dt><dd className="num">{formatInr(summary?.deposits)}</dd></div>
          {isDms && dmsSummary ? (
            <div className="cb-dms-kpi">
              <dt>Pending DMS capture</dt>
              <dd className="num">{formatInr(dmsSummary.pending_amount)}</dd>
              <small>
                <button type="button" className="btn btn--sm btn--quiet" onClick={() => setTab('dms')}>
                  {dmsSummary.pending_count} invoice{dmsSummary.pending_count === 1 ? '' : 's'}{dmsSummary.flagged_count ? ` · ${dmsSummary.flagged_count} flagged` : ''}
                </button>
              </small>
            </div>
          ) : null}
                  </dl>
      </section>

      <div className={`cb-work ${showPanel ? 'has-panel' : ''}`}>
        <section className="cb-main card">
          <div className="cb-main__bar">
            <div className="tabs cb-tabs" role="tablist">
              {TABS.filter((t) => (!t.admin || ctx.is_admin) && (!t.dms || isDms)).map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'is-active' : ''}`} onClick={() => setTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
            {tab !== 'ledger' && tab !== 'settings' && tab !== 'dms' && tab !== 'drivers' ? <DateRangeFilter range={range} onChange={setRange} label="Period:" includeAll allLabel="Since opening" /> : null}
          </div>

          {branch ? (
            <div className="cb-tabpanel">
              {tab === 'ledger' ? (
                <LedgerView ctx={ctx} branch={branch.branch} refreshKey={refreshKey} preset={preset} onClearPreset={() => setPreset(null)} onReverse={setReverse} />
              ) : null}
              {tab === 'drivers' ? (
                <DriverPaymentsView branch={branch.branch} isAdmin={ctx.is_admin} canPost={canPost} refreshKey={refreshKey} onChanged={(m) => void refresh(m)} />
              ) : null}
              {tab === 'dms' && isDms ? (
                <DmsCaptureView branch={branch} today={ctx.today} canPost={canPost} refreshKey={refreshKey} onChanged={(m) => void refresh(m)} />
              ) : null}
              {tab === 'day' ? (
                <DayBookView branch={branch.branch} from={from} to={to} refreshKey={refreshKey} onOpenDay={(d) => openLedger({ from: d, to: d, label: formatDate(d) })} />
              ) : null}
              {tab === 'heads' ? <HeadsView branch={branch.branch} from={from} to={to} refreshKey={refreshKey} onOpen={openLedger} /> : null}
              {tab === 'staff' ? (
                <StaffAdvancesView
                  branch={branch.branch} from={from} to={to} refreshKey={refreshKey} canPost={canPost}
                  onPay={(code) => openForm('STAFF', code)} onLedger={openLedger}
                />
              ) : null}
              {tab === 'vehicles' ? <VehiclesView branch={branch.branch} from={from} to={to} refreshKey={refreshKey} onOpen={openLedger} /> : null}
              {tab === 'settings' && ctx.is_admin ? <SettingsView ctx={ctx} branch={branch} onSaved={(m) => void refresh(m)} /> : null}
            </div>
          ) : null}
        </section>

        {showPanel && branch ? (
          <CashBookEntryPanel
            ctx={ctx}
            branch={branch}
            kind={form.kind}
            staffPick={form.staff}
            onKind={(k) => setForm({ kind: k })}
            onPosted={onPosted}
          />
        ) : null}
      </div>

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
