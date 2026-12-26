/**
 * Ajmer Road Accounts Desk (DBL-0278). Bills come from the DMS invoice sheet, not from Reception.
 * Its own permission (accounts_ajmer_road): it never opens the Sitapura desk.
 */
import { istYmd } from '../lib/ist'
import { useCallback, useEffect, useRef, useState } from 'react'
import '../components/accounts/accountsDesk.css'
import '../components/branchDesk/branchDesk.css'
import { inr } from '../components/accounts/format'
import PaymentModal from '../components/branchDesk/PaymentModal'
import { ReceiptActions } from '../components/branchDesk/ReceiptActions'
import CreditRequestModal from '../components/branchDesk/CreditRequestModal'
import CreditTab from '../components/branchDesk/CreditTab'
import OutstandingTab from '../components/branchDesk/OutstandingTab'
import RefundsTab from '../components/branchDesk/RefundsTab'
import { CREDIT_LABEL, count, errorText, fmtDay, fmtWhen } from '../components/branchDesk/format'
import { useDebounced } from '../components/branchDesk/useDebounced'
import { BillStatusChip, BillVerifyChip, Modal, Pager, ReceiptVerifyCell, ReceiptWho } from '../components/branchDesk/parts'
import { printDeskReceipt } from '../components/branchDesk/printReceipt'
import {
  AJMER_ROAD,
  BILL_FLAG_LABEL,
  BILL_STATUS_LABEL,
  MODE_LABEL,
  attachDeskReceipt,
  fetchDeskBills,
  fetchDeskReceipts,
  fetchUnbilledPayments,
  saveDeskSettings,
  type BillFilter,
  type DeskBill,
  type DeskBills,
  type DeskInboxPayment,
  type DeskMode,
  type DeskReceipt,
  type ReceiptView,
} from '../lib/api/branchDesk'

const BRANCH = AJMER_ROAD
const PAGE = 50
const REFRESH_MS = 60_000

type Tab = 'bills' | 'outstanding' | 'credit' | 'refunds' | 'verify' | 'awaiting' | 'unbilled'
type Flash = (msg: string, ok?: boolean) => void

const BILL_FILTERS: { value: BillFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'due', label: 'Payment due' },
  { value: 'on_credit', label: 'On credit' },
  { value: 'settled', label: 'Settled' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'no_charge', label: 'No charge' },
  { value: 'cancelled', label: 'Cancelled' },
]
const COLLECT_MODES: DeskMode[] = ['cash', 'upi', 'card', 'neft', 'cheque']

async function exportBills(f: { status: BillFilter; from: string; to: string; search: string }) {
  const rows: DeskBill[] = []
  for (;;) {
    const d = await fetchDeskBills(BRANCH, { ...f, limit: 2000, offset: rows.length })
    rows.push(...d.rows)
    if (d.rows.length === 0 || rows.length >= d.total) break
  }
  const XLSX = await import('xlsx')
  const sheet = XLSX.utils.json_to_sheet(rows.map((b) => ({
    'Invoice no.': b.invoice_number, 'Invoice date': b.invoice_date, 'Job card': b.job_card_number, Vehicle: b.reg_number, Customer: b.customer_name, Mobile: b.customer_mobile,
    'Service type': b.sr_type, Portal: b.portal, Bill: b.amount, Received: b.received, Balance: b.due, Status: BILL_STATUS_LABEL[b.status], Credit: b.credit ? `${CREDIT_LABEL[b.credit.status]} · pays by ${b.credit.expected_date}` : '', Modes: b.modes, Verified: b.verified_amount,
    Note: b.flag ? BILL_FLAG_LABEL[b.flag] : '',
  })))
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Bills')
  XLSX.writeFile(book, `Ajmer-Road-bills-${istYmd()}.xlsx`)
}

