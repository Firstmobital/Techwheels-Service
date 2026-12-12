import { useEffect, useState } from 'react'
import './accountsDesk.css'
import {
  CREDIT_REASON_OPTIONS,
  CUSTOMER_TYPE_LABEL,
  SENIOR_REASON_LABEL,
  checkCredit,
  istAddDays,
  istToday,
  requestCredit,
  type CreditCheck,
  type CreditReason,
  type RowStatus,
} from '../../lib/api/accountsProcess'
import { inr } from './format'
import Portal from './Portal'

/** Credit request form with a live limit check from the server. */
export default function CreditRequestModal({
  status,
  jcLabel,
  initialAmount,
  onClose,
  onSaved,
}: {
  status: RowStatus
  jcLabel: string
  initialAmount: number
  onClose: () => void
  onSaved: (s: RowStatus, needsSenior: boolean) => void
}) {
  const [amount, setAmount] = useState(String(initialAmount || status.gap || ''))
  const [reason, setReason] = useState<CreditReason>('customer_pays_later')
  const [note, setNote] = useState('')
  const [expected, setExpected] = useState(istAddDays(istToday(), 7))
  const [check, setCheck] = useState<CreditCheck | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const amt = Number(amount)
  const gap = Number(status.gap ?? 0)
  const amountError = !(amt > 0) ? 'Enter the amount' : amt > gap ? `Cannot be more than the ${inr(gap)} still owed` : null
  const dateError = !expected ? 'Pick a date' : expected < istToday() ? 'Date cannot be in the past' : null

  useEffect(() => {
    if (amountError || dateError) {
      setCheck(null)
      return
    }
    let live = true
    const t = window.setTimeout(() => {
      checkCredit(status.reception_entry_id, amt, expected)
        .then((c) => live && (setCheck(c), setCheckError(null)))
        .catch((e) => live && setCheckError(e instanceof Error ? e.message : 'Limit check failed'))
    }, 300)
    return () => {
      live = false
      window.clearTimeout(t)
    }
  }, [status.reception_entry_id, amt, expected, amountError, dateError])

  async function submit() {
    if (amountError || dateError || !note.trim()) return
    setSaving(true)
    setError(null)
    try {
      const res = await requestCredit({ receptionEntryId: status.reception_entry_id, amount: amt, reason, note: note.trim(), expectedDate: expected })
      onSaved(res.status, Boolean(res.request?.needs_senior))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Portal>
    <div className="modal-back" role="presentation" onClick={() => !saving && onClose()}>
      <div className="modal modal--md" role="dialog" aria-modal="true" aria-label="Request credit" onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">
          <h3>Request credit · {jcLabel}</h3>
          <button type="button" className="modal__x" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal__body">
          <p className="adk-muted" style={{ marginTop: 0 }}>
            Billed {inr(status.billed)} · received {inr(status.received)} · still owed {inr(gap)}. A credit approver (not you) must approve
            before the gatepass.
          </p>
          <div className="brx-form-grid-2">
            <label className="brx-field">
              <span className="brx-field-label">Amount on credit (₹)</span>
              <input className="inp" type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
              {amountError && amount !== '' && <span className="adk-line__err">{amountError}</span>}
            </label>
            <label className="brx-field">
              <span className="brx-field-label">Customer will pay by</span>
              <input className="inp" type="date" min={istToday()} value={expected} onChange={(e) => setExpected(e.target.value)} />
              {dateError && <span className="adk-line__err">{dateError}</span>}
            </label>
            <label className="brx-field">
              <span className="brx-field-label">Reason</span>
              <select className="sel" value={reason} onChange={(e) => setReason(e.target.value as CreditReason)}>
                {CREDIT_REASON_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="brx-field">
              <span className="brx-field-label">Note (required)</span>
              <input className="inp" value={note} placeholder="Who promised what, and how they will pay" onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>

          <div className="adk-limit" style={{ marginTop: 12 }}>
            {checkError ? (
              <span className="adk-line__err">{checkError}</span>
            ) : !check ? (
              <span className="adk-muted">Limit check appears here.</span>
            ) : (
              <>
                <table>
                  <tbody>
                    <tr>
                      <td>Customer</td>
                      <td>
                        {check.customer_name || check.customer_phone || 'No phone on job card'} · {CUSTOMER_TYPE_LABEL[check.customer_type] ?? check.customer_type}
                      </td>
                    </tr>
                    <tr>
                      <td>Credit limit</td>
                      <td>
                        {check.limit_amount == null ? 'No limit set' : inr(check.limit_amount)}
                        {check.max_days != null ? ` · ${check.max_days} days` : ''}
                      </td>
                    </tr>
                    <tr>
                      <td>Already on credit (other job cards)</td>
                      <td>{inr(check.already_on_credit)}</td>
                    </tr>
                    <tr>
                      <td>After this request</td>
                      <td>{inr(check.after_request)}</td>
                    </tr>
                  </tbody>
                </table>
                {check.needs_senior ? (
                  <div className="adk-limit__verdict is-senior">
                    Needs senior manager: {check.senior_reasons.map((r) => SENIOR_REASON_LABEL[r] ?? r).join('; ')}.
                  </div>
                ) : (
                  <div className="adk-limit__verdict is-ok">Within limit — any credit approver can approve.</div>
                )}
              </>
            )}
          </div>
          {error && <div className="adk-banner adk-banner--bad">{error}</div>}
        </div>
        <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={saving || Boolean(amountError) || Boolean(dateError) || !note.trim()}
            onClick={() => void submit()}
          >
            {saving ? 'Sending…' : 'Send for approval'}
          </button>
        </div>
      </div>
    </div>
    </Portal>
  )
}
