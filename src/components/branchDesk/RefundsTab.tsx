import { useEffect, useState } from 'react'
import { inr } from '../accounts/format'
import { decideDeskRefund, fetchDeskRefunds, reopenDeskRefund, type RefundRow, type RefundView } from '../../lib/api/branchDesk'
import { errorText, fmtWhen } from './format'
import { BillWho, Pager, ReasonModal } from './parts'
import { useDebounced } from './useDebounced'

const PAGE = 50
const VIEWS: { value: RefundView; label: string }[] = [{ value: 'pending', label: 'To decide' }, { value: 'approved', label: 'Approved' }, { value: 'denied', label: 'Denied' }, { value: 'all', label: 'All' }]

/** ₹500 or more above the bill, or money kept on a bill that DMS cancelled. */
export default function RefundsTab({ branch, canModify, reloadKey, onChanged, onOpen }: { branch: string; canModify: boolean; reloadKey: number; onChanged: (msg: string) => void; onOpen: (billId: number) => void }) {
  const [view, setView] = useState<RefundView>('pending')
  const [search, setSearch] = useState('')
  const q = useDebounced(search)
  const [page, setPage] = useState(0)
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchDeskRefunds>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [act, setAct] = useState<{ row: RefundRow; kind: 'approve' | 'deny' | 'reopen' } | null>(null)

  useEffect(() => {
    let live = true
    fetchDeskRefunds(branch, view, q, page, PAGE)
      .then((d) => { if (live) { setData(d); setError(null) } })
      .catch((e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [branch, view, q, page, reloadKey])

  const confirm = async (why: string) => {
    if (!act) return
    const { row, kind } = act
    if (kind === 'reopen') await reopenDeskRefund(branch, row.decision_id ?? 0, why)
    else await decideDeskRefund(branch, row.id, kind === 'approve', row.excess, why || null)
    setAct(null)
    onChanged(kind === 'reopen' ? `Refund on bill ${row.invoice_number} is open again.` : `Refund of ${inr(row.excess)} on bill ${row.invoice_number} ${kind === 'approve' ? 'approved' : 'denied'}.`)
  }

  return (
    <>
      <div className="adk-chips-row">
        {VIEWS.map((v) => (
          <button key={v.value} type="button" aria-pressed={view === v.value} className={`adk-fchip ${view === v.value ? 'is-active' : ''}`} onClick={() => { setView(v.value); setPage(0) }}>{v.label}{data ? ` (${data.counts[v.value]})` : ''}</button>
        ))}
        <span className="adk-muted">
          ₹500 or more above the bill, or money on a cancelled bill.{data ? ` To decide ${inr(data.pending_amount)} · approved ${inr(data.approved_amount)}` : ''}
        </span>
        <input className="inp bdk-search" value={search} aria-label="Search refunds" placeholder="Vehicle, invoice, name, phone" onChange={(e) => { setSearch(e.target.value); setPage(0) }} />
      </div>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
      <div className="brx-panel acct-table-panel">
        {!data ? <div className="brx-settle-status">{error ? 'Refunds did not load.' : 'Loading refunds…'}</div>
          : data.rows.length === 0 ? <div className="brx-settle-status">{view === 'pending' ? 'No excess to decide.' : 'No refunds in this view.'}</div>
          : (
            <div className="acct-table-scroll">
              <table className="brx-settle-table">
                <thead><tr><th>Customer / bill</th><th>Bill</th><th>Received</th><th>Excess</th><th>Decision</th><th>Actions</th></tr></thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id}>
                      <td><BillWho b={r} /></td>
                      <td>{inr(r.amount)}{r.status === 'cancelled' && <div className="adk-overdue bdk-note">Cancelled in DMS</div>}</td>
                      <td>{inr(r.received)}</td>
                      <td><strong>{inr(r.excess)}</strong></td>
                      <td>
                        {!r.decision ? <span className="adk-muted">Not decided</span> : (
                          <>
                            {r.decision === 'approved' ? 'Approved' : 'Denied'}{r.decided_excess !== r.excess && ` for ${inr(r.decided_excess)}`}
                            <div className="adk-muted">{r.decided_by_name}, {fmtWhen(r.decided_at)}{r.note ? `: ${r.note}` : ''}</div>
                            {r.refund_pending && <div className="adk-overdue bdk-note">The excess has grown since: decide again</div>}
                          </>
                        )}
                      </td>
                      <td>
                        <div className="bdk-actions">
                          {canModify && r.refund_pending && (
                            <>
                              <button type="button" className="btn btn--sm btn--primary" onClick={() => setAct({ row: r, kind: 'approve' })}>Approve refund</button>
                              <button type="button" className="btn btn--sm" onClick={() => setAct({ row: r, kind: 'deny' })}>Deny</button>
                            </>
                          )}
                          {canModify && r.decision && !r.refund_pending && <button type="button" className="btn btn--sm" onClick={() => setAct({ row: r, kind: 'reopen' })}>Reopen</button>}
                          <button type="button" className="btn btn--sm" onClick={() => onOpen(r.id)}>Open bill</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
      <Pager page={page} size={PAGE} total={data?.total ?? 0} onPage={setPage} />
      {act && (
        <ReasonModal key={act.kind} title={`${act.kind === 'approve' ? 'Approve refund' : act.kind === 'deny' ? 'Deny refund' : 'Reopen refund'} · ${act.row.invoice_number}`}
          text={act.kind === 'approve' ? `Marks ${inr(act.row.excess)} to be returned to ${act.row.customer_name || 'the customer'}. It does not pay the money: enter a cash refund in the Cash Book when it is handed over.`
            : act.kind === 'deny' ? `${inr(act.row.excess)} stays with the workshop.` : 'The decision is removed and the bill goes back to “To decide”.'}
          label={act.kind === 'approve' ? 'Note (optional)' : 'Reason'} placeholder={act.kind === 'approve' ? 'e.g. Return by UPI' : 'e.g. Adjusted in the next bill'} optional={act.kind === 'approve'}
          confirm={act.kind === 'approve' ? 'Approve refund' : act.kind === 'deny' ? 'Deny refund' : 'Reopen'} onClose={() => setAct(null)} onConfirm={confirm} />
      )}
    </>
  )
}
