import { useEffect, useState, type ReactNode } from 'react'
import Portal from '../accounts/Portal'
import { inr } from '../accounts/format'
import {
  BILL_FLAG_LABEL,
  BILL_STATUS_LABEL,
  VERIFY_LABEL,
  fetchInboxOptions,
  type BillStatus,
  type DeskBill,
  type DeskInboxPayment,
  type DeskReceipt,
  type VerifyState,
} from '../../lib/api/branchDesk'
import { errorText, fmtDay, fmtWhen } from './format'

const STATUS_CLASS: Record<BillStatus, string> = {
  awaiting: 'awaiting_payment',
  part_paid: 'part_paid',
  settled: 'settled',
  round_off: 'settled',
  excess: 'credit_requested',
  no_charge: 'no_charge',
  cancelled: 'no_charge',
}

const VERIFY_CLASS: Record<VerifyState, string> = {
  cash: 'no_charge',
  verified: 'settled',
  pending: 'awaiting_payment',
  bank_pending: 'awaiting_payment',
  mismatch: 'credit_rejected',
  used_elsewhere: 'credit_rejected',
  voided: 'no_charge',
}

export function BillStatusChip({ bill }: { bill: DeskBill }) {
  return (
    <>
      <span className={`adk-chip adk-chip--${STATUS_CLASS[bill.status]}`}>{BILL_STATUS_LABEL[bill.status]}</span>
      {bill.flag && <div className="adk-overdue bdk-note">{BILL_FLAG_LABEL[bill.flag]}</div>}
    </>
  )
}

const BILL_VERIFY_LABEL = { cash: 'Cash', verified: 'Verified', pending: 'To verify', mismatch: 'Check payment' } as const

export function BillVerifyChip({ bill }: { bill: DeskBill }) {
  if (!bill.verify) return <span className="adk-muted">—</span>
  return <span className={`adk-chip adk-chip--${VERIFY_CLASS[bill.verify]}`}>{BILL_VERIFY_LABEL[bill.verify]}</span>
}

export function ReceiptVerifyCell({ r }: { r: DeskReceipt }) {
  const days = r.days_waiting ?? 0
  // Same amount but still "mismatch" means the Inbox payment is closed (set aside there).
  const sameAmount = r.verify === 'mismatch' && r.payment_amount != null && Math.abs(r.payment_amount - r.amount) <= 1
  return (
    <>
      <span className={`adk-chip adk-chip--${VERIFY_CLASS[r.verify]}`}>{sameAmount ? 'Set aside in Payment Inbox' : VERIFY_LABEL[r.verify]}</span>
      {r.verify === 'mismatch' && !sameAmount && <div className="adk-overdue bdk-note">Payment Inbox shows {inr(r.payment_amount)}</div>}
      {r.verify === 'verified' && (
        <div className="adk-muted bdk-note">
          {r.verified_how === 'bank_statement' ? `${r.verified_by} · ${r.verify_note}` : r.verified_how === 'auto' ? 'Matched automatically' : `Matched by ${r.verified_by}`}
        </div>
      )}
      {days >= 2 && <div className="adk-overdue bdk-note">{days} days waiting</div>}
    </>
  )
}

export function Modal({ title, size = 'md', busy, onClose, children, foot }: { title: string; size?: 'sm' | 'md' | 'lg'; busy?: boolean; onClose: () => void; children: ReactNode; foot?: ReactNode }) {
  return (
    <Portal>
      <div className="modal-back" role="presentation" onClick={() => !busy && onClose()}>
        <div className={`modal modal--${size === 'lg' ? 'md bdk-modal-lg' : size}`} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
          <div className="modal__head">
            <h3>{title}</h3>
            <button type="button" className="modal__x" aria-label="Close" disabled={busy} onClick={onClose}>
              ×
            </button>
          </div>
          <div className="modal__body">{children}</div>
          {foot && <div className="modal__foot bdk-foot">{foot}</div>}
        </div>
      </div>
    </Portal>
  )
}

/** One written reason, then the action. */
export function ReasonModal({ title, text, label, placeholder, confirm, onConfirm, onClose }: {
  title: string; text: string; label: string; placeholder: string; confirm: string; onConfirm: (reason: string) => Promise<void>; onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm(reason.trim())
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      title={title}
      size="sm"
      busy={busy}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--primary" disabled={busy || !reason.trim()} onClick={() => void go()}>{busy ? 'Saving…' : confirm}</button>
        </>
      }
    >
      <p style={{ marginTop: 0 }}>{text}</p>
      <label className="brx-field">
        <span className="brx-field-label">{label}</span>
        <input className="inp" autoFocus value={reason} placeholder={placeholder} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
    </Modal>
  )
}

/** Payments from the Payment Inbox with the same amount, or found by ID / name / phone. */
export function InboxPicker({ branch, mode, amount, date, name, selectedId, onPick }: {
  branch: string; mode: 'upi' | 'card'; amount: number | null; date?: string | null; name?: string | null; selectedId?: string | null; onPick: (p: DeskInboxPayment) => void
}) {
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<DeskInboxPayment[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const q = search.trim()
  const ready = q ? q.length >= 4 : Boolean(amount && amount > 0)

  useEffect(() => {
    if (!ready) return
    let live = true
    const t = window.setTimeout(() => {
      fetchInboxOptions(branch, mode, { amount, date, name, search: q })
        .then((r) => { if (live) { setRows(r); setError(null) } })
        .catch((e) => { if (live) setError(errorText(e)) })
    }, 300)
    return () => { live = false; window.clearTimeout(t) }
  }, [branch, mode, amount, date, name, q, ready])

  return (
    <div className="bdk-picker">
      <div className="bdk-picker__head">
        <strong>Payment Inbox</strong>
        <input className="inp" value={search} aria-label="Search the Payment Inbox" placeholder="Search ID, name or phone (4+ characters)" onChange={(e) => setSearch(e.target.value)} />
      </div>
      {error ? <div className="adk-line__err">{error}</div>
        : !ready ? <div className="adk-muted">{q ? 'Type at least 4 characters.' : 'Enter the amount to see payments that match.'}</div>
        : !rows ? <div className="adk-muted">Looking…</div>
        : rows.length === 0 ? <div className="adk-muted">{q ? 'Nothing found.' : `No free ${mode === 'card' ? 'card' : 'UPI'} payment of this amount. Type the ID instead: it is verified when the payment arrives.`}</div>
        : rows.map((p) => (
          <button key={p.id} type="button" className={`bdk-pick ${selectedId === p.id ? 'is-active' : ''}`} aria-pressed={selectedId === p.id} onClick={() => onPick(p)}>
            <span><strong>{inr(p.amount)}</strong>{p.left != null && p.left < p.amount ? ` · ${inr(p.left)} left` : ''}</span>
            <span>{p.payer_name || p.masked_card || '—'}</span>
            <span className="adk-muted">{fmtWhen(p.received_at)}</span>
            <span className="adk-muted bdk-ref">{p.reference || '—'}{p.terminal_id ? ` · ${p.terminal_id}` : ''}</span>
          </button>
        ))}
    </div>
  )
}

export function ReceiptWho({ r }: { r: DeskReceipt }) {
  return (
    <>
      <div><strong>{r.reg_number || '—'}</strong> · {r.customer_name || '—'}</div>
      <div className="adk-muted">{r.invoice_number ? `Bill ${r.invoice_number}` : 'Bill awaited'} · {r.job_card_number || 'no JC'}</div>
      <div className="adk-muted">Received {fmtDay(r.received_date)} · {r.captured_by_name}</div>
    </>
  )
}
