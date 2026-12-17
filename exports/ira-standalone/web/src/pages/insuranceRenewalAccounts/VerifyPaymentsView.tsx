import { useEffect, useMemo, useState } from 'react'
import { fetchOpenClaims, rejectClaim, unverifyClaim, verifyClaim, type OpenClaim } from '../../lib/api/insuranceRenewalAccounts'
import { Empty, askReason, errText, exportXlsx, fmtDate, fmtDateTime, inr, todayYmd, type ViewProps } from './shared'

const MODE_LABEL: Record<string, string> = { DIRECT_TO_INSURER: 'Direct to insurer', CASH: 'Cash' }

/**
 * Accounts' queue: every payment receipt a salesperson entered, oldest first. Check it in the bank account,
 * the insurer portal or the cash book, then Verify (say how you checked) or Reject. The person who entered a
 * receipt cannot verify it. Only verified money counts as collected.
 */
export function VerifyPaymentsView({ roles, notify, refresh, refreshKey, openCase }: ViewProps) {
  const [status, setStatus] = useState<'reported' | 'verified' | 'rejected'>('reported')
  const [rows, setRows] = useState<OpenClaim[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<number | null>(null)

  useEffect(() => {
    let live = true
    setLoading(true)
    fetchOpenClaims(status)
      .then((r) => { if (live) setRows(r) })
      .catch((e) => notify(errText(e, 'Could not load payments'), false))
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [status, refreshKey, notify])

  const list = useMemo(() => {
    const s = q.trim().toUpperCase()
    if (!s) return rows
    return rows.filter((r) => [r.renewal?.renewal_no, r.renewal?.customer_name, r.renewal?.policy_no, r.utr, r.payer_name, String(r.amount)]
      .some((v) => (v ?? '').toUpperCase().includes(s)))
  }, [rows, q])
  const total = list.reduce((a, r) => a + r.amount, 0)

  const act = async (id: number, fn: () => Promise<void>, ok: string) => {
    setBusy(id)
    try { await fn(); refresh(ok) } catch (e) { notify(errText(e, 'Failed'), false) } finally { setBusy(null) }
  }
  const verify = (r: OpenClaim) => {
    const note = window.prompt(`How did you check ₹${r.amount}? (e.g. "HDFC statement 17-Dec", "Insurer receipt 123", "Cash book p.4")`)
    if (note === null) return
    if (!note.trim()) { window.alert('Say how you checked it.'); return }
    void act(r.id, () => verifyClaim(r.id, note.trim()), 'Payment verified')
  }

  return (
    <div>
      <div className="ira-bar">
        <select className="inp inp--compact" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Status">
          <option value="reported">Waiting for verification</option>
          <option value="verified">Verified</option>
          <option value="rejected">Rejected</option>
        </select>
        <input className="inp ira-bar__grow" placeholder="Search IR no., customer, policy, UTR, payer, amount" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="ira-muted">{list.length} · {inr(total)}</span>
        <button type="button" className="btn btn--sm btn--ghost" disabled={!list.length} onClick={() => exportXlsx(`ira-payments-${status}-${todayYmd()}`, [{ name: 'Payments', rows: list.map((r) => ({
          'Renewal no.': r.renewal?.renewal_no, Customer: r.renewal?.customer_name, Policy: r.renewal?.policy_no, Branch: r.renewal?.branch, Salesperson: r.renewal?.owner_employee_name,
          Amount: r.amount, 'Paid on': r.paid_on, Mode: r.mode, UTR: r.utr, Payer: r.payer_name, 'Payer UPI': r.payer_vpa, Entered: r.created_at,
          Status: r.status, 'Verified on': r.verified_at, 'Verified by': r.verified_by_employee_code, 'How checked': r.verify_note, 'Reject reason': r.reject_reason,
        })) }])}>Excel</button>
      </div>
      {loading ? <p className="ira-muted">Loading…</p> : null}
      {!loading && !list.length ? <Empty>{status === 'reported' ? 'Nothing waiting. New receipts appear here when sales submit an entry.' : 'No payments in this view.'}</Empty> : null}
      {list.length ? (
        <div className="tbl-wrap">
          <table className="tbl ira-tbl">
            <thead><tr><th>Case</th><th className="num">Amount</th><th>Paid</th><th>UTR / reference</th><th>Payer</th><th>{status === 'reported' ? 'Entered' : status === 'verified' ? 'Verified' : 'Reason'}</th><th /></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td>
                    <button type="button" className="ira-link" onClick={() => r.renewal && openCase(r.renewal.id)}>{r.renewal?.renewal_no}</button>
                    <span className="ira-sub">{r.renewal?.customer_name} · {r.renewal?.owner_employee_name ?? ''}{r.renewal?.gross_premium ? ` · policy ${inr(r.renewal.gross_premium)}` : ''}</span>
                  </td>
                  <td className="num"><strong>{inr(r.amount, 2)}</strong></td>
                  <td>{fmtDate(r.paid_on)}<span className="ira-sub">{MODE_LABEL[r.mode ?? ''] ?? r.mode ?? ''}{r.source === 'screenshot' ? ' · screenshot' : ''}</span></td>
                  <td>{r.utr ?? '—'}</td>
                  <td>{r.payer_name ?? '—'}{r.payer_vpa ? <span className="ira-sub">{r.payer_vpa}</span> : null}</td>
                  <td>
                    {status === 'reported' ? fmtDateTime(r.created_at) : null}
                    {status === 'verified' ? <>{fmtDateTime(r.verified_at)}<span className="ira-sub">{r.verified_by_employee_code ?? ''} · {r.verify_note}</span></> : null}
                    {status === 'rejected' ? r.reject_reason : null}
                  </td>
                  <td className="ira-actions">
                    {status === 'reported' ? <>
                      <button type="button" className="btn btn--sm btn--primary" disabled={busy === r.id} onClick={() => verify(r)}>Verify</button>
                      <button type="button" className="btn btn--sm btn--ghost" disabled={busy === r.id} onClick={() => { const x = askReason('Why reject this payment? (failed / not received / wrong case)'); if (x) void act(r.id, () => rejectClaim(r.id, x), 'Payment rejected') }}>Reject</button>
                    </> : null}
                    {status === 'verified' && roles.isAccountsManager ? (
                      <button type="button" className="btn btn--sm btn--ghost" disabled={busy === r.id} onClick={() => { const x = askReason('Reason for un-verifying'); if (x) void act(r.id, () => unverifyClaim(r.id, x), 'Payment set back to not verified') }}>Un-verify</button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className="ira-note">Check each receipt in the bank account, insurer portal or cash book before verifying. The person who entered a receipt cannot verify it. Only verified money counts as collected; a closed case reopens if a payment is un-verified.</p>
    </div>
  )
}
