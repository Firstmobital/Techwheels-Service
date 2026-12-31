import { useState } from 'react'
import { decideCredit, revokeCredit, type CreditRequestRow } from '../../lib/api/accountsProcess'
import { inr } from './format'
import Portal from './Portal'

export type CreditDecisionKind = 'approve' | 'reject' | 'revoke'

const LABEL: Record<CreditDecisionKind, string> = { approve: 'Approve', reject: 'Reject', revoke: 'Revoke' }

/** Approve, reject or revoke one credit request. Used by Credit approvals and by the row on the Mechanical tab. */
export default function CreditDecisionModal({
  row,
  kind,
  flash,
  onClose,
  onSaved,
}: {
  row: CreditRequestRow
  kind: CreditDecisionKind
  flash: (msg: string, ok?: boolean) => void
  onClose: () => void
  onSaved: () => void
}) {
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const payBy = new Date(`${row.expected_date}T12:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })

  async function submit() {
    const text = note.trim()
    if (kind !== 'approve' && !text) return
    setSaving(true)
    try {
      if (kind === 'revoke') await revokeCredit(row.id, text)
      else await decideCredit(row.id, kind === 'approve', text || null)
      flash(
        kind === 'approve'
          ? `Credit approved for ${row.jc_number}. The gatepass can be issued now.`
          : kind === 'reject'
            ? 'Credit rejected. The SA has a task to follow up.'
            : 'Credit revoked',
      )
      onSaved()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Portal>
      <div className="modal-back" role="presentation" onClick={() => !saving && onClose()}>
        <div className="modal modal--sm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
          <div className="modal__head">
            <h3>
              {LABEL[kind]} credit · {row.jc_number}
            </h3>
            <button type="button" className="modal__x" aria-label="Close" disabled={saving} onClick={onClose}>
              ×
            </button>
          </div>
          <div className="modal__body">
            <p style={{ marginTop: 0 }}>
              {inr(row.amount)} for {row.owner_name || 'the customer'}, to be paid by {payBy}.
              {kind === 'approve' && ' The vehicle can then get a gatepass.'}
              {kind === 'reject' && ' The SA gets a high-priority task to collect payment.'}
              {kind === 'revoke' && ' The gatepass is blocked again until it is paid (an issued gatepass stays issued).'}
            </p>
            {kind !== 'revoke' && (
              <p className="adk-muted">
                Asked by {row.requested_by_name || '—'}: {row.note}
              </p>
            )}
            <label className="brx-field">
              <span className="brx-field-label">{kind === 'approve' ? 'Note (optional)' : 'Reason (required)'}</span>
              <textarea className="inp" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>
          <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" disabled={saving} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" disabled={saving || (kind !== 'approve' && !note.trim())} onClick={() => void submit()}>
              {saving ? 'Saving…' : LABEL[kind]}
            </button>
          </div>
        </div>
      </div>
    </Portal>
  )
}
