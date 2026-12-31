/** One insurer mail with its attachments, shown inside the app. */
import { useEffect, useState } from 'react'
import { getInboxMail, getInboxMailContent, getInboxMailFile, mailFileKind, type InboxMail, type MailContent, type MailFile } from '../../lib/api/paymentInbox'
import { inr } from './format'
import { day, errorText, when } from './inboxFormat'
import { DetailRows, Modal } from './InboxParts'

/** Gmail opens the inbox of the signed-in account unless it is told which account the mail is in. */
function gmailLink(mail: InboxMail): string | null {
  if (!mail.mail_url || !mail.mailbox) return mail.mail_url
  return `https://accounts.google.com/AccountChooser?${new URLSearchParams({ Email: mail.mailbox, continue: mail.mail_url })}`
}

function factLabel(key: string): string {
  const t = key
    .replace(/_(as_printed|as_labeled)/g, '')
    .replace(/_inr$/, '')
    .replace(/_/g, ' ')
    .replace(/\b(tds|gst|utr|do|acko|cmp)\b/g, (w) => w.toUpperCase())
  return t.charAt(0).toUpperCase() + t.slice(1)
}

function factValue(key: string, v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => factValue(key, x)).join(', ')
  if (typeof v === 'number') return /percent|rate|count|days/.test(key) ? String(v) : inr(v)
  if (typeof v === 'string') return /^\d{4}-\d\d-\d\d$/.test(v) ? day(v) : v
  return v == null ? '—' : JSON.stringify(v)
}

/** The mail is somebody else's HTML: no scripts, no forms, and nothing is loaded from the internet. */
function mailPage(html: string): string {
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'"
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font:14px/1.5 system-ui,sans-serif;margin:12px;overflow-wrap:anywhere}</style>${html}`
}

const viewer = { width: '100%', height: '60vh', border: '1px solid var(--border)', borderRadius: 8, background: '#fff' } as const

function MailFileView({ eventId, file }: { eventId: number; file: MailFile }) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const kind = mailFileKind(file)

  useEffect(() => {
    let live = true
    let made: string | null = null
    getInboxMailFile(eventId, file)
      .then((blob) => {
        if (!live) return
        made = URL.createObjectURL(blob)
        setUrl(made)
      })
      .catch((e) => live && setError(errorText(e)))
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [eventId, file])

  if (error) return <div className="brx-settle-banner is-error">{error}</div>
  if (!url) return <div className="brx-settle-status">Loading {file.name}…</div>
  return (
    <>
      {kind === 'pdf' && <iframe title={file.name} src={url} style={viewer} />}
      {kind === 'image' && <img alt={file.name} src={url} style={{ maxWidth: '100%' }} />}
      <a className="linkbtn linkbtn--sm" href={url} download={file.name}>
        Download {file.name}
      </a>
    </>
  )
}

/** The DO itself, when a mail has more than one PDF. */
function doPdf(files: MailFile[]): MailFile | null {
  const pdfs = files.filter((f) => mailFileKind(f) === 'pdf')
  return pdfs.find((f) => /delivery|liab|(^|[^a-z])do([^a-z]|$)/i.test(f.name)) ?? pdfs[0] ?? null
}

function FullMail({ eventId, openPdf }: { eventId: number; openPdf?: boolean }) {
  const [content, setContent] = useState<MailContent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<MailFile | null>(null)

  useEffect(() => {
    let live = true
    getInboxMailContent(eventId)
      .then((c) => {
        if (!live) return
        setContent(c)
        if (openPdf && c.ok) setOpen(doPdf(c.attachments))
      })
      .catch((e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [eventId, openPdf])

  if (error) return <div className="brx-settle-banner is-error">{error}</div>
  if (!content) return <div className="brx-settle-status">Reading the mail from Gmail…</div>
  if (!content.ok) return <div style={{ color: '#b45309', fontSize: 13 }}>The full mail cannot be shown: {content.message}</div>
  return (
    <>
      <div className="adk-chips-row" style={{ marginBottom: 8 }}>
        <button type="button" className={`adk-fchip ${open ? '' : 'is-active'}`} aria-pressed={!open} onClick={() => setOpen(null)}>
          Mail
        </button>
        {content.attachments.map((f) => (
          <button key={f.index} type="button" className={`adk-fchip ${open === f ? 'is-active' : ''}`} aria-pressed={open === f} onClick={() => setOpen(f)}>
            {f.name}
          </button>
        ))}
      </div>
      {openPdf && !doPdf(content.attachments) && <div style={{ color: '#b45309', fontSize: 13, marginBottom: 8 }}>This mail has no PDF. Read the DO in the mail’s text.</div>}
      {open ? (
        <MailFileView key={open.index} eventId={eventId} file={open} />
      ) : content.html ? (
        <iframe title="Mail" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={mailPage(content.html)} style={viewer} />
      ) : (
        <pre style={{ ...viewer, margin: 0, padding: 12, overflow: 'auto', whiteSpace: 'pre-wrap', font: 'inherit', fontSize: 13 }}>{content.text || 'This mail has no text.'}</pre>
      )}
    </>
  )
}

/** openPdf: show the DO's PDF first instead of the mail's text. */
export function MailModal({ eventId, openPdf, onClose }: { eventId: number; openPdf?: boolean; onClose: () => void }) {
  const [mail, setMail] = useState<InboxMail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    getInboxMail(eventId)
      .then((m) => live && setMail(m))
      .catch((e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [eventId])

  const link = mail && gmailLink(mail)
  return (
    <Modal
      title={mail?.subject || 'Mail'}
      busy={false}
      wide
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          {link && (
            <a className="btn btn--primary" href={link} target="_blank" rel="noreferrer">
              Open in Gmail
            </a>
          )}
        </>
      }
    >
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      {!mail && !error && <div className="brx-settle-status">Loading…</div>}
      {mail && (
        <>
          <DetailRows
            rows={[
              ['From', mail.sender],
              ['Received', when(mail.mail_at)],
              ['Insurer · claim · car', [mail.insurer, mail.claim_no, mail.vehicle].filter(Boolean).join(' · ')],
              ['Attachments', mail.attachments.map(String).join(', ')],
            ]}
          />
          <div style={{ marginTop: 12 }}>
            <FullMail eventId={eventId} openPdf={openPdf} />
          </div>
          <h4 style={{ margin: '16px 0 4px' }}>Read from the mail</h4>
          {Object.keys(mail.facts).length > 0 ? (
            <DetailRows rows={Object.entries(mail.facts).map(([k, v]) => [factLabel(k), factValue(k, v)])} />
          ) : (
            <div className="adk-muted">No figures were read from this mail.</div>
          )}
          {mail.notes.map((n) => (
            <p key={n} style={{ margin: '10px 0 0', fontSize: 13 }}>
              {n}
            </p>
          ))}
        </>
      )}
    </Modal>
  )
}
