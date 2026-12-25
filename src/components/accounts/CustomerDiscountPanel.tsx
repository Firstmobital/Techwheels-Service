import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  activeCustomerDiscountTotal,
  applyCustomerDiscount,
  listCustomerDiscounts,
  reverseCustomerDiscount,
  type CustomerDiscountRow,
  type CustomerDiscountSource,
} from '../../lib/api/accountsCustomerDiscount'
import { inr } from './format'

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

let idempotencySeq = 0
function newIdempotencyKey(): string {
  idempotencySeq += 1
  return `cd-${Date.now()}-${idempotencySeq}-${Math.random().toString(36).slice(2, 10)}`
}

export default function CustomerDiscountPanel({
  source,
  sourceId,
  originalPayable,
  received,
  roundOff = 0,
  discountFromStatus = 0,
  remaining,
  paymentStatusLabel,
  canModify,
  onUpdated,
  flash,
}: {
  source: CustomerDiscountSource
  sourceId: number
  originalPayable: number | null
  received: number
  roundOff?: number
  discountFromStatus?: number
  remaining: number | null
  paymentStatusLabel: string
  canModify: boolean
  onUpdated: () => void
  flash: (msg: string, ok?: boolean) => void
}) {
  const [rows, setRows] = useState<CustomerDiscountRow[]>([])
  const [loading, setLoading] = useState(true)
  const [amount, setAmount] = useState('')
  const [approvedBy, setApprovedBy] = useState('')
  const [remark, setRemark] = useState('')
  const [saving, setSaving] = useState(false)
  const [reverseTarget, setReverseTarget] = useState<CustomerDiscountRow | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [reversing, setReversing] = useState(false)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      setRows(await listCustomerDiscounts(source, sourceId))
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not load discounts', false)
    } finally {
      setLoading(false)
    }
  }, [source, sourceId, flash])

  useEffect(() => {
    void reload()
  }, [reload])

  const discountTotal = useMemo(() => {
    const live = activeCustomerDiscountTotal(rows)
    return live > 0 ? live : Number(discountFromStatus ?? 0)
  }, [rows, discountFromStatus])

  async function saveDiscount() {
    const amt = Number(amount)
    if (!(amt > 0)) {
      flash('Enter a discount amount greater than ₹0', false)
      return
    }
    if (!approvedBy.trim()) {
      flash('Discount approved by is required', false)
      return
    }
    if (remark.trim().length < 3) {
      flash('Remark / reason is required (min 3 characters)', false)
      return
    }
    if (remaining != null && amt > remaining + 0.001) {
      flash(`Discount cannot exceed outstanding ${inr(remaining)}`, false)
      return
    }
    setSaving(true)
    try {
      const key = newIdempotencyKey()
      const res = await applyCustomerDiscount({
        source,
        sourceId,
        amount: amt,
        approvedByName: approvedBy.trim(),
        remark: remark.trim(),
        idempotencyKey: key,
      })
      if (res.duplicate) flash('Discount already saved (duplicate request ignored)')
      else flash('Customer discount saved')
      setAmount('')
      setRemark('')
      await reload()
      onUpdated()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not save discount', false)
    } finally {
      setSaving(false)
    }
  }

  async function confirmReverse() {
    if (!reverseTarget || reverseReason.trim().length < 3) return
    setReversing(true)
    try {
      await reverseCustomerDiscount(reverseTarget.id, reverseReason.trim())
      flash('Discount reversed')
      setReverseTarget(null)
      setReverseReason('')
      await reload()
      onUpdated()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not reverse discount', false)
    } finally {
      setReversing(false)
    }
  }

  const showForm = canModify && remaining != null && remaining > 0

  return (
    <div className="acct-modal-section" style={{ marginTop: 16 }}>
      <p className="acct-modal-kicker">Customer discount (non-cash)</p>
      <div className="adk-totals" style={{ marginBottom: 12 }}>
        <div>
          <span>Original customer payable</span>
          <strong>{inr(originalPayable)}</strong>
        </div>
        <div>
          <span>Actual payment received</span>
          <strong>{inr(received)}</strong>
        </div>
        <div>
          <span>Customer discount</span>
          <strong>{inr(discountTotal)}</strong>
        </div>
        {roundOff > 0 && (
          <div>
            <span>Round-off (non-cash)</span>
            <strong>{inr(roundOff)}</strong>
          </div>
        )}
        <div>
          <span>Remaining payable</span>
          <strong className={remaining != null && remaining <= 0 ? 'is-good' : 'is-warn'}>{inr(remaining)}</strong>
        </div>
        <div>
          <span>Customer payment status</span>
          <strong>{paymentStatusLabel}</strong>
        </div>
      </div>

      {showForm && (
        <div className="brx-form-grid-2" style={{ marginBottom: 12 }}>
          <label className="brx-field">
            <span className="brx-field-label">
              Customer Discount Amount (₹) <span style={{ color: '#ef4444' }}>*</span>
            </span>
            <input className="inp" type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label className="brx-field">
            <span className="brx-field-label">
              Discount Approved By <span style={{ color: '#ef4444' }}>*</span>
            </span>
            <input className="inp" value={approvedBy} onChange={(e) => setApprovedBy(e.target.value)} placeholder="Name of approver" />
          </label>
          <label className="brx-field brx-grid-full">
            <span className="brx-field-label">
              Remark / Reason <span style={{ color: '#ef4444' }}>*</span>
            </span>
            <input className="inp" value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="Why this discount was approved" />
          </label>
          <div className="brx-grid-full">
            <button type="button" className="btn btn--primary" disabled={saving} onClick={() => void saveDiscount()}>
              {saving ? 'Saving…' : 'Save Discount'}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="brx-settle-status">Loading discount history…</div>
      ) : rows.length > 0 ? (
        <table className="brx-settle-table" style={{ fontSize: 13 }}>
          <thead>
            <tr>
              <th>When</th>
              <th>Amount</th>
              <th>Approved by</th>
              <th>Remark</th>
              <th>Entered by</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.reversed_at ? 'is-reversed' : undefined}>
                <td>{fmtWhen(r.created_at)}</td>
                <td>{inr(r.amount)}</td>
                <td>{r.approved_by_name}</td>
                <td>{r.remark}</td>
                <td>{r.entered_by_name ?? '—'}{r.reversed_at ? ` · reversed ${fmtWhen(r.reversed_at)}` : ''}</td>
                <td>
                  {canModify && !r.reversed_at && (
                    <button type="button" className="linkbtn linkbtn--sm" onClick={() => setReverseTarget(r)}>
                      Reverse
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="brx-settle-status">No customer discount entries yet.</div>
      )}

      {reverseTarget && (
        <div className="modal-back" role="presentation" onClick={() => !reversing && setReverseTarget(null)}>
          <div className="modal modal--sm" role="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="modal__head">
              <h3>Reverse discount {inr(reverseTarget.amount)}</h3>
            </div>
            <div className="modal__body">
              <label className="brx-field">
                <span className="brx-field-label">Reason (required)</span>
                <input className="inp" value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} />
              </label>
            </div>
            <div className="modal__foot">
              <button type="button" className="btn" disabled={reversing} onClick={() => setReverseTarget(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={reversing || reverseReason.trim().length < 3}
                onClick={() => void confirmReverse()}
              >
                {reversing ? 'Reversing…' : 'Confirm reversal'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}