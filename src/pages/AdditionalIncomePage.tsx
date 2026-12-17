import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchCanModify,
  fetchInvoices,
  fetchManualPurchases,
  fetchMonthly,
  fetchPrograms,
  fetchSettings,
  type IncomeInvoice,
  type IncomeProgram,
  type IncomeSettings,
  type ManualPurchase,
  type MonthlyRow,
} from '../lib/api/additionalIncome'
import { openAdditionalIncomeInvoicePrint } from '../lib/accounts/additionalIncomeInvoicePrint'
import { InvoicesView } from './additionalIncome/InvoicesView'
import { GrnLinesModal, MonthlyView, RaiseInvoiceModal } from './additionalIncome/MonthlyView'
import { ManualView, ProgramsView, SettingsView } from './additionalIncome/SetupViews'
import { errText, formatInr, formatQty, monthStart, shiftMonth, todayYmd } from './additionalIncome/shared'
import './additionalIncome/additionalIncome.css'

type Tab = 'monthly' | 'invoices' | 'manual' | 'programs' | 'settings'

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'monthly', label: 'Monthly payout' },
  { id: 'invoices', label: 'Invoices' },
  { id: 'manual', label: 'Manual purchases' },
  { id: 'programs', label: 'Companies & rates' },
  { id: 'settings', label: 'Settings' },
]

function lastDayOfMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(y, m, 0)
  return `${ym}-${String(d.getDate()).padStart(2, '0')}`
}

