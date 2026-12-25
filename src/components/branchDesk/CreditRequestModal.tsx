import { useEffect, useState } from 'react'
import { inr } from '../accounts/format'
import { CREDIT_REASON_OPTIONS, istAddDays, type CreditReason } from '../../lib/api/accountsProcess'
import { checkDeskCredit, requestDeskCredit, type DeskBill, type DeskCreditCheck } from '../../lib/api/branchDesk'
import { errorText } from './format'
import { LimitCheck } from './LimitCheck'
import { Modal } from './parts'

/** Ask for credit on one bill, with the limit check from the server. */
export default function CreditRequestModal({ branch, bill, today, onSaved, onClose }: { branch: string; bill: DeskBill; today: string; onSaved: (msg: string) => void; onClose: () => void }) {
  const [amount, setAmount] = useState(String(bill.due))
  const [reason, setReason] = useState<CreditReason>('customer_pays_later')
  const [note, setNote] = useState('')
  const [expected, setExpected] = useState(istAddDays(today, 7))
  const [check, setCheck] = useState<DeskCreditCheck | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const amt = Number(amount)
  const amountError = !(amt > 0) ? 'Enter the amount' : amt > bill.due ? `Cannot be more than the ${inr(bill.due)} still owed` : null
  const dateError = !expected ? 'Pick a date' : expected < today ? 'The date cannot be in the past' : null
  const valid = !amountError && !dateError

  useEffect(() => {
    if (!valid) return
    let live = true
    const t = window.setTimeout(() => {
      checkDeskCredit(branch, bill.id, amt, expected)
        .then((c) => { if (live) setCheck(c) })
        .catch((e) => { if (live) setError(errorText(e)) })
    }, 300)
    return () => { live = false; window.clearTimeout(t) }
  }, [branch, bill.id, amt, expected, valid])

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await requestDeskCredit(branch, bill.id, { amount: amt, reason, note: note.trim(), expected })
      onSaved(`Credit of ${inr(amt)} on bill ${bill.invoice_number} sent for approval${r.needs_senior ? ' (needs a senior manager)' : ''}.`)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Modal title={`Request credit · ${bill.invoice_number}`} busy={busy} onClose={onClose}
      foot={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn--primary" disabled={busy || !valid || !note.trim()} onClick={() => void save()}>{busy ? 'Sending…' : 'Send for approval'}</button>
      </>}>
      <p style={{ marginTop: 0 }}>
        <strong>{bill.reg_number || '—'}</strong> · {bill.customer_name || '—'}
        <span className="adk-muted"> · bill {inr(bill.amount)} · received {inr(bill.received)} · still owed {inr(bill.due)}</span>
      </p>
      <div className="brx-form-grid-2">
        <label className="brx-field"><span className="brx-field-label">Amount on credit (₹)</span>
          <input className="inp" type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          {amountError && <span className="adk-line__err">{amountError}</span>}</label>
        <label className="brx-field"><span className="brx-field-label">Customer will pay by</span>
          <input className="inp" type="date" min={today} value={expected} onChange={(e) => setExpected(e.target.value)} />
          {dateError && <span className="adk-line__err">{dateError}</span>}</label>
        <label className="brx-field"><span className="brx-field-label">Reason</span>
          <select className="sel" value={reason} onChange={(e) => setReason(e.target.value as CreditReason)}>
            {CREDIT_REASON_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select></label>
        <label className="brx-field"><span className="brx-field-label">Note (required)</span>
          <input className="inp" value={note} placeholder="Who promised what, and how they will pay" onChange={(e) => setNote(e.target.value)} /></label>
      </div>
      <div style={{ marginTop: 12 }}>{valid && check ? <LimitCheck c={check} /> : <span className="adk-muted">The limit check appears here.</span>}</div>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
    </Modal>
  )
}
