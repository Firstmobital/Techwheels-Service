import { useCallback, useEffect, useState } from 'react'
import {
  RECOVERY_REPLY_LABELS,
  answerRecoveryReply,
  listRecoveryReplies,
  markRecoveryReplyHandled,
  type RecoveryReply,
} from '../lib/api/bodyshopRecoveryEmail'

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.')
const fmtDateTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
    : '—'

/** Mails from the insurer about our payment reminders: the first lines of each, and a box to answer. */
export function RecoveryReplyList({ rows, onChanged }: { rows: RecoveryReply[]; onChanged: () => void }) {
  return (
    <ul className="brx-recov-email__hist-list">
      {rows.map((r) => (
        <ReplyItem key={r.id} r={r} onChanged={onChanged} />
      ))}
    </ul>
  )
}

function ReplyItem({ r, onChanged }: { r: RecoveryReply; onChanged: () => void }) {
  const [full, setFull] = useState(false)
  const [writing, setWriting] = useState(false)
  const [text, setText] = useState('')
  const [attachInvoice, setAttachInvoice] = useState(false)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<{ ok: boolean; msg: string } | null>(null)
  const open = Boolean(r.attention && !r.handled_at)
  const lines = (r.excerpt ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
  const long = lines.length > 5 || lines.join(' ').length > 450

  async function send() {
    setBusy(true)
    setFlash(null)
    const res = await answerRecoveryReply({ replyId: r.id, cardId: r.repair_card_id, text, attachInvoice })
    setBusy(false)
    if (!res.ok) return setFlash({ ok: false, msg: res.error })
    setFlash({ ok: true, msg: res.warning ?? 'Reply sent.' })
    setWriting(false)
    setText('')
    onChanged()
  }

  async function done() {
    setBusy(true)
    try {
      await markRecoveryReplyHandled(r.id)
      onChanged()
    } catch (e) {
      setFlash({ ok: false, msg: message(e) })
    }
    setBusy(false)
  }

  return (
    <li>
      <div>
        <strong>{r.status === 'waiting' ? 'Being read' : r.outcome ? RECOVERY_REPLY_LABELS[r.outcome] : 'Not read'}</strong> · {r.job_card_no ?? '—'} ·{' '}
        {r.reg_number ?? '—'}
      </div>
      <div className="brx-recov-email__hist-subj">
        Mail from {r.from_name ? `${r.from_name} (${r.from_address})` : r.from_address} · {fmtDateTime(r.received_at)}
      </div>
      <div className={`brx-recov-reply__text${full ? '' : ' is-short'}`}>{lines.length ? lines.join('\n') : r.subject}</div>
      {long ? (
        <button type="button" className="brx-recov-ageing__link" onClick={() => setFull((v) => !v)}>
          {full ? 'Show less' : 'Show full message'}
        </button>
      ) : null}
      {r.summary ? <div className="brx-recov-email__hint">In short: {r.summary}</div> : null}
      {r.needs.length ? <div>Asks for: {r.needs.join('; ')}</div> : null}
      {r.in_payment_inbox ? <div className="brx-recov-email__hint">Payment details added to Accounts › Payment Inbox</div> : null}
      {open ? <div className="brx-settle-banner is-error">{r.attention}</div> : null}
      {r.answered_at ? <div className="brx-recov-email__hint">We replied on {fmtDateTime(r.answered_at)}</div> : null}
      {flash ? <div className={flash.ok ? 'brx-settle-banner' : 'brx-settle-banner is-error'}>{flash.msg}</div> : null}
      {writing ? (
        <div className="brx-recov-reply__write">
          <span className="brx-recov-email__hint">
            To: {r.from_address}
            {r.reply_cc.length ? ` · CC: ${r.reply_cc.join(', ')}` : ''}
          </span>
          <textarea className="inp" rows={5} value={text} disabled={busy} autoFocus aria-label="Your reply" placeholder="Write your reply" onChange={(e) => setText(e.target.value)} />
          {r.has_invoice ? (
            <label className="brx-recov-email__check">
              <input type="checkbox" checked={attachInvoice} disabled={busy} onChange={(e) => setAttachInvoice(e.target.checked)} /> Attach invoice copy
            </label>
          ) : null}
          <div className="brx-recov-reply__acts">
            <button type="button" className="btn btn--sm btn--primary" disabled={busy || !text.trim()} onClick={() => void send()}>
              {busy ? 'Sending…' : 'Send reply'}
            </button>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => setWriting(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="brx-recov-reply__acts">
          {r.can_reply ? (
            <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => setWriting(true)}>
              Reply
            </button>
          ) : null}
          {open ? (
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void done()}>
              Mark as done
            </button>
          ) : null}
          {r.mail_url ? (
            <a className="btn btn--sm" href={r.mail_url} target="_blank" rel="noreferrer">
              Open in Gmail
            </a>
          ) : null}
        </div>
      )}
    </li>
  )
}

/** The mails of one case, for its car page. Shows nothing without mails, or to people who may not handle recovery. */
export function CaseRecoveryReplies({ cardId, className }: { cardId: number; className?: string }) {
  const [rows, setRows] = useState<RecoveryReply[]>([])
  const load = useCallback(() => {
    listRecoveryReplies([cardId]).then(setRows).catch(() => setRows([]))
  }, [cardId])
  useEffect(load, [load])
  const own = rows.filter((r) => r.repair_card_id === cardId)
  if (!own.length) return null
  return (
    <section className={className}>
      <h2>Mail from the insurance company</h2>
      <RecoveryReplyList rows={own} onChanged={load} />
    </section>
  )
}
