import { useEffect, useState } from 'react'
import { inr } from '../accounts/format'
import { CREDIT_REASON_OPTIONS, type CreditStatus } from '../../lib/api/accountsProcess'
import { decideDeskCredit, fetchDeskCredits, revokeDeskCredit, type DeskCreditRow } from '../../lib/api/branchDesk'
import { CREDIT_LABEL, errorText, fmtDay, fmtWhen } from './format'
import { LimitCheck } from './LimitCheck'
import { BillWho, Modal, Pager, ReasonModal } from './parts'

const PAGE = 50
const VIEWS: { value: CreditStatus | 'all'; label: string }[] = [
  { value: 'requested', label: 'Waiting for approval' },
  { value: 'approved', label: 'On credit' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
]

export default function CreditTab({ branch, reloadKey, onChanged, onOpen }: { branch: string; reloadKey: number; onChanged: (msg: string) => void; onOpen: (billId: number) => void }) {
  const [view, setView] = useState<CreditStatus | 'all'>('requested')
  const [page, setPage] = useState(0)
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchDeskCredits>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deciding, setDeciding] = useState<DeskCreditRow | null>(null)
  const [revoking, setRevoking] = useState<DeskCreditRow | null>(null)

  useEffect(() => {
    let live = true
    fetchDeskCredits(branch, view, page, PAGE)
      .then((d) => { if (live) { setData(d); setError(null) } })
      .catch((e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [branch, view, page, reloadKey])

  return (
    <>
      <div className="adk-chips-row">
        {VIEWS.map((v) => (
          <button key={v.value} type="button" aria-pressed={view === v.value} className={`adk-fchip ${view === v.value ? 'is-active' : ''}`} onClick={() => { setView(v.value); setPage(0) }}>
            {v.label}{v.value !== 'all' && data?.counts[v.value] ? ` (${data.counts[v.value]})` : ''}
          </button>
        ))}
        <span className="adk-muted">Credit is asked for from Bills or Outstanding. The person who asks cannot approve it.</span>
      </div>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
      <div className="brx-panel acct-table-panel">
        {!data ? <div className="brx-settle-status">{error ? 'Requests did not load.' : 'Loading requests…'}</div>
          : data.rows.length === 0 ? <div className="brx-settle-status">{view === 'requested' ? 'No request is waiting.' : 'No requests in this view.'}</div>
          : (
            <div className="acct-table-scroll">
              <table className="brx-settle-table">
                <thead><tr><th>Bill / customer</th><th>Credit</th><th>Pays by</th><th>Reason</th><th>Asked by</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                  {data.rows.map((c) => (
                    <tr key={c.id}>
                      <td><BillWho b={c} /></td>
                      <td><strong>{inr(c.amount)}</strong><div className="adk-muted">owed now {inr(c.due)} of {inr(c.bill_amount)}</div>{c.status === 'requested' && c.limit_check.needs_senior && <span className="adk-senior">Senior needed</span>}</td>
                      <td>{fmtDay(c.expected_date)}</td>
                      <td>{CREDIT_REASON_OPTIONS.find((o) => o.value === c.reason_code)?.label}<div className="adk-muted">{c.note}</div></td>
                      <td>{c.requested_by_name}<div className="adk-muted">{fmtWhen(c.requested_at)}</div></td>
                      <td>
                        {CREDIT_LABEL[c.status]}
                        {c.decided_by_name && <div className="adk-muted">{c.status === 'rejected' ? 'Rejected' : 'Approved'} by {c.decided_by_name}, {fmtWhen(c.decided_at)}{c.decision_note ? `: ${c.decision_note}` : ''}</div>}
                        {c.revoke_reason && <div className="adk-muted">Revoked by {c.revoked_by_name}: {c.revoke_reason}</div>}
                        {c.closed_reason && <div className="adk-muted">{fmtWhen(c.closed_at)}: {c.closed_reason}</div>}
                      </td>
                      <td>
                        <div className="bdk-actions">
                          {c.status === 'requested' && (c.cannot_decide ? <span className="adk-muted">{c.cannot_decide}</span> : <button type="button" className="btn btn--sm btn--primary" onClick={() => setDeciding(c)}>Decide</button>)}
                          {c.status === 'approved' && data.can_approve && <button type="button" className="btn btn--sm" onClick={() => setRevoking(c)}>Revoke</button>}
                          <button type="button" className="btn btn--sm" onClick={() => onOpen(c.bill_id)}>Open bill</button>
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
      {deciding && <DecideModal branch={branch} c={deciding} onClose={() => setDeciding(null)} onDone={(msg) => { setDeciding(null); onChanged(msg) }} />}
      {revoking && (
        <ReasonModal title={`Revoke credit on ${revoking.invoice_number}`} text={`${inr(revoking.due)} is still owed. The bill goes back to payment due without credit.`} label="Reason" placeholder="e.g. Customer refused to pay" confirm="Revoke credit"
          onClose={() => setRevoking(null)} onConfirm={async (why) => { await revokeDeskCredit(branch, revoking.id, why); setRevoking(null); onChanged(`Credit on bill ${revoking.invoice_number} revoked.`) }} />
      )}
    </>
  )
}

function DecideModal({ branch, c, onClose, onDone }: { branch: string; c: DeskCreditRow; onClose: () => void; onDone: (msg: string) => void }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async (approve: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await decideDeskCredit(branch, c.id, approve, note.trim() || null)
      onDone(`Credit of ${inr(c.amount)} on bill ${c.invoice_number} ${approve ? 'approved' : 'rejected'}.`)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal title={`Credit of ${inr(c.amount)} · ${c.invoice_number}`} busy={busy} onClose={onClose}
      foot={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn" disabled={busy || !note.trim()} title={note.trim() ? undefined : 'Write why first'} onClick={() => void go(false)}>Reject</button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void go(true)}>{busy ? 'Saving…' : 'Approve credit'}</button>
      </>}>
      <BillWho b={c} />
      <p>Pays by <strong>{fmtDay(c.expected_date)}</strong> · {c.requested_by_name}: {c.note}</p>
      <LimitCheck c={c.limit_check} />
      <label className="brx-field" style={{ marginTop: 12 }}><span className="brx-field-label">Note (required to reject)</span>
        <input className="inp" value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
    </Modal>
  )
}
