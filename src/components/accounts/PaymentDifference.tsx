/** What to do with the part of an insurer payment that does not fit the DO (DBL-0344): this file, other files, or on hold. */
import { useCallback, useEffect, useState } from 'react'
import { disbursementCandidates, getInboxFileDetail, postHeldAmount, type DisbursementRow, type InboxFile, type InboxFileDetail } from '../../lib/api/paymentInbox'
import { inr } from './format'
import { errorText } from './inboxFormat'
import { FilePicker, Modal } from './InboxParts'
import { cents, partAmount, partWarning, toHold, type Where } from '../../lib/paymentDifference'

const CHECK = '#b45309'
const WRONG = '#b91c1c'

export interface Part {
  key: number
  file: InboxFile | null
  amount: string
  detail: InboxFileDetail | null
}

export interface Plan {
  where: Where | null
  parts: Part[]
  reason: string
}

const newPart = (key: number, amount = 0): Part => ({ key, file: null, amount: amount > 0 ? String(amount) : '', detail: null })
/** The app closes a car at step 9 by itself once the insurer and the customer have paid in full. */
const mayDeliver = (d: InboxFileDetail, amount: number) => d.step === 9 && !d.delivered_at && amount >= (d.insurance_due ?? 0) - 1
const DELIVERS = 'This car is at step 9. If the customer has paid in full, this also marks it Delivered, and Undo does not reopen it.'
const name = (f: InboxFile) => f.reg_number || f.job_card_no || 'the file'

