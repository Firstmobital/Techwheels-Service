/**
 * Driver payments (DBL-0255): requests sent from Driver Management. An admin approves, the cashier pays;
 * only "Pay" posts a voucher (Conveyance Expenses), through the same checks as any other payment.
 */
import { useCallback, useEffect, useState } from 'react'
import { PAY_STATUS_LABEL, decideDriverPayment, listDriverPayments, payDriverPayment, type DriverPayment } from '../../lib/api/driverPay'
import { formatDate, formatInr } from '../../lib/cashBook/core'
import { formatIst } from '../../lib/driverTripUi'

export function DriverPaymentsView({ branch, isAdmin, canPost, refreshKey, onChanged }: {
  branch: string
  isAdmin: boolean
  canPost: boolean
  refreshKey: number
  onChanged: (message: string) => void
}) {
  const [open, setOpen] = useState(true)
  const [rows, setRows] = useState<DriverPayment[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<number | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)

  const load = useCallback(async () => {
    const res = await listDriverPayments(branch, open)
    if (res.data) setRows(res.data)
    setError(res.error ?? '')
  }, [branch, open])
  useEffect(() => { void load() }, [load, refreshKey])

  async function decide(p: DriverPayment, approve: boolean) {
    const reason = approve ? undefined : window.prompt(`Reject ${formatInr(p.amount)} for ${p.driver_name}. Reason:`)?.trim()
    if (!approve && !reason) return
    setBusy(p.id)
    const res = await decideDriverPayment(p.id, approve, reason)
    setBusy(null)
    if (res.error) setError(res.error)
    else onChanged(`${formatInr(p.amount)} for ${p.driver_name} ${approve ? 'approved' : 'rejected'}`)
  }

  async function pay(p: DriverPayment) {
    if (!window.confirm(`Pay ${formatInr(p.amount)} in cash to ${p.driver_name}? This posts a voucher.`)) return
    setBusy(p.id)
    const res = await payDriverPayment(p.id)
    setBusy(null)
    if (res.error) setError(res.error)
    else onChanged(`${res.data?.voucher_no ?? 'Voucher'} posted · ${formatInr(p.amount)} paid to ${p.driver_name}`)
  }

  return (
    <div>
      <div className="row cb-toolbar" style={{ display: 'flex', marginBottom: 10 }}>
        <button type="button" className={`btn btn--sm ${open ? 'btn--primary' : 'btn--ghost'}`} onClick={() => { setRows(null); setOpen(true) }}>To approve or pay</button>
        <button type="button" className={`btn btn--sm ${open ? 'btn--ghost' : 'btn--primary'}`} onClick={() => { setRows(null); setOpen(false) }}>Paid and rejected</button>
      </div>
      {error ? <div className="brx-settle-banner is-error" role="alert">{error}</div> : null}
      <div className="table-wrap">
        <table className="tbl cb-tbl">
          <thead>
            <tr><th>Driver</th><th>Trips</th><th className="num">KM × rate</th><th className="num">Amount</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {!rows ? <tr><td colSpan={6} className="cb-empty">Loading…</td></tr> : null}
            {rows?.length === 0 ? <tr><td colSpan={6} className="cb-empty">{open ? 'No driver payment is waiting. Requests are sent from Driver Management.' : 'No paid or rejected driver payments yet.'}</td></tr> : null}
            {rows?.map((p) => (
              <tr key={p.id}>
                <td><strong>{p.driver_name}</strong><div className="cb-muted cb-small">Sent {formatIst(p.sent_at)} by {p.sent_by ?? '—'}</div></td>
                <td className="cb-wrap">
                  <button type="button" className="btn btn--sm btn--quiet" aria-expanded={expanded === p.id} onClick={() => setExpanded(expanded === p.id ? null : p.id)}>
                    {p.trip_count} trip{p.trip_count === 1 ? '' : 's'}
                  </button>
                  {expanded === p.id ? p.trips.map((t) => (
                    <div key={t.trip_id} className="cb-small">
                      {formatDate(t.trip_date)} · {t.reg_number} · {t.trip_type} · {t.road_km} km{t.km_source === 'manual' ? ' (typed)' : ''} · {formatInr(t.amount)}
                    </div>
                  )) : null}
                  {expanded !== p.id && p.trips.some((t) => t.km_source === 'manual') ? <span className="cb-pill cb-pill--warn">KM typed by hand</span> : null}
                </td>
                <td className="num">{p.total_km} × ₹{p.rate_per_km}</td>
                <td className="num"><strong>{formatInr(p.amount)}</strong></td>
                <td>
                  {PAY_STATUS_LABEL[p.status]}
                  <div className="cb-muted cb-small">
                    {p.status === 'approved' ? `by ${p.approved_by ?? '—'}` : null}
                    {p.status === 'paid' || p.status === 'reversed' ? `${p.voucher_no ?? ''} · ${formatIst(p.paid_at)}` : null}
                    {p.status === 'rejected' ? `${p.reject_reason} · ${p.rejected_by ?? ''}` : null}
                  </div>
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {p.status === 'sent' && isAdmin ? <button type="button" className="btn btn--sm btn--primary" disabled={busy !== null} onClick={() => void decide(p, true)}>Approve</button> : null}{' '}
                  {p.status === 'approved' && canPost ? <button type="button" className="btn btn--sm btn--primary" disabled={busy !== null} onClick={() => void pay(p)}>Pay cash</button> : null}{' '}
                  {(p.status === 'sent' || p.status === 'approved') && isAdmin ? <button type="button" className="btn btn--sm btn--ghost cb-btn-danger" disabled={busy !== null} onClick={() => void decide(p, false)}>Reject</button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
