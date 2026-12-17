import { useEffect, useMemo, useState } from 'react'
import { balanceDue, fetchLedger, fetchTxns, type BankTxn, type LedgerRow, type ReconStatus } from '../../lib/api/insuranceRenewalAccounts'
import { BRANCHES, addDays, errText, inr, todayYmd, type ViewProps } from './shared'

interface Card { key: string; label: string; count: number; amount: number; tone?: 'warn' | 'bad' | 'ok'; filter?: ReconStatus | 'open'; hint?: string }

const BUCKETS: Array<{ label: string; min: number; max: number }> = [
  { label: '0–7 days', min: 0, max: 7 },
  { label: '8–15 days', min: 8, max: 15 },
  { label: '16–30 days', min: 16, max: 30 },
  { label: '31–60 days', min: 31, max: 60 },
  { label: 'Over 60 days', min: 61, max: 1e9 },
]

export function DashboardView({ roles, notify, refreshKey }: ViewProps) {
  const [from, setFrom] = useState(addDays(todayYmd(), -90))
  const [to, setTo] = useState(todayYmd())
  const [branch, setBranch] = useState('')
  const [insurer, setInsurer] = useState('')
  const [owner, setOwner] = useState('')
  const [rows, setRows] = useState<LedgerRow[]>([])
  const [txns, setTxns] = useState<BankTxn[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let live = true
    setLoading(true)
    Promise.all([
      fetchLedger({ from, to, branch: branch || undefined }),
      roles.isAccounts ? fetchTxns({ category: 'open' }) : Promise.resolve([] as BankTxn[]),
    ])
      .then(([l, t]) => { if (live) { setRows(l); setTxns(t) } })
      .catch((e) => notify(errText(e, 'Could not load the dashboard'), false))
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [from, to, branch, roles.isAccounts, refreshKey, notify])

  const insurers = useMemo(() => [...new Set(rows.map((r) => r.insurer_name).filter(Boolean) as string[])].sort(), [rows])
  const owners = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of rows) if (r.owner_employee_code) m.set(r.owner_employee_code, r.owner_employee_name ?? r.owner_employee_code)
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [rows])

  const view = useMemo(() => rows.filter((r) => (!insurer || r.insurer_name === insurer) && (!owner || r.owner_employee_code === owner)
    && r.recon_status !== 'cancelled' && r.recon_status !== 'replaced'), [rows, insurer, owner])

  const cards: Card[] = useMemo(() => {
    const sum = (list: LedgerRow[], f: (r: LedgerRow) => number) => list.reduce((a, r) => a + f(r), 0)
    const by = (s: ReconStatus) => view.filter((r) => r.recon_status === s)
    const withOut = view.filter((r) => balanceDue(r) > 0)
    const exc = view.filter((r) => r.excess > 0)
    const refPend = view.filter((r) => r.refunds_pending_approval > 0)
    const refApproved = view.filter((r) => r.refund_outstanding > 0)
    const refToVerify = view.filter((r) => r.refund_paid > r.refund_verified)
    const discPend = view.filter((r) => r.discount_pending > 0)
    const extractionReview = view.filter((r) => r.extraction_status === 'review_required' || r.extraction_status === 'failed')
    const unid = txns.filter((t) => t.credit > 0 && t.unallocated > 0)
    return [
      { key: 'all', label: 'Renewals entered', count: view.length, amount: sum(view, (r) => r.expected) },
      { key: 'verified', label: 'Verified received', count: view.filter((r) => r.verified_total > 0).length, amount: sum(view, (r) => r.verified_total), tone: 'ok' },
      { key: 'out', label: 'Balance receivable', count: withOut.length, amount: sum(withOut, (r) => balanceDue(r)), tone: 'bad', filter: 'open' },
      { key: 'pend', label: 'Payment not received', count: by('payment_pending').length, amount: sum(by('payment_pending'), (r) => balanceDue(r)), tone: 'bad', filter: 'payment_pending' },
      { key: 'unver', label: 'Received, not verified', count: by('reported_unverified').length, amount: sum(by('reported_unverified'), (r) => r.reported), tone: 'warn', filter: 'reported_unverified', hint: 'Screenshots / claims waiting for a bank match' },
      { key: 'partial', label: 'Partly verified', count: by('partial').length, amount: sum(by('partial'), (r) => balanceDue(r)), tone: 'warn', filter: 'partial' },
      { key: 'recon', label: 'Reconciled', count: by('reconciled').length, amount: sum(by('reconciled'), (r) => r.verified_total), tone: 'ok', filter: 'reconciled' },
      { key: 'closed', label: 'Closed by accounts', count: by('closed').length, amount: sum(by('closed'), (r) => r.verified_total), filter: 'closed' },
      { key: 'excess', label: 'Excess received', count: exc.length, amount: sum(exc, (r) => r.excess), tone: 'warn' },
      { key: 'disc', label: 'Discounts to approve', count: discPend.length, amount: sum(discPend, (r) => r.discount_pending), tone: 'warn' },
      { key: 'refpend', label: 'Refunds to approve', count: refPend.length, amount: sum(refPend, (r) => r.refund_committed - r.refund_approved), tone: 'warn' },
      { key: 'refdue', label: 'Refunds approved, unpaid', count: refApproved.length, amount: sum(refApproved, (r) => r.refund_outstanding), tone: 'bad' },
      { key: 'refver', label: 'Refunds paid, to verify', count: refToVerify.length, amount: sum(refToVerify, (r) => r.refund_paid - r.refund_verified), tone: 'warn' },
      roles.isAccounts
        ? { key: 'unid', label: 'Unmatched bank credits', count: unid.length, amount: unid.reduce((a, t) => a + t.unallocated, 0), tone: 'warn', hint: 'All dates, not filtered' }
        : { key: 'ai', label: 'Policy data to review', count: extractionReview.length, amount: sum(extractionReview, (r) => r.expected), tone: 'warn' },
    ]
  }, [view, txns, roles.isAccounts])

  const ageing = useMemo(() => BUCKETS.map((b) => {
    const list = view.filter((r) => balanceDue(r) > 0 && r.pending_days >= b.min && r.pending_days <= b.max)
    return { ...b, count: list.length, amount: list.reduce((a, r) => a + balanceDue(r), 0) }
  }), [view])

  const byOwner = useMemo(() => {
    const m = new Map<string, { name: string; count: number; expected: number; verified: number; outstanding: number }>()
    for (const r of view) {
      const k = r.owner_employee_name ?? r.posp_name ?? 'Not assigned'
      const x = m.get(k) ?? { name: k, count: 0, expected: 0, verified: 0, outstanding: 0 }
      x.count++; x.expected += r.expected; x.verified += r.verified_total; x.outstanding += balanceDue(r)
      m.set(k, x)
    }
    return [...m.values()].sort((a, b) => b.outstanding - a.outstanding).slice(0, 12)
  }, [view])

  return (
    <div>
      <div className="ira-bar">
        <label className="ira-muted">Issued from <input className="inp inp--compact" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="ira-muted">to <input className="inp inp--compact" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <select className="inp inp--compact" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
          <option value="">All branches</option>
          {BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <select className="inp inp--compact" value={insurer} onChange={(e) => setInsurer(e.target.value)} aria-label="Insurer">
          <option value="">All insurers</option>
          {insurers.map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        <select className="inp inp--compact" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Salesperson">
          <option value="">All salespersons</option>
          {owners.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
        {loading ? <span className="ira-muted">Loading…</span> : null}
      </div>

      <div className="ira-cards">
        {cards.map((c) => (
          <div key={c.key} className={`ira-card ${c.tone ? `ira-card--${c.tone}` : ''}`} title={c.hint}>
            <span>{c.label}</span>
            <strong className="num">{c.count}</strong>
            <em className="num">{inr(c.amount)}</em>
          </div>
        ))}
      </div>

      <div className="ira-split">
        <div className="ira-pane">
          <div className="ira-pane__head">Balance receivable by age (days since issue)</div>
          <div className="ira-pane__body">
            <table className="tbl ira-tbl">
              <thead><tr><th>Age</th><th className="num">Cases</th><th className="num">Balance</th></tr></thead>
              <tbody>
                {ageing.map((b) => <tr key={b.label}><td>{b.label}</td><td className="num">{b.count}</td><td className="num">{inr(b.amount)}</td></tr>)}
                <tr className="ira-total"><td>Total</td><td className="num">{ageing.reduce((a, b) => a + b.count, 0)}</td><td className="num">{inr(ageing.reduce((a, b) => a + b.amount, 0))}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div className="ira-pane">
          <div className="ira-pane__head">Salesperson position (top 12 by balance)</div>
          <div className="ira-pane__body">
            <table className="tbl ira-tbl">
              <thead><tr><th>Salesperson</th><th className="num">Cases</th><th className="num">Expected</th><th className="num">Verified</th><th className="num">Balance</th></tr></thead>
              <tbody>
                {byOwner.map((o) => (
                  <tr key={o.name}><td>{o.name}</td><td className="num">{o.count}</td><td className="num">{inr(o.expected)}</td><td className="num">{inr(o.verified)}</td><td className="num">{inr(o.outstanding)}</td></tr>
                ))}
                {!byOwner.length ? <tr><td colSpan={5} className="ira-muted">No renewals in this period.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <p className="ira-note">Verified = matched to a bank credit, insurer receipt or cash receipt by accounts. Screenshots and promised refunds never reduce the balance.</p>
    </div>
  )
}