function PartEditor({
  part,
  eventId,
  ownFileId,
  utr,
  onChange,
  onRemove,
}: {
  part: Part
  eventId: number
  ownFileId: number | null
  utr: string
  onChange: (change: (p: Part) => Part) => void
  onRemove?: () => void
}) {
  const [picking, setPicking] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const fetcher = useCallback((q: string) => disbursementCandidates(eventId, q).then((files) => files.filter((f) => f.id !== ownFileId)), [eventId, ownFileId])
  const warning = part.detail && partAmount(part) > 0 ? partWarning(part.detail, partAmount(part), utr, inr) : null

  function pick(file: InboxFile) {
    setPicking(false)
    setError(null)
    onChange((p) => ({ ...p, file, detail: null }))
    getInboxFileDetail(file.id)
      .then((detail) => onChange((p) => (p.file?.id === detail.id ? { ...p, detail } : p)))
      .catch((e) => setError(errorText(e)))
  }

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 8 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong style={{ flex: 1 }}>{part.file ? `${name(part.file)} · ${part.file.customer_name || '—'}` : 'Choose the file'}</strong>
        <input
          className="inp"
          style={{ width: 140 }}
          type="number"
          min="0"
          step="0.01"
          aria-label="Amount for this file (₹)"
          placeholder="Amount (₹)"
          value={part.amount}
          onChange={(e) => {
            const amount = e.target.value
            onChange((p) => ({ ...p, amount }))
          }}
        />
        {part.file && (
          <button type="button" className="linkbtn linkbtn--sm" onClick={() => setPicking((v) => !v)}>
            {picking ? 'Hide files' : 'Other file'}
          </button>
        )}
        {onRemove && (
          <button type="button" className="linkbtn linkbtn--sm" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      {part.detail && (
        <div className="adk-muted">
          DO {inr(part.detail.do_amount)} · insurer still owes {inr(part.detail.insurance_due)}
          {part.detail.delivered_at ? ' · delivered' : ''}
        </div>
      )}
      {warning && <div style={{ color: warning.block ? WRONG : CHECK, fontSize: 12.5 }}>{warning.text}</div>}
      {part.detail && partAmount(part) > 0 && mayDeliver(part.detail, partAmount(part)) && <div style={{ color: CHECK, fontSize: 12.5 }}>{DELIVERS}</div>}
      {error && <div style={{ color: WRONG, fontSize: 12.5 }}>{error}</div>}
      {picking && (
        <div style={{ marginTop: 8 }}>
          <FilePicker fetcher={fetcher} initial={null} selected={part.file} onSelect={pick} />
        </div>
      )}
    </div>
  )
}

/** amount: the difference. mustChoose: it cannot simply stay open, because the file would get more than its DO. */
export function DifferenceChoice({
  row,
  file,
  amount,
  mustChoose,
  tdsInDo,
  utr,
  plan,
  onChange,
}: {
  row: DisbursementRow
  file: InboxFileDetail
  amount: number
  mustChoose: boolean
  /** The TDS in the DO mail that is as large as the difference. */
  tdsInDo: number | undefined
  utr: string
  plan: Plan
  onChange: (change: (p: Plan) => Plan) => void
}) {
  const hold = toHold(amount, plan.parts.map(partAmount))
  const option = (where: Where, label: string, help: string) => (
    <label style={{ display: 'flex', gap: 8, padding: '5px 0', cursor: 'pointer', alignItems: 'flex-start' }}>
      <input
        type="radio"
        name="payment-difference"
        style={{ marginTop: 3 }}
        checked={plan.where === where}
        onChange={() => onChange((p) => ({ ...p, where, parts: where === 'other' && p.parts.length === 0 ? [newPart(1, amount)] : p.parts }))}
      />
      <span>
        {label}
        <div className="adk-muted">{help}</div>
      </span>
    </label>
  )

  return (
    <section style={{ marginTop: 12, padding: 12, border: '1px solid #f59e0b', borderRadius: 8 }}>
      <h4 style={{ margin: 0 }}>Difference of {inr(amount)}</h4>
      <div className="adk-muted" style={{ marginBottom: 4 }}>
        {mustChoose ? `This payment is ${inr(amount)} more than what the insurer owes on ${name(file)}.` : `${inr(amount)} of this payment is not on any file yet.`} The DO amount and the customer’s share do not change.
      </div>
      {tdsInDo != null && (
        <div style={{ color: '#166534', fontSize: 12.5 }}>The DO mail shows a TDS of {inr(tdsInDo)}. The DO was given after taking it off, so this money looks like it belongs to this file.</div>
      )}
      {option('this', `Post it on ${name(file)} too`, amount > (file.insurance_due ?? 0) + 1 ? 'The file then has more insurer money than its DO.' : 'The insurer still owes this much there.')}
      {option('other', 'Post it on another file', 'Choose the file and the amount. You can add more than one.')}
      {option('hold', 'Not known yet, keep it on hold', 'It is on no file and stays in the list under “On hold”.')}
      {!mustChoose && option('open', 'Leave it for now', 'Only the amounts above are posted.')}

      {plan.where === 'other' && (
        <>
          {plan.parts.map((p) => (
            <PartEditor
              key={p.key}
              part={p}
              eventId={row.event_id}
              ownFileId={file.id}
              utr={utr}
              onChange={(change) => onChange((q) => ({ ...q, parts: q.parts.map((x) => (x.key === p.key ? change(x) : x)) }))}
              onRemove={plan.parts.length > 1 ? () => onChange((q) => ({ ...q, parts: q.parts.filter((x) => x.key !== p.key) })) : undefined}
            />
          ))}
          <button type="button" className="linkbtn linkbtn--sm" style={{ marginTop: 8 }} onClick={() => onChange((q) => ({ ...q, parts: [...q.parts, newPart(Math.max(0, ...q.parts.map((x) => x.key)) + 1, hold)] }))}>
            Add another file
          </button>
          {hold > 0 && <div style={{ color: CHECK, fontSize: 12.5 }}>{inr(hold)} is not on a file yet and goes on hold.</div>}
        </>
      )}
      {plan.where != null && plan.where !== 'open' && (
        <label className="brx-field" style={{ marginTop: 10 }}>
          <span className="brx-field-label">Reason (required)</span>
          <textarea className="inp" rows={2} value={plan.reason} onChange={(e) => {
              const reason = e.target.value
              onChange((p) => ({ ...p, reason }))
            }} />
        </label>
      )}
    </section>
  )
}

/** Puts an amount that is on hold on a file. */
export function PostHeldModal({ row, onDone, onClose, flash }: { row: DisbursementRow; onDone: () => void; onClose: () => void; flash: (msg: string, ok?: boolean) => void }) {
  const held = row.held_amount ?? 0
  const [file, setFile] = useState<InboxFile | null>(null)
  const [detail, setDetail] = useState<InboxFileDetail | null>(null)
  const [amount, setAmount] = useState(String(held))
  const [reason, setReason] = useState('')
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fetcher = useCallback((q: string) => disbursementCandidates(row.event_id, q), [row.event_id])
  const fileId = file?.id ?? null

  useEffect(() => {
    if (fileId == null) return
    let live = true
    getInboxFileDetail(fileId)
      .then((d) => live && setDetail(d))
      .catch((e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [fileId])

  const d = detail && detail.id === fileId ? detail : null
  const value = cents(Number(amount) || 0)
  const warning = d && value > 0 ? partWarning(d, value, row.utr ?? '', inr, d.id === row.card?.id) : null
  const ready = d != null && row.held_action_id != null && value > 0 && value <= held && Boolean(reason.trim()) && !warning?.block && (!warning || sure)

  async function submit() {
    if (!d || row.held_action_id == null) return
    setBusy(true)
    setError(null)
    try {
      await postHeldAmount(row.held_action_id, d.id, value, reason.trim(), sure)
      flash(`${inr(value)} posted on ${name(d)}`)
      onDone()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`On hold: ${inr(held)}`}
      busy={busy}
      wide
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" disabled={busy || !ready} onClick={() => void submit()}>
            {busy ? 'Saving…' : `Post ${inr(value)}`}
          </button>
        </>
      }
    >
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      <div className="adk-muted" style={{ marginBottom: 8 }}>
        From the payment of {inr(row.net_amount ?? row.gst_amount)} for {row.card?.reg_number || row.vehicle || 'the car'} · UTR {row.utr || '—'}
        {row.held_note ? ` · ${row.held_note}` : ''}
      </div>
      <FilePicker
        fetcher={fetcher}
        initial={row.card}
        selected={file}
        onSelect={(f) => {
          setFile(f)
          setSure(false)
          setError(null)
        }}
      />
      {d && (
        <div className="adk-muted">
          {name(d)}: DO {inr(d.do_amount)} · insurer still owes {inr(d.insurance_due)}
        </div>
      )}
      <label className="brx-field" style={{ maxWidth: 220 }}>
        <span className="brx-field-label">Amount (₹)</span>
        <input
          className="inp"
          type="number"
          min="0"
          max={held}
          step="0.01"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value)
            setSure(false)
          }}
        />
      </label>
      {value > 0 && value < held && <div className="adk-muted">{inr(cents(held - value))} stays on hold.</div>}
      {warning && <div style={{ color: warning.block ? WRONG : CHECK, fontSize: 12.5 }}>{warning.text}</div>}
      {d && value > 0 && mayDeliver(d, value) && <div style={{ color: CHECK, fontSize: 12.5 }}>{DELIVERS}</div>}
      {warning && !warning.block && <Sure checked={sure} onChange={setSure} />}
      <label className="brx-field" style={{ marginTop: 8 }}>
        <span className="brx-field-label">Reason (required)</span>
        <textarea className="inp" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
    </Modal>
  )
}

export function Sure({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', color: CHECK }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      I checked this. Post it anyway.
    </label>
  )
}
