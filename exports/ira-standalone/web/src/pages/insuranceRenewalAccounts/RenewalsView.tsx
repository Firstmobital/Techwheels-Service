import { useEffect, useMemo, useState } from 'react'
import { RECON_LABEL, balanceDue, fetchLedger, receivedExcess, type LedgerRow, type ReconStatus } from '../../lib/api/insuranceRenewalAccounts'
import { BRANCHES, Empty, ReconPill, addDays, errText, exportXlsx, fmtDate, inr, ledgerExportRow, todayYmd, type ViewProps } from './shared'

export function RenewalsView({ notify, refreshKey, openCase }: ViewProps) {
  const [from, setFrom] = useState(addDays(todayYmd(), -180))
  const [to, setTo] = useState(todayYmd())
  const [branch, setBranch] = useState('')
  const [status, setStatus] = useState<ReconStatus | 'open' | ''>('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<LedgerRow[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => { const t = setTimeout(() => setQ(search), 350); return () => clearTimeout(t) }, [search])
  useEffect(() => {
    let live = true
    setLoading(true)
    fetchLedger({ from: q ? undefined : from, to: q ? undefined : to, branch: branch || undefined, status, search: q || undefined })
      .then((r) => { if (live) setRows(r) })
      .catch((e) => notify(errText(e, 'Could not load renewals'), false))
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [from, to, branch, status, q, refreshKey, notify])

  const totals = useMemo(() => rows.reduce((a, r) => ({ expected: a.expected + r.expected, verified: a.verified + r.verified_total, out: a.out + balanceDue(r), reported: a.reported + r.reported, disc: a.disc + r.discount_approved + r.discount_pending, refund: a.refund + r.refund_committed }),
    { expected: 0, verified: 0, out: 0, reported: 0, disc: 0, refund: 0 }), [rows])

  return (
    <div>
      <div className="ira-bar">
        <input className="inp ira-bar__grow" placeholder="Search customer, policy, reg. no., chassis, mobile, IR no. (all dates)" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="ira-muted">Issued <input className="inp inp--compact" type="date" value={from} disabled={!!q} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="ira-muted">to <input className="inp inp--compact" type="date" value={to} disabled={!!q} onChange={(e) => setTo(e.target.value)} /></label>
        <select className="inp inp--compact" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
          <option value="">All branches</option>{BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <select className="inp inp--compact" value={status} onChange={(e) => setStatus(e.target.value as ReconStatus | 'open' | '')} aria-label="Status">
          <option value="">All statuses</option><option value="open">Open (balance or not verified)</option>
          {Object.entries(RECON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button type="button" className="btn btn--sm btn--ghost" disabled={!rows.length} onClick={() => exportXlsx(`insurance-renewals-${todayYmd()}`, [{ name: 'All Renewals', rows: rows.map(ledgerExportRow) }])}>Excel</button>
      </div>
      {loading ? <p className="ira-muted">Loading…</p> : null}
      {!loading && !rows.length ? <Empty>No renewals match. New entries appear here after “Submit to Accounts” or a bulk import.</Empty> : null}
      {rows.length ? (
        <div className="tbl-wrap">
          <table className="tbl ira-tbl">
            <thead>
              <tr><th>IR no.</th><th>Customer</th><th>Policy</th><th>Issued</th><th>Salesperson</th><th className="num">Policy ₹</th><th className="num">Received</th><th className="num">Verified</th><th className="num">Balance</th><th className="num">Discount</th><th className="num">Refund</th><th>Status</th></tr>
            </thead>
            <tbody>
              {rows.slice(0, 1000).map((r) => (
                <tr key={r.id} className="ira-click" onClick={() => openCase(r.id)}>
                  <td>{r.renewal_no}</td>
                  <td>{r.customer_name}<span className="ira-sub">{r.reg_no ?? r.chassis_no ?? ''}</span></td>
                  <td>{r.insurer_name}<span className="ira-sub">{r.policy_no}</span></td>
                  <td>{fmtDate(r.issue_date ?? r.created_at)}</td>
                  <td>{r.owner_employee_name ?? r.posp_name ?? '—'}<span className="ira-sub">{r.branch ?? ''}</span></td>
                  <td className="num">{inr(r.expected)}</td>
                  <td className="num">{inr(r.reported)}</td>
                  <td className="num">{inr(r.verified_total)}</td>
                  <td className="num">{balanceDue(r) > 0 ? <strong>{inr(balanceDue(r))}</strong> : receivedExcess(r) > 0 ? <span className="ira-muted">+{inr(receivedExcess(r))} excess</span> : '—'}</td>
                  <td className="num">{r.discount_approved + r.discount_pending > 0 ? <>{inr(r.discount_approved + r.discount_pending)}<span className="ira-sub">{r.discount_pending > 0 ? (r.discount_approved > 0 ? `${inr(r.discount_pending)} to approve` : 'To approve') : 'Approved'}</span></> : '—'}</td>
                  <td className="num">{r.refund_committed > 0 ? <>{inr(r.refund_committed)}<span className="ira-sub">{refundNote(r)}</span></> : '—'}</td>
                  <td><ReconPill status={r.recon_status} />{r.refunds_pending_approval || r.refund_outstanding ? <span className="ira-sub">Refund pending</span> : null}{r.discount_pending ? <span className="ira-sub">Discount to approve</span> : null}</td>
                </tr>
              ))}
              <tr className="ira-total"><td colSpan={5}>{rows.length} cases{rows.length > 1000 ? ' (first 1000 shown; Excel has all)' : ''}</td><td className="num">{inr(totals.expected)}</td><td className="num">{inr(totals.reported)}</td><td className="num">{inr(totals.verified)}</td><td className="num">{inr(totals.out)}</td><td className="num">{inr(totals.disc)}</td><td className="num">{inr(totals.refund)}</td><td /></tr>
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}

function refundNote(r: LedgerRow): string {
  if (r.refunds_pending_approval > 0) return 'To approve'
  if (r.refund_verified >= r.refund_committed) return 'Paid, verified'
  if (r.refund_paid > 0) return `Paid ${inr(r.refund_paid)}`
  return 'Approved, to pay'
}
