/** The insurer's DO mail and PDF of a Bodyshop file, next to its DO amount, to see whether the DO was typed right (DBL-0343). */
import { useCallback, useEffect, useState } from 'react'
import './accountsDesk.css'
import { AUTODOC_BUCKET } from '../../lib/autodocStorage'
import { fileViewUrl } from '../../lib/api/bodyshopCarDetail'
import { getFileDoMail, linkDoMail, searchDoMails, unlinkDoMail, type DoMailCandidate, type FileDoMail } from '../../lib/api/paymentInbox'
import { inr } from './format'
import { errorText, when } from './inboxFormat'
import { MailModal } from './InboxMail'
import { Modal, PickList, Same } from './InboxParts'

const OK = '#166534'
const CHECK = '#b45309'
const WRONG = '#b91c1c'

/** What the mail says against the DO amount that is on the file. */
function Verdict({ info }: { info: FileDoMail }) {
  const { mail, do_amount: onFile, how } = info
  if (!mail) return null
  if (mail.amount == null) return <span style={{ color: CHECK }}>The amount could not be read from the mail. Open it to check.</span>
  return (
    <>
      <span style={{ color: onFile == null ? undefined : mail.same ? OK : WRONG }}>
        Mail says {inr(mail.amount)}
        {onFile == null ? '' : mail.same ? ' ✓ same' : `, the file has ${inr(onFile)}`}
      </span>
      {how === 'weak' && <span style={{ color: CHECK }}> · Only the car matches, check the claim no.</span>}
    </>
  )
}

function FindDoMail({ cardId, onLinked, onClose }: { cardId: number; onLinked: (i: FileDoMail) => void; onClose: () => void }) {
  const [picked, setPicked] = useState<DoMailCandidate | null>(null)
  const [mailId, setMailId] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fetcher = useCallback((q: string) => searchDoMails(cardId, q), [cardId])

  async function submit() {
    if (!picked) return
    setBusy(true)
    setError(null)
    try {
      onLinked(await linkDoMail(cardId, picked.event_id))
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <>
      <Modal
        title="Find the DO mail"
        busy={busy}
        wide
        onClose={onClose}
        foot={
          <>
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" disabled={busy || !picked} onClick={() => void submit()}>
              {busy ? 'Saving…' : 'This is the DO mail'}
            </button>
          </>
        }
      >
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        <div className="adk-muted" style={{ marginBottom: 8 }}>
          This only ties the mail to the file. The DO amount does not change.
        </div>
        <PickList
          fetcher={fetcher}
          initial={null}
          selected={picked}
          onSelect={setPicked}
          idOf={(m) => String(m.event_id)}
          label="Search DO mails"
          placeholder="Search car no., claim no., amount, insurer, subject"
          emptyText="No DO mail with this car no. or amount. Search above."
        >
          {(m) => (
            <>
              <span style={{ flex: 1 }}>
                <div>
                  <strong>{m.vehicle || 'no car no.'}</strong> · {m.insurer || 'Insurer'} · {m.claim_no ? `claim ${m.claim_no}` : 'no claim no.'}
                </div>
                <div className="adk-muted">
                  {when(m.mail_at)} · {m.subject || 'no subject'}
                </div>
                {m.other_file && <div style={{ color: CHECK, fontSize: 12 }}>Matched to {m.other_file} now</div>}
                <Same reasons={m.reasons} />
              </span>
              <span style={{ textAlign: 'right', fontSize: 12.5 }}>
                <div>{inr(m.amount)}</div>
                <button
                  type="button"
                  className="linkbtn linkbtn--sm"
                  onClick={(e) => {
                    e.preventDefault()
                    setMailId(m.event_id)
                  }}
                >
                  Open
                </button>
              </span>
            </>
          )}
        </PickList>
      </Modal>
      {mailId != null && <MailModal eventId={mailId} onClose={() => setMailId(null)} />}
    </>
  )
}

/** Give it the file as key. onInfo: the TDS that the DO mail shows helps to explain a difference. */
export function DoMailLink({ cardId, doAmount, onInfo }: { cardId: number; doAmount?: number | null; onInfo?: (i: FileDoMail | null) => void }) {
  const [info, setInfo] = useState<FileDoMail | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<{ id: number; pdf: boolean } | null>(null)
  const [finding, setFinding] = useState(false)
  const [older, setOlder] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // doAmount is here so that the comparison is read again after the DO is changed.
  useEffect(() => {
    let live = true
    getFileDoMail(cardId)
      .then((i) => {
        if (!live) return
        setInfo(i)
        setFailed(false)
      })
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [cardId, doAmount])

  useEffect(() => onInfo?.(info), [info, onInfo])

  async function openCopy(path: string) {
    setError(null)
    const url = await fileViewUrl({ storage_bucket: AUTODOC_BUCKET, storage_path: path, drive_url: null })
    if (url) window.open(url, '_blank', 'noopener,noreferrer')
    else setError('The DO copy could not be opened.')
  }

  async function unlink() {
    setError(null)
    try {
      setInfo(await unlinkDoMail(cardId))
    } catch (e) {
      setError(errorText(e))
    }
  }

  // Somebody without Accounts access, or the database part is not there yet: the DO amount is shown as before.
  if (failed) return null
  if (!info) return <div className="adk-muted">Looking for the DO mail…</div>
  const { mail } = info
  const button = (text: string, onClick: () => void) => (
    <button key={text} type="button" className="linkbtn linkbtn--sm" onClick={onClick}>
      {text}
    </button>
  )

  return (
    <div style={{ fontSize: 12.5, display: 'grid', gap: 2 }}>
      {mail ? <Verdict info={info} /> : <span style={{ color: CHECK }}>No DO mail found for this file</span>}
      <span style={{ display: 'inline-flex', gap: 10, flexWrap: 'wrap', justifyContent: 'inherit' }}>
        {mail && button('DO mail', () => setOpen({ id: mail.event_id, pdf: false }))}
        {mail && button('DO PDF', () => setOpen({ id: mail.event_id, pdf: true }))}
        {info.copy_path && button('Uploaded DO copy', () => void openCopy(info.copy_path as string))}
        {mail && mail.older.length > 0 && button(older ? 'Hide other DO mails' : `Other DO mails (${mail.older.length})`, () => setOlder((v) => !v))}
        {info.can_modify && button(mail ? 'Other mail' : 'Find the mail', () => setFinding(true))}
        {info.can_modify && info.how === 'linked' && button('Remove link', () => void unlink())}
      </span>
      {older &&
        mail?.older.map((m) => (
          <button key={m.event_id} type="button" className="linkbtn linkbtn--sm" style={{ textAlign: 'inherit' }} onClick={() => setOpen({ id: m.event_id, pdf: false })}>
            {when(m.mail_at)} · {m.amount == null ? 'no amount' : inr(m.amount)}
          </button>
        ))}
      {error && <span style={{ color: WRONG }}>{error}</span>}
      {open && <MailModal eventId={open.id} openPdf={open.pdf} onClose={() => setOpen(null)} />}
      {finding && <FindDoMail cardId={cardId} onLinked={setInfo} onClose={() => setFinding(false)} />}
    </div>
  )
}