export default function AdditionalIncomePage() {
  const thisMonth = todayYmd().slice(0, 7)
  const [tab, setTab] = useState<Tab>('monthly')
  const [fromMonth, setFromMonth] = useState(shiftMonth(thisMonth, -2))
  const [toMonth, setToMonth] = useState(thisMonth)
  const [rollup, setRollup] = useState(true)
  const [canModify, setCanModify] = useState(false)

  const [programs, setPrograms] = useState<IncomeProgram[]>([])
  const [settings, setSettings] = useState<IncomeSettings | null>(null)
  const [monthly, setMonthly] = useState<MonthlyRow[]>([])
  const [invoices, setInvoices] = useState<IncomeInvoice[]>([])
  const [manual, setManual] = useState<ManualPurchase[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshKey, setRefreshKey] = useState(0)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const [drill, setDrill] = useState<MonthlyRow | null>(null)
  const [raise, setRaise] = useState<MonthlyRow | null>(null)

  const from = monthStart(fromMonth <= toMonth ? fromMonth : toMonth)
  const to = lastDayOfMonth(fromMonth <= toMonth ? toMonth : fromMonth)

  useEffect(() => { void fetchCanModify().then(setCanModify) }, [])

  useEffect(() => {
    let live = true
    setLoading(true)
    Promise.all([
      fetchPrograms(),
      fetchSettings(),
      fetchMonthly(from, to, rollup),
      fetchInvoices(from, to),
      fetchManualPurchases(from, to),
    ])
      .then(([p, s, m, i, mp]) => {
        if (!live) return
        setPrograms(p); setSettings(s); setMonthly(m); setInvoices(i); setManual(mp)
      })
      .catch((e) => { if (live) setToast({ msg: errText(e, 'Could not load Additional Income'), ok: false }) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [from, to, rollup, refreshKey])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 7000)
    return () => clearTimeout(t)
  }, [toast])

  const refresh = useCallback((msg?: string) => {
    setRefreshKey((k) => k + 1)
    if (msg) setToast({ msg, ok: true })
  }, [])
  const showError = useCallback((msg: string) => setToast({ msg, ok: false }), [])

  const kpi = useMemo(() => {
    const live = invoices.filter((i) => i.status !== 'cancelled')
    const lubeQty = monthly.filter((r) => r.category === 'lubricant').reduce((a, r) => a + r.quantity, 0)
    const expected = monthly.reduce((a, r) => a + r.payout, 0)
    const notInvoiced = monthly.filter((r) => !r.invoice_id).reduce((a, r) => a + r.payout, 0)
    const billed = live.reduce((a, i) => a + i.taxable_amount, 0)
    const received = live.filter((i) => i.status === 'received').reduce((a, i) => a + (i.received_amount ?? 0), 0)
    const pending = live.filter((i) => i.status === 'raised').reduce((a, i) => a + i.total_amount, 0)
    return { lubeQty, expected, notInvoiced, billed, received, pending }
  }, [monthly, invoices])

  const openInvoice = (id: number) => {
    const inv = invoices.find((i) => i.id === id)
    if (!inv) { setTab('invoices'); return }
    try { openAdditionalIncomeInvoicePrint(inv) } catch (e) { showError(errText(e, 'Could not open the invoice')) }
  }

  const showPeriod = tab !== 'programs' && tab !== 'settings'

  return (
    <div className="page ai-page">
      <div className="pagehead ai-pagehead">
        <div>
          <p className="greet">Accounts</p>
          <h1>Additional Income</h1>
          <p>Oil and paint company payouts on what we buy each month, and the invoices we raise for them.</p>
        </div>
        <div className="ai-head-actions">
          {showPeriod ? (
            <>
              <label className="ai-inline">From <input className="inp inp--compact" type="month" value={fromMonth} onChange={(e) => setFromMonth(e.target.value)} /></label>
              <label className="ai-inline">To <input className="inp inp--compact" type="month" value={toMonth} onChange={(e) => setToMonth(e.target.value)} /></label>
            </>
          ) : null}
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => refresh()}>Refresh</button>
        </div>
      </div>

      {toast ? <div className={`brx-settle-banner ${toast.ok ? '' : 'is-error'} ai-toast`} role="status">{toast.msg}</div> : null}

      <section className="ai-kpis" aria-label="Period summary">
        <div className="ai-kpi"><span>Lubricant bought</span><strong className="num">{formatQty(kpi.lubeQty)} L</strong></div>
        <div className="ai-kpi"><span>Payout earned</span><strong className="num">{formatInr(kpi.expected)}</strong></div>
        <div className="ai-kpi ai-kpi--warn"><span>Not yet invoiced</span><strong className="num">{formatInr(kpi.notInvoiced)}</strong></div>
        <div className="ai-kpi"><span>Invoiced (taxable)</span><strong className="num">{formatInr(kpi.billed)}</strong></div>
        <div className="ai-kpi"><span>Awaiting payment</span><strong className="num">{formatInr(kpi.pending)}</strong></div>
        <div className="ai-kpi ai-kpi--ok"><span>Received</span><strong className="num">{formatInr(kpi.received)}</strong></div>
      </section>

      <section className="card ai-main">
        <div className="ai-main__bar">
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'is-active' : ''}`} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'monthly' ? (
            <div className="ai-seg" role="group" aria-label="Branch view">
              <button type="button" className={`ai-seg__btn ${rollup ? 'is-on' : ''}`} onClick={() => setRollup(true)}>All branches</button>
              <button type="button" className={`ai-seg__btn ${rollup ? '' : 'is-on'}`} onClick={() => setRollup(false)}>Branch-wise</button>
            </div>
          ) : null}
        </div>
        <div className="ai-tabpanel">
          {tab === 'monthly' ? (
            <MonthlyView rows={monthly} loading={loading} rollup={rollup} canModify={canModify}
              onRaise={setRaise} onOpenInvoice={openInvoice} onDrill={setDrill} />
          ) : null}
          {tab === 'invoices' ? (
            <InvoicesView invoices={invoices} loading={loading} canModify={canModify} onChanged={refresh} onError={showError} />
          ) : null}
          {tab === 'manual' ? (
            <ManualView programs={programs} entries={manual} canModify={canModify} defaultMonth={toMonth} onChanged={refresh} onError={showError} />
          ) : null}
          {tab === 'programs' ? (
            <ProgramsView programs={programs} canModify={canModify} onChanged={refresh} onError={showError} />
          ) : null}
          {tab === 'settings' ? (
            <SettingsView settings={settings} canModify={canModify} onChanged={refresh} onError={showError} />
          ) : null}
        </div>
      </section>

      {drill ? <GrnLinesModal row={drill} onClose={() => setDrill(null)} /> : null}
      {raise ? (
        <RaiseInvoiceModal row={raise} onClose={() => setRaise(null)}
          onDone={(inv) => {
            setRaise(null)
            refresh(`${inv.invoice_no} raised · ${formatInr(inv.total_amount, 2)}`)
            try { openAdditionalIncomeInvoicePrint(inv) } catch { /* pop-up blocked: print from the Invoices tab */ }
          }} />
      ) : null}
    </div>
  )
}
