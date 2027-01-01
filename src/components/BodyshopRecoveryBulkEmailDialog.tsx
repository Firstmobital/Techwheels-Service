import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchRecoveryBulkStatus,
  listRecoveryReplies,
  previewRecoveryBulk,
  queueRecoveryBulk,
  replyIsOpen,
  stopRecoveryBulk,
  type RecoveryBulkRow,
  type RecoveryBulkStatus,
  type RecoveryReply,
} from '../lib/api/bodyshopRecoveryEmail'
import { RecoveryReplyList } from './BodyshopRecoveryReplies'

const CHOICES = [30, 45] as const

const inr = (v: number) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.')

type Props = {
  /** Open insurance cases under the page's branch, insurer and search filters. */
  cardIds: number[]
  filtered: boolean
  startTab?: 'send' | 'replies'
  /** Show the replies of these cases first. */
  only?: { label: string; cardIds: number[] }
  onClose: () => void
}

export function BodyshopRecoveryBulkEmailDialog({ cardIds, filtered, startTab = 'send', only, onClose }: Props) {
  const [tab, setTab] = useState<'send' | 'replies'>(startTab)
  const [narrow, setNarrow] = useState(Boolean(only))
  const [above, setAbove] = useState<number | null>(null)
  const [preview, setPreview] = useState<{ above: number; rows: RecoveryBulkRow[] } | null>(null)
  const [status, setStatus] = useState<RecoveryBulkStatus | null>(null)
  const [replies, setReplies] = useState<RecoveryReply[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<{ ok: boolean; msg: string } | null>(null)

  const onlyIds = narrow ? only?.cardIds : undefined
  const refresh = useCallback(async () => {
    const [s, r] = await Promise.all([fetchRecoveryBulkStatus(), listRecoveryReplies(onlyIds)])
    setStatus(s)
    setReplies(r)
  }, [onlyIds])

  useEffect(() => {
    let live = true
    const load = () => refresh().catch((e) => live && setFlash({ ok: false, msg: message(e) }))
    void load()
    const timer = setInterval(() => void load(), 20_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [refresh])

  useEffect(() => {
    if (above == null) return
    let live = true
    previewRecoveryBulk(cardIds, above + 1)
      .then((rows) => live && setPreview({ above, rows }))
      .catch((e) => live && setFlash({ ok: false, msg: message(e) }))
    return () => {
      live = false
    }
  }, [above, cardIds])

  const { go, left, insurers, total, noSurveyor } = useMemo(() => {
    const rows = preview && preview.above === above ? preview.rows : []
    const goRows = rows.filter((r) => !r.skip)
    return {
      go: goRows,
      // cases that are simply younger were not asked for
      left: rows.filter((r) => r.skip && !r.skip.startsWith('Only ')),
      insurers: new Set(goRows.map((r) => r.insurance_company)).size,
      total: goRows.reduce((n, r) => n + Number(r.outstanding), 0),
      noSurveyor: goRows.filter((r) => r.cc_emails.length === 0).length,
    }
  }, [preview, above])
  const loadingPreview = above != null && preview?.above !== above
  const open = (replies ?? []).filter(replyIsOpen).length

  async function run(action: () => Promise<string>) {
    setBusy(true)
    setFlash(null)
    try {
      setFlash({ ok: true, msg: await action() })
      await refresh()
    } catch (e) {
      setFlash({ ok: false, msg: message(e) })
    } finally {
      setBusy(false)
    }
  }

  const send = () =>
    run(async () => {
      const { queued } = await queueRecoveryBulk(go.map((r) => r.repair_card_id), (above ?? 30) + 1)
      setAbove(null)
      setPreview(null)
      return `${queued} emails are being sent, one for each case. You can close this window.`
    })

  return (
    <div className="modal-back" role="presentation" onClick={() => !busy && onClose()}>
      <div className="modal modal--xl" role="dialog" aria-modal="true" aria-label="Email insurance companies" onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">
          <h3>Email insurance companies</h3>
          <button type="button" className="modal__x" onClick={() => !busy && onClose()} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal__body brx-recov-email">
          <div className="brx-recov-email__tabs">
            <button type="button" className={`btn btn--sm ${tab === 'send' ? 'btn--primary' : ''}`} onClick={() => setTab('send')}>
              Send
            </button>
            <button type="button" className={`btn btn--sm ${tab === 'replies' ? 'btn--primary' : ''}`} onClick={() => setTab('replies')}>
              Replies{open ? ` (${open} to check)` : ''}
            </button>
          </div>
          {flash ? <p className={flash.ok ? 'brx-settle-banner' : 'brx-settle-banner is-error'}>{flash.msg}</p> : null}

          {tab === 'send' ? (
            <>
              {status && status.waiting > 0 ? (
                <div className="brx-settle-banner brx-recov-bulk__progress">
                  <span>
                    {status.waiting} waiting to be sent · {status.sent} sent in the last 24 hours
                    {status.left_today === 0 ? ' · Daily limit reached, the rest goes tomorrow' : ''}
                  </span>
                  <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void run(async () => `Stopped. ${await stopRecoveryBulk()} emails were not sent.`)}>
                    Stop sending
                  </button>
                </div>
              ) : null}

              <p className="brx-recov-bulk__ask">Send the email for payments due above:</p>
              <div className="brx-recov-bulk__choices">
                {CHOICES.map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`btn ${above === d ? 'btn--primary' : ''}`}
                    aria-pressed={above === d}
                    disabled={busy}
                    onClick={() => {
                      setFlash(null)
                      setAbove(d)
                    }}
                  >
                    Above {d} days
                  </button>
                ))}
              </div>
              {filtered ? <p className="brx-recov-email__hint">Only cases under the branch, insurer and search filters of the page are included.</p> : null}

              {loadingPreview && !flash ? <p className="brx-settle-status">Checking the cases…</p> : null}
              {above != null && !loadingPreview ? (
                <>
                  <p>
                    <strong>{go.length} separate emails</strong> to {insurers} insurance companies · {inr(total)} outstanding
                    {noSurveyor ? ` · ${noSurveyor} without a surveyor email (these go to the insurer only)` : ''}
                  </p>
                  {go.length ? <CaseTable rows={go} /> : null}
                  {left.length ? (
                    <details className="brx-recov-email__preview">
                      <summary>{left.length} cases are left out</summary>
                      <CaseTable rows={left} skipped />
                    </details>
                  ) : null}
                </>
              ) : null}

              {status?.problems.length ? (
                <details className="brx-recov-email__preview">
                  <summary>{status.problems.length} not sent in the last 3 days</summary>
                  <ul className="brx-recov-email__hist-list">
                    {status.problems.map((p, i) => (
                      <li key={`${p.repair_card_id}-${i}`}>
                        <strong>{p.job_card_no ?? p.repair_card_id}</strong> · {p.note ?? p.status}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          ) : !replies ? (
            <p className="brx-settle-status">Loading replies…</p>
          ) : replies.length === 0 ? (
            <p className="brx-settle-status">No replies yet. New replies appear here a few minutes after they arrive.</p>
          ) : (
            <>
              {narrow && only ? (
                <p>
                  <strong>{only.label}</strong> · {replies.length} replies ·{' '}
                  <button type="button" className="brx-recov-ageing__link" onClick={() => setNarrow(false)}>
                    Show all companies
                  </button>
                </p>
              ) : null}
              <RecoveryReplyList rows={replies} onChanged={() => void refresh().catch((e) => setFlash({ ok: false, msg: message(e) }))} />
            </>
          )}
        </div>
        <div className="modal__foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Close
          </button>
          {tab === 'send' && above != null ? (
            <button type="button" className="btn btn--primary" disabled={busy || loadingPreview || go.length === 0} onClick={() => void send()}>
              {busy ? 'Please wait…' : `Send ${go.length} emails`}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function CaseTable({ rows, skipped = false }: { rows: RecoveryBulkRow[]; skipped?: boolean }) {
  return (
    <div className="acct-table-scroll brx-recov-bulk__table">
      <table className="brx-settle-table">
        <thead>
          <tr>
            <th>Insurance Company</th>
            <th>JC Number</th>
            <th>VRN</th>
            <th>Claim Number</th>
            <th>Outstanding</th>
            <th>Ageing</th>
            {skipped ? <th>Why</th> : <th>To</th>}
            {skipped ? null : <th>Surveyor (CC)</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.repair_card_id}>
              <td>{r.insurance_company ?? '—'}</td>
              <td>{r.job_card_no ?? '—'}</td>
              <td>{r.reg_number ?? '—'}</td>
              <td>{r.claim_number ?? '—'}</td>
              <td>{inr(r.outstanding)}</td>
              <td>{r.ageing_days == null ? '—' : `${r.ageing_days}d`}</td>
              {skipped ? <td>{r.skip}</td> : <td>{r.to_emails.join(', ')}</td>}
              {skipped ? null : <td>{r.cc_emails.join(', ') || (r.surveyor_name ? `${r.surveyor_name} (no email)` : '—')}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