export default function AjmerAccountsPage() {
  const [tab, setTab] = useState<Tab>('bills')
  const [status, setStatus] = useState<BillFilter>('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [search, setSearch] = useState('')
  const q = useDebounced(search)
  const [page, setPage] = useState(0)
  const [data, setData] = useState<DeskBills | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [openBill, setOpenBill] = useState<number | null>(null)
  const [creditBill, setCreditBill] = useState<DeskBill | null>(null)
  const [advance, setAdvance] = useState(false)
  const [settings, setSettings] = useState(false)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const latest = useRef(0)

  const flash = useCallback<Flash>((msg, ok = true) => setToast({ msg, ok }), [])
  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 7000)
    return () => window.clearTimeout(t)
  }, [toast])

  const load = useCallback(async (force = false) => {
    const mine = ++latest.current
    setLoading(true)
    try {
      const d = await fetchDeskBills(BRANCH, { status, from, to, search: q, limit: PAGE, offset: page * PAGE, force })
      if (mine !== latest.current) return
      setData(d)
      setError(null)
    } catch (e) {
      if (mine === latest.current) setError(errorText(e))
    } finally {
      if (mine === latest.current) setLoading(false)
    }
  }, [status, from, to, q, page])

  useEffect(() => {
    void load()
    const t = window.setInterval(() => { if (!document.hidden) void load() }, REFRESH_MS)
    return () => window.clearInterval(t)
  }, [load])

  const changed = useCallback((msg: string) => {
    flash(msg)
    setReloadKey((k) => k + 1)
    void load()
  }, [flash, load])

  const filter = (patch: () => void) => { patch(); setPage(0) }
  const s = data?.summary
  const vc = data?.verify_counts ?? {}
  const va = data?.verify_amounts ?? {}
  const toVerify = (vc.pending ?? 0) + (vc.mismatch ?? 0) + (vc.used_elsewhere ?? 0) + (vc.bank_pending ?? 0)
  const toVerifyAmount = Number(va.pending ?? 0) + Number(va.mismatch ?? 0) + Number(va.used_elsewhere ?? 0) + Number(va.bank_pending ?? 0)
  const canModify = Boolean(data?.can_modify)
  const notStarted = data != null && data.start_date > data.today

  return (
    <div className="page">
      <div className="pagehead">
        <div>
          <p className="greet">Accounts</p>
          <h1>Ajmer Road Accounts Desk</h1>
          <p>
            Bills from DMS since {fmtDay(data?.start_date)}
            {data?.last_bill_date ? ` · newest bill ${fmtDay(data.last_bill_date)}` : ''}
          </p>
        </div>
        <div className="bdk-actions">
          {canModify && <button type="button" className="btn btn--primary" onClick={() => setAdvance(true)}>Receive before the bill</button>}
          <button type="button" className="btn" disabled={loading} onClick={() => { setReloadKey((k) => k + 1); void load(true) }}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          {data?.is_admin && <button type="button" className="btn" onClick={() => setSettings(true)}>Settings</button>}
        </div>
      </div>

      {toast && <div role="status" className={`adk-banner adk-banner--${toast.ok ? 'ok' : 'bad'}`}>{toast.msg}</div>}
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
      {notStarted && <div className="adk-banner adk-banner--info">This desk starts on {fmtDay(data.start_date)}. Bills dated before that are not shown.</div>}
      {data && !data.cash_book_open && (
        <div className="adk-banner adk-banner--warn">The Ajmer Road cash book is not open yet. Cash saved here waits, and goes into the cash book once an admin adds the branch in Cash Book → Settings.</div>
      )}

      <div className="adk-tiles bdk-tiles">
        <button type="button" className={`adk-tile ${tab === 'bills' && status === 'all' ? 'is-active' : ''}`} onClick={() => filter(() => { setTab('bills'); setStatus('all') })}>
          <span>Billed</span><strong>{inr(s?.billed)}</strong><small>{count(s?.bills, 'bill')}</small>
        </button>
        <button type="button" className={`adk-tile ${tab === 'bills' && status === 'settled' ? 'is-active' : ''}`} onClick={() => filter(() => { setTab('bills'); setStatus('settled') })}>
          <span>Received on these bills</span><strong>{inr(s?.received)}</strong><small>see settled bills</small>
        </button>
        <button type="button" className={`adk-tile ${s?.due ? 'adk-tile--bad' : ''} ${tab === 'bills' && status === 'due' ? 'is-active' : ''}`} onClick={() => filter(() => { setTab('bills'); setStatus('due') })}>
          <span>Payment due</span><strong>{inr(s?.due)}</strong><small>{count(s?.due_count, 'bill')}</small>
        </button>
        <button type="button" className={`adk-tile ${tab === 'verify' ? 'is-active' : ''}`} onClick={() => setTab('verify')}>
          <span>To verify</span><strong>{inr(toVerifyAmount)}</strong><small>{count(toVerify, 'payment')}, all dates</small>
        </button>
        <button type="button" className={`adk-tile ${s?.attention ? 'adk-tile--bad' : ''} ${tab === 'bills' && status === 'attention' ? 'is-active' : ''}`} onClick={() => filter(() => { setTab('bills'); setStatus('attention') })}>
          <span>Needs attention</span><strong>{s?.attention ?? 0}</strong><small>bills to check</small>
        </button>
      </div>

      <div className="adk-tabs" role="tablist">
        {([['bills', 'Bills', 0], ['outstanding', 'Outstanding', 0], ['credit', 'Credit approvals', data?.credit_requested ?? 0], ['refunds', 'Excess refunds', data?.refunds_pending ?? 0], ['verify', 'Payments to verify', toVerify], ['awaiting', 'Bill awaited', data?.awaiting_bill ?? 0], ['unbilled', 'Payments without a bill', 0]] as const).map(([k, label, n]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`adk-tab ${tab === k ? 'is-active' : ''}`} onClick={() => setTab(k)}>
            {label}{n > 0 && <span className="adk-badge">{n}</span>}
          </button>
        ))}
      </div>

      {tab === 'bills' && (
        <>
          <div className="adk-chips-row">
            {BILL_FILTERS.map((o) => (
              <button key={o.value} type="button" aria-pressed={status === o.value} className={`adk-fchip ${status === o.value ? 'is-active' : ''}`} onClick={() => filter(() => setStatus(o.value))}>{o.label}</button>
            ))}
            <label className="adk-muted">From <input className="inp" type="date" style={{ width: 150 }} value={from} onChange={(e) => filter(() => setFrom(e.target.value))} /></label>
            <label className="adk-muted">To <input className="inp" type="date" style={{ width: 150 }} value={to} onChange={(e) => filter(() => setTo(e.target.value))} /></label>
            <input className="inp bdk-search" value={search} aria-label="Search bills" placeholder="Vehicle, invoice, job card, name, phone" onChange={(e) => filter(() => setSearch(e.target.value))} />
            <button type="button" className="btn btn--sm" disabled={!data?.total} onClick={() => { exportBills({ status, from, to, search: q }).catch((e) => flash(errorText(e), false)) }}>Excel</button>
          </div>
          <p className="adk-muted">
            Collected{from || to ? ' in this period' : ''}: {COLLECT_MODES.filter((m) => data?.collected[m]).map((m) => `${MODE_LABEL[m]} ${inr(data?.collected[m])}`).join(' · ') || 'nothing yet'}
          </p>
          <div className="brx-panel acct-table-panel">
            {!data ? <div className="brx-settle-status">{error ? 'Bills did not load. Use Refresh.' : 'Loading bills…'}</div>
              : data.rows.length === 0 ? <div className="brx-settle-status">No bills in this view.</div>
              : (
                <div className="acct-table-scroll">
                  <table className="brx-settle-table">
                    <thead><tr><th>Bill</th><th>Vehicle / customer</th><th>Bill amount</th><th>Received</th><th>Balance</th><th>Status</th><th>Verification</th><th>Actions</th></tr></thead>
                    <tbody>
                      {data.rows.map((b) => (
                        <tr key={b.id}>
                          <td><strong>{b.invoice_number}</strong><div className="adk-muted">{fmtDay(b.invoice_date)}{b.portal ? ` · ${b.portal}` : ''}</div></td>
                          <td><strong>{b.reg_number || '—'}</strong> · {b.customer_name || '—'}<div className="adk-muted">{b.job_card_number || 'no JC'}{b.sr_type ? ` · ${b.sr_type}` : ''}</div></td>
                          <td>{inr(b.amount)}</td>
                          <td>{inr(b.received)}{b.modes && <div className="adk-muted">{b.modes.split(',').map((m) => MODE_LABEL[m as DeskMode] ?? m).join(', ')}</div>}</td>
                          <td>{inr(b.due)}</td>
                          <td><BillStatusChip bill={b} /></td>
                          <td><BillVerifyChip bill={b} /></td>
                          <td>
                            <div className="bdk-actions">
                            {(b.received > 0 || (b.amount > 0 && b.status !== 'cancelled')) && (
                              <button type="button" className={`btn btn--sm ${canModify && b.due > 0 ? 'btn--primary' : ''}`} onClick={() => setOpenBill(b.id)}>{canModify && b.due > 0 ? 'Capture' : 'Open'}</button>
                            )}
                            {canModify && b.due > 0 && b.credit?.status !== 'requested' && b.credit?.status !== 'approved' && (
                              <button type="button" className="btn btn--sm" onClick={() => setCreditBill(b)}>Request credit</button>
                            )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </div>
          <Pager size={PAGE} page={page} total={data?.total ?? 0} onPage={setPage} />
        </>
      )}
      {data && tab === 'outstanding' && <OutstandingTab branch={BRANCH} today={data.today} canModify={canModify} reloadKey={reloadKey} onChanged={changed} onOpen={setOpenBill} onCredit={setCreditBill} />}
      {tab === 'credit' && <CreditTab branch={BRANCH} reloadKey={reloadKey} onChanged={changed} onOpen={setOpenBill} />}
      {tab === 'refunds' && <RefundsTab branch={BRANCH} canModify={canModify} reloadKey={reloadKey} onChanged={changed} onOpen={setOpenBill} />}
      {tab === 'verify' && <ReceiptsTab key="verify" views={['unverified', 'verified', 'voided', 'all']} canModify={canModify} reloadKey={reloadKey} onChanged={changed} />}
      {tab === 'awaiting' && <ReceiptsTab key="awaiting" views={['awaiting_bill']} canModify={canModify} reloadKey={reloadKey} onChanged={changed} />}
      {tab === 'unbilled' && <UnbilledTab reloadKey={reloadKey} isAdmin={Boolean(data?.is_admin)} />}

      {data && openBill != null && <PaymentModal branch={BRANCH} billId={openBill} today={data.today} canModify={canModify} onChanged={changed} onClose={() => setOpenBill(null)} />}
      {data && creditBill && <CreditRequestModal branch={BRANCH} bill={creditBill} today={data.today} onClose={() => setCreditBill(null)} onSaved={(msg) => { setCreditBill(null); changed(msg) }} />}
      {data && advance && <PaymentModal branch={BRANCH} billId={null} today={data.today} canModify={canModify} onChanged={changed} onClose={() => setAdvance(false)} />}
      {data && settings && <SettingsModal data={data} onClose={() => setSettings(false)} onSaved={() => { setSettings(false); flash('Settings saved.'); void load(true) }} />}
    </div>
  )
}

const VIEW_LABEL: Record<ReceiptView, string> = { unverified: 'To verify', verified: 'Verified', awaiting_bill: 'Bill awaited', voided: 'Voided', all: 'All payments' }

function ReceiptsTab({ views, canModify, reloadKey, onChanged }: { views: ReceiptView[]; canModify: boolean; reloadKey: number; onChanged: (msg: string) => void }) {
  const [view, setView] = useState<ReceiptView>(views[0])
  const [search, setSearch] = useState('')
  const q = useDebounced(search)
  const [page, setPage] = useState(0)
  const [data, setData] = useState<{ total: number; amount: number; rows: DeskReceipt[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [joining, setJoining] = useState<DeskReceipt | null>(null)

  useEffect(() => {
    let live = true
    fetchDeskReceipts(BRANCH, view, q, page, PAGE)
      .then((d) => { if (live) { setData(d); setError(null) } })
      .catch((e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [view, q, page, reloadKey])

  return (
    <>
      <div className="adk-chips-row">
        {views.length > 1 && views.map((v) => (
          <button key={v} type="button" aria-pressed={view === v} className={`adk-fchip ${view === v ? 'is-active' : ''}`} onClick={() => { setView(v); setPage(0) }}>{VIEW_LABEL[v]}</button>
        ))}
        <span className="adk-muted">
          {view === 'awaiting_bill' ? 'Money received before the bill reached this desk. It joins the bill by itself when the vehicle or job card matches.' : view === 'unverified' ? 'Oldest first. UPI and card verify against the Payment Inbox; NEFT and cheque against the bank statement.' : ''}
          {data ? ` ${count(data.total, 'payment')} · ${inr(data.amount)}` : ''}
        </span>
        <input className="inp bdk-search" value={search} aria-label="Search payments" placeholder="Vehicle, ID, receipt, name" onChange={(e) => { setSearch(e.target.value); setPage(0) }} />
      </div>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
      <div className="brx-panel acct-table-panel">
        {!data ? <div className="brx-settle-status">{error ? 'Payments did not load.' : 'Loading payments…'}</div>
          : data.rows.length === 0 ? <div className="brx-settle-status">{view === 'unverified' ? 'Nothing left to verify.' : 'No payments in this view.'}</div>
          : (
            <div className="acct-table-scroll">
              <table className="brx-settle-table">
                <thead><tr><th>Receipt</th><th>Bill / customer</th><th>Mode</th><th>Amount</th><th>Verification</th><th>Actions</th></tr></thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id} className={r.verify === 'voided' ? 'adk-voided' : undefined}>
                      <td>{r.voucher_no}</td>
                      <td><ReceiptWho r={r} /></td>
                      <td>{MODE_LABEL[r.payment_mode]}<div className="adk-muted bdk-ref">{r.reference}</div></td>
                      <td>{inr(r.amount)}</td>
                      <td className="adk-novoid">{r.verify === 'voided' ? <span className="adk-muted">Voided by {r.voided_by_name}: {r.void_reason}</span> : <ReceiptVerifyCell r={r} />}</td>
                      <td className="adk-novoid">
                        {r.verify !== 'voided' && (
                          <div className="bdk-actions">
                            {canModify && <ReceiptActions branch={BRANCH} receipt={r} onDone={onChanged} />}
                            {canModify && r.bill_id == null && <button type="button" className="btn btn--sm btn--primary" onClick={() => setJoining(r)}>Join to bill</button>}
                            {r.bill_id == null && <button type="button" className="btn btn--sm" onClick={() => printDeskReceipt(null, [r])}>Print receipt</button>}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
      <Pager size={PAGE} page={page} total={data?.total ?? 0} onPage={setPage} />
      {joining && <JoinModal receipt={joining} onClose={() => setJoining(null)} onDone={(msg) => { setJoining(null); onChanged(msg) }} />}
    </>
  )
}

function JoinModal({ receipt: r, onClose, onDone }: { receipt: DeskReceipt; onClose: () => void; onDone: (msg: string) => void }) {
  const [search, setSearch] = useState(r.reg_number ?? '')
  const q = useDebounced(search)
  const [rows, setRows] = useState<DeskBill[] | null>(null)
  const [pick, setPick] = useState<DeskBill | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetchDeskBills(BRANCH, { search: q, limit: 20 })
      .then((d) => { if (live) setRows(d.rows.filter((b) => b.amount > 0 && b.status !== 'cancelled')) })
      .catch((e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [q])
  const over = pick != null && pick.received + r.amount - pick.amount >= 1
  const go = async () => {
    if (!pick) return
    setBusy(true)
    setError(null)
    try {
      await attachDeskReceipt(BRANCH, r.id, pick.id, reason.trim() || null)
      onDone(`${r.voucher_no} joined to bill ${pick.invoice_number}.`)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal title={`Join ${r.voucher_no} (${inr(r.amount)}) to a bill`} busy={busy} onClose={onClose}
      foot={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn--primary" disabled={busy || !pick || (over && !reason.trim())} onClick={() => void go()}>{busy ? 'Saving…' : 'Join'}</button>
      </>}>
      <input className="inp" autoFocus value={search} aria-label="Search bills" placeholder="Vehicle, invoice, job card or name" onChange={(e) => { setSearch(e.target.value); setPick(null) }} />
      <div className="bdk-picker">
        {!rows ? <div className="adk-muted">Looking…</div> : rows.length === 0 ? <div className="adk-muted">No bill found. It may not be in DMS yet.</div> : rows.map((b) => (
          <button key={b.id} type="button" className={`bdk-pick ${pick?.id === b.id ? 'is-active' : ''}`} aria-pressed={pick?.id === b.id} onClick={() => setPick(b)}>
            <span><strong>{b.invoice_number}</strong></span><span>{b.reg_number} · {b.customer_name}</span><span className="adk-muted">{fmtDay(b.invoice_date)}</span><span>Bill {inr(b.amount)} · balance {inr(b.due)}</span>
          </button>
        ))}
      </div>
      {over && (
        <label className="brx-field" style={{ marginTop: 10 }}><span className="brx-field-label adk-overdue">This is more than the bill. Why?</span>
          <input className="inp" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      )}
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
    </Modal>
  )
}

function UnbilledTab({ reloadKey, isAdmin }: { reloadKey: number; isAdmin: boolean }) {
  const [data, setData] = useState<{ terminals: string[]; rows: DeskInboxPayment[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetchUnbilledPayments(BRANCH).then((d) => { if (live) { setData(d); setError(null) } }).catch((e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [reloadKey])
  if (error) return <div className="adk-banner adk-banner--bad">{error}</div>
  if (!data) return <div className="adk-muted">Loading…</div>
  if (data.terminals.length === 0) {
    return <div className="adk-banner adk-banner--info">This list needs to know which QR and card machines are at Ajmer Road. {isAdmin ? 'Add them under Settings.' : 'Ask an admin to add them.'}</div>
  }
  return (
    <>
      <p className="adk-muted">Money received on {data.terminals.join(', ')} that is not on any bill. Payments that arrive without a machine name are not listed here; search their ID while capturing.</p>
      <div className="brx-panel acct-table-panel">
        {data.rows.length === 0 ? <div className="brx-settle-status">Every payment on these machines is on a bill.</div> : (
          <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead><tr><th>Received</th><th>Amount</th><th>Payer</th><th>ID</th><th>Machine</th></tr></thead>
              <tbody>
                {data.rows.map((p) => (
                  <tr key={p.id}><td>{fmtWhen(p.received_at)}</td><td>{inr(p.amount)}</td><td>{p.payer_name || p.masked_card || '—'}</td><td className="bdk-ref">{p.reference || '—'}</td><td>{p.terminal_id}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

function SettingsModal({ data, onClose, onSaved }: { data: DeskBills; onClose: () => void; onSaved: () => void }) {
  const [start, setStart] = useState(data.start_date)
  const [terminals, setTerminals] = useState(data.terminals.join('\n'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await saveDeskSettings(BRANCH, start, terminals.split(/[\n,]/).map((t) => t.trim()).filter(Boolean))
      onSaved()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal title="Ajmer Road desk settings" size="sm" busy={busy} onClose={onClose}
      foot={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn--primary" disabled={busy || !start} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
      </>}>
      <label className="brx-field"><span className="brx-field-label">Show bills dated from</span>
        <input className="inp" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
      <label className="brx-field"><span className="brx-field-label">Ajmer Road QR and card machines (one per line)</span>
        <textarea className="inp" rows={5} value={terminals} placeholder={'Terminal 9\nRJ053438'} onChange={(e) => setTerminals(e.target.value)} /></label>
      <p className="adk-muted">Write the names exactly as the Payment Inbox shows them.</p>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
    </Modal>
  )
}
