import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import './accountsDesk.css'
import {
  applyClearMatches,
  applyInboxDo,
  disbursementCandidates,
  dismissInboxDo,
  doCandidates,
  entryCandidates,
  getInboxFileDetail,
  getInboxMail,
  getInboxMailContent,
  getInboxMailFile,
  linkInboxPayment,
  listClearMatches,
  mailFileKind,
  listInboxDisbursements,
  listInboxDos,
  listInboxEntries,
  listInboxPayments,
  markInboxDisbursementOnFile,
  paymentCandidates,
  paymentEntries,
  postInboxDisbursement,
  setInboxPaymentIgnored,
  undoInboxDisbursement,
  undoInboxDo,
  unlinkInboxPayment,
  verifyInboxEntry,
  type ClearMatchFile,
  type DisbursementRow,
  type DisbursementState,
  type DoRow,
  type DoState,
  type EntryRow,
  type EntryState,
  type InboxEntry,
  type InboxFile,
  type InboxFileDetail,
  type InboxList,
  type InboxMail,
  type InboxMailFile,
  type InboxMailPayment,
  type InboxPayment,
  type MailContent,
  type MailFile,
  type PaymentRow,
  type PaymentState,
} from '../../lib/api/paymentInbox'
import { inr } from './format'
import Portal from './Portal'

const PAGE = 50
const REFRESH_MS = 60_000

type Flash = (msg: string, ok?: boolean) => void
type TabProps = { flash: Flash; reloadKey?: number }

function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}

function day(value: string | null | undefined): string {
  if (!value) return '—'
  const d = value.length === 10 ? new Date(`${value}T12:00:00+05:30`) : new Date(value)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')
const right = { textAlign: 'right' } as const

/** A searchable, paged list that refreshes itself while the screen is open. */
function useInboxList<R, S extends string>(
  fetcher: (search: string, page: number) => Promise<InboxList<R, S>>,
  reloadKey: number | undefined,
) {
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [page, setPage] = useState(0)
  const [data, setData] = useState<InboxList<R, S> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(0)

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebounced(search.trim())
      setPage(0)
    }, 300)
    return () => window.clearTimeout(t)
  }, [search])

  const load = useCallback(async () => {
    const mine = ++latest.current
    try {
      const next = await fetcher(debounced, page)
      if (mine !== latest.current) return
      setData(next)
      setError(null)
    } catch (e) {
      if (mine === latest.current) setError(errorText(e))
    }
  }, [fetcher, debounced, page])

  useEffect(() => {
    void load()
    const t = window.setInterval(() => {
      if (!document.hidden) void load()
    }, REFRESH_MS)
    return () => window.clearInterval(t)
  }, [load, reloadKey])

  return { data, error, load, search, setSearch, page, setPage }
}

function FilterChips<V extends string>({
  options,
  value,
  onChange,
  counts,
}: {
  options: { value: V; label: string }[]
  value: V
  onChange: (v: V) => void
  counts?: Partial<Record<string, number>>
}) {
  return (
    <>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} className={`adk-fchip ${value === o.value ? 'is-active' : ''}`} onClick={() => onChange(o.value)}>
          {o.label}
          {counts && o.value !== 'all' ? ` (${counts[o.value] ?? 0})` : ''}
        </button>
      ))}
    </>
  )
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input
      className="inp"
      style={{ maxWidth: 280, marginLeft: 'auto' }}
      placeholder={placeholder}
      aria-label={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

function Kpi({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="brx-recov-kpi is-static">
      <span className="brx-recov-kpi__l">{label}</span>
      <span className="brx-recov-kpi__v">{value}</span>
    </div>
  )
}

function ListPanel({
  error,
  loading,
  empty,
  emptyText,
  total,
  page,
  setPage,
  children,
}: {
  error: string | null
  loading: boolean
  empty: boolean
  emptyText: string
  total: number
  page: number
  setPage: (fn: (p: number) => number) => void
  children: ReactNode
}) {
  return (
    <div className="brx-panel acct-table-panel">
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      {loading ? (
        !error && <div className="brx-settle-status">Loading…</div>
      ) : empty ? (
        <div className="brx-settle-status">{emptyText}</div>
      ) : (
        <div className="acct-table-scroll">
          <table className="brx-settle-table">{children}</table>
        </div>
      )}
      {total > PAGE && (
        <div className="acct-pager" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '10px 4px' }}>
          <span className="cft__label">
            {page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total}
          </span>
          <button type="button" className="btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
            ‹ Prev
          </button>
          <button type="button" className="btn" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)}>
            Next ›
          </button>
        </div>
      )}
    </div>
  )
}

function FileCell({ file, children }: { file: InboxFile | null; children?: ReactNode }) {
  if (!file) return <span className="adk-muted">No file found{children}</span>
  return (
    <>
      <div>
        <strong>{file.reg_number || '—'}</strong> · {file.customer_name || '—'}
      </div>
      <div className="adk-muted">
        {file.kind === 'mechanical' ? 'Mechanical' : file.kind === 'branch_desk' ? 'Ajmer Road desk' : 'Bodyshop'} · {file.job_card_no || 'no JC'}
        {file.kind === 'bodyshop' && file.step ? ` · step ${file.step}` : ''}
      </div>
      {children}
    </>
  )
}

function MailCell({ at, dated = true, subject, count, onOpen }: { at: string; dated?: boolean; subject: string | null; count?: number; onOpen: () => void }) {
  return (
    <>
      {dated ? <div>{when(at)}</div> : <div title="The date of the mail itself was not saved. Open the mail to see it.">Added {day(at)}</div>}
      <div className="adk-muted" style={{ maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={subject ?? undefined}>
        {subject || '—'}
      </div>
      <button type="button" className="linkbtn linkbtn--sm" onClick={onOpen}>
        Open mail
      </button>
      {count != null && count > 1 && <span className="adk-muted"> {count} mails</span>}
    </>
  )
}

function Modal({
  title,
  busy,
  wide,
  onClose,
  children,
  foot,
}: {
  title: string
  busy: boolean
  wide?: boolean
  onClose: () => void
  children: ReactNode
  foot?: ReactNode
}) {
  return (
    <Portal>
      <div className="modal-back" role="presentation" onClick={() => !busy && onClose()}>
        <div className="modal" style={wide ? { width: 'min(760px, 96vw)', maxWidth: 760 } : undefined} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
          <div className="modal__head">
            <h3>{title}</h3>
            <button type="button" className="modal__x" aria-label="Close" disabled={busy} onClick={onClose}>
              ×
            </button>
          </div>
          <div className="modal__body">{children}</div>
          {foot && (
            <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              {foot}
            </div>
          )}
        </div>
      </div>
    </Portal>
  )
}

// ── One mail ────────────────────────────────────────────────────────────────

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

function DetailRows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <div>
      {rows.map(([label, value]) => (
        <div key={label} style={{ display: 'flex', gap: 12, justifyContent: 'space-between', padding: '5px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
          <span className="adk-muted">{label}</span>
          <span style={{ ...right, overflowWrap: 'anywhere' }}>{value || '—'}</span>
        </div>
      ))}
    </div>
  )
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

function FullMail({ eventId }: { eventId: number }) {
  const [content, setContent] = useState<MailContent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<MailFile | null>(null)

  useEffect(() => {
    let live = true
    getInboxMailContent(eventId)
      .then((c) => live && setContent(c))
      .catch((e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [eventId])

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

const FILE_NOTE: Record<InboxMailFile['status'], string> = {
  read: 'No payment was found in this file.',
  locked: 'This file has a password, so its payments could not be read.',
  unsupported: 'This kind of file cannot be read.',
  error: 'This file could not be read.',
}

/** Every payment found in the attached files. One statement often has many. */
function FilePayments({ files, payments }: { files: InboxMailFile[]; payments: InboxMailPayment[] }) {
  const unread = files.filter((f) => f.payments === 0)
  if (files.length === 0) return null
  return (
    <>
      <h4 style={{ margin: '16px 0 4px' }}>Payments in the attachments ({payments.length})</h4>
      {payments.length > 0 && (
        <div style={{ overflow: 'auto', maxHeight: '45vh' }}>
          <table className="brx-settle-table">
            <thead>
              <tr>
                <th>Claim · car</th>
                <th style={right}>Net paid</th>
                <th style={right}>GST · TDS</th>
                <th>UTR · date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p, i) => (
                <tr key={i}>
                  <td>
                    <div>{p.claim_no || 'no claim no.'}</div>
                    <div className="adk-muted">{[p.vehicle, p.invoice_no].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td style={right}>
                    <strong>{inr(p.net)}</strong>
                  </td>
                  <td style={right}>
                    <div>GST {inr(p.gst)}</div>
                    <div className="adk-muted">TDS {inr(p.tds)}</div>
                  </td>
                  <td>
                    <div>{p.utr || '—'}</div>
                    <div className="adk-muted">{day(p.paid_on)}</div>
                  </td>
                  <td>{p.state ? <strong style={{ color: DISBURSEMENT_BADGE[p.state].color }}>{DISBURSEMENT_BADGE[p.state].text}</strong> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {unread.map((f) => (
        <div key={f.name} style={{ marginTop: 6, fontSize: 13, color: f.status === 'read' ? undefined : '#b45309' }}>
          {f.name}: {FILE_NOTE[f.status]}
        </div>
      ))}
    </>
  )
}

function MailModal({ eventId, onClose }: { eventId: number; onClose: () => void }) {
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
            <FullMail eventId={eventId} />
          </div>
          <FilePayments files={mail.files ?? []} payments={mail.payments ?? []} />
          <h4 style={{ margin: '16px 0 4px' }}>{eventId < 0 ? 'This payment, read from the attachment' : 'Read from the mail'}</h4>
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

function ReasonModal({
  title,
  text,
  action,
  onSubmit,
  onClose,
}: {
  title: string
  text: string
  action: string
  onSubmit: (reason: string) => Promise<boolean>
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title={title}
      busy={busy}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || !reason.trim()}
            onClick={async () => {
              setBusy(true)
              if (await onSubmit(reason.trim())) onClose()
              else setBusy(false)
            }}
          >
            {busy ? 'Saving…' : action}
          </button>
        </>
      }
    >
      <p style={{ marginTop: 0 }}>{text}</p>
      <label className="brx-field">
        <span className="brx-field-label">Reason (required)</span>
        <textarea className="inp" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
    </Modal>
  )
}

/** Suggested rows first; typing searches every row. */
function PickList<T>({
  fetcher,
  initial,
  selected,
  onSelect,
  idOf,
  label,
  placeholder,
  emptyText,
  children,
}: {
  fetcher: (search: string) => Promise<T[]>
  initial: T | null
  selected: T | null
  onSelect: (row: T) => void
  idOf: (row: T) => string
  label: string
  placeholder: string
  emptyText: string
  children: (row: T) => ReactNode
}) {
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<T[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const t = window.setTimeout(
      () => {
        fetcher(search.trim())
          .then((f) => {
            if (!live) return
            setRows(f)
            setError(null)
          })
          .catch((e) => live && setError(errorText(e)))
      },
      search ? 300 : 0,
    )
    return () => {
      live = false
      window.clearTimeout(t)
    }
  }, [fetcher, search])

  const found = rows ?? []
  const list = !search && initial && !found.some((f) => idOf(f) === idOf(initial)) ? [initial, ...found] : found

  return (
    <div>
      <input className="inp" placeholder={placeholder} aria-label={label} value={search} onChange={(e) => setSearch(e.target.value)} />
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      <div style={{ maxHeight: 280, overflowY: 'auto', margin: '8px 0', border: '1px solid var(--border)', borderRadius: 8 }}>
        {rows == null && !error ? (
          <div className="brx-settle-status">Loading…</div>
        ) : list.length === 0 ? (
          <div className="brx-settle-status">{search ? 'Nothing found.' : emptyText}</div>
        ) : (
          list.map((f) => (
            <label key={idOf(f)} style={{ display: 'flex', gap: 10, padding: '8px 10px', cursor: 'pointer', borderBottom: '1px solid var(--border)', alignItems: 'flex-start' }}>
              <input type="radio" name="inbox-pick" style={{ marginTop: 4 }} checked={selected != null && idOf(f) === idOf(selected)} onChange={() => onSelect(f)} />
              {children(f)}
            </label>
          ))
        )}
      </div>
    </div>
  )
}

function Same({ reasons }: { reasons?: string[] }) {
  return reasons && reasons.length > 0 ? <span style={{ fontSize: 12, color: '#166534' }}>Same: {reasons.join(', ')}</span> : null
}

const fileKey = (f: InboxFile) => `${f.kind}-${f.id}`

function FilePicker(props: { fetcher: (search: string) => Promise<InboxFile[]>; initial: InboxFile | null; selected: InboxFile | null; onSelect: (f: InboxFile) => void }) {
  return (
    <PickList {...props} idOf={fileKey} label="Search files" placeholder="Search car no., job card, customer, phone, invoice" emptyText="No likely file. Search above.">
      {(f) => (
        <>
          <span style={{ flex: 1 }}>
            <FileCell file={f} />
            <Same reasons={f.reasons} />
          </span>
          <span style={{ ...right, fontSize: 12.5 }}>
            {f.invoice_amount != null && <div>Invoice {inr(f.invoice_amount)}</div>}
            {f.do_amount != null && <div>DO {inr(f.do_amount)}</div>}
            {f.due != null && <div>Customer due {inr(f.due)}</div>}
          </span>
        </>
      )}
    </PickList>
  )
}

const modeText = (mode: string | null | undefined) => ((mode ?? '').toLowerCase() === 'card' ? 'Card' : 'UPI')

function EntryPicker(props: { fetcher: (search: string) => Promise<InboxEntry[]>; initial: InboxEntry | null; selected: InboxEntry | null; onSelect: (e: InboxEntry) => void }) {
  return (
    <PickList
      {...props}
      idOf={(e) => `${e.kind}-${e.line_id}`}
      label="Search desk entries"
      placeholder="Search car no., job card, customer, phone, reference, amount"
      emptyText="No desk entry with this amount or phone. Search above."
    >
      {(e) => (
        <>
          <span style={{ flex: 1 }}>
            <FileCell file={e} />
            <Same reasons={e.reasons} />
          </span>
          <span style={{ ...right, fontSize: 12.5 }}>
            <strong>{inr(e.amount)}</strong>
            <div>
              {modeText(e.mode)} · {day(e.paid_on)}
            </div>
            <div className="adk-muted">{e.reference || 'no reference'}</div>
          </span>
        </>
      )}
    </PickList>
  )
}

const payerText = (p: InboxPayment) => p.payer_name || p.masked_card || p.payer_vpa || p.payer_phone || '—'

function PaymentPicker(props: { fetcher: (search: string) => Promise<InboxPayment[]>; initial: InboxPayment | null; selected: InboxPayment | null; onSelect: (p: InboxPayment) => void }) {
  return (
    <PickList
      {...props}
      idOf={(p) => p.id}
      label="Search payments"
      placeholder="Search reference, payer, phone, amount"
      emptyText="No unmatched payment with this amount or phone. Search above."
    >
      {(p) => (
        <>
          <span style={{ flex: 1 }}>
            <strong>{payerText(p)}</strong>
            <div className="adk-muted">{[p.payer_phone, p.reference].filter(Boolean).join(' · ')}</div>
            <Same reasons={p.reasons} />
          </span>
          <span style={{ ...right, fontSize: 12.5 }}>
            <strong>{inr(p.amount)}</strong>
            <div>
              {modeText(p.method)} · {when(p.received_at)}
            </div>
          </span>
        </>
      )}
    </PickList>
  )
}

// ── DO ──────────────────────────────────────────────────────────────────────

const DO_STATES: { value: DoState | 'all'; label: string }[] = [
  { value: 'to_apply', label: 'To apply' },
  { value: 'differs', label: 'Amount differs' },
  { value: 'no_file', label: 'No file' },
  { value: 'old', label: 'Old repairs' },
  { value: 'applied', label: 'Applied' },
  { value: 'dismissed', label: 'Not needed' },
  { value: 'all', label: 'All' },
]

const DO_EMPTY: Partial<Record<DoState | 'all', string>> = {
  to_apply: 'Every DO that matches a file is applied.',
  differs: 'No DO differs from its file.',
}

function matchNote(r: DoRow): { text: string; sure: boolean } {
  const s = r.match_score ?? 0
  if (s >= 90) return { text: 'Claim no. matches', sure: true }
  if (s >= 75) return { text: 'Car and insurer match', sure: true }
  if (s >= 50) return { text: 'Only the car matches, check', sure: false }
  return { text: 'Same car, other claim no., check', sure: false }
}

const plain = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

function Compare({ mail, file }: { mail: string | null | undefined; file: string | null | undefined }) {
  if (!mail || !file) return <>{file || '—'}</>
  const same = plain(mail) === plain(file)
  return (
    <>
      {file} <span style={{ color: same ? '#166534' : '#b91c1c', fontSize: 12 }}>{same ? '✓ same as mail' : `mail says ${mail}`}</span>
    </>
  )
}

function ApplyDoModal({ row, flash, onDone, onClose }: { row: DoRow; flash: Flash; onDone: () => void; onClose: () => void }) {
  const [file, setFile] = useState<InboxFile | null>(row.card)
  const [detail, setDetail] = useState<InboxFileDetail | null>(null)
  const [picking, setPicking] = useState(row.card == null)
  const [amount, setAmount] = useState(row.amount != null ? String(row.amount) : '')
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mailOpen, setMailOpen] = useState(false)
  const fetcher = useCallback((q: string) => doCandidates(row.do_key, q), [row.do_key])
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

  // Never show or confirm with the details of the file chosen before.
  const d = detail && detail.id === fileId ? detail : null
  const value = Number(amount)
  const old = d?.do_amount ?? null
  const changes = old != null && Math.abs(old - value) > 0.5
  const share = d?.invoice_amount != null && value > 0 ? d.invoice_amount - value : null
  const left = share != null && d ? share - d.customer_paid : null
  const delivers = d != null && d.step === 9 && !d.delivered_at && left != null && left <= 0

  async function submit() {
    if (!d) return
    setBusy(true)
    setError(null)
    try {
      await applyInboxDo(row, d.id, value, changes && replace)
      flash(`DO of ${inr(value)} applied to ${d.reg_number || d.job_card_no}`)
      onDone()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <>
      <Modal
        title={`Apply DO${d ? ` · ${d.reg_number || d.job_card_no}` : ''}`}
        busy={busy}
        wide
        onClose={onClose}
        foot={
          <>
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" disabled={busy || !d || !(value > 0) || (changes && !replace)} onClick={() => void submit()}>
              {busy ? 'Saving…' : value > 0 ? `Confirm and apply ${inr(value)}` : 'Confirm and apply'}
            </button>
          </>
        }
      >
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 10 }}>
          <div>
            <strong>{row.insurer || 'Insurer'}</strong> · claim {row.claim_no || '—'} · {row.vehicle || 'no car no.'}
            <div className="adk-muted">{row.mail_dated === false ? `Mail added here on ${day(row.mail_at)}, its own date was not saved` : `DO mail of ${when(row.mail_at)}`}</div>
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <button type="button" className="linkbtn linkbtn--sm" onClick={() => setMailOpen(true)}>
              Open mail
            </button>
            {file && (
              <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => setPicking((p) => !p)}>
                {picking ? 'Hide files' : 'Other file'}
              </button>
            )}
          </div>
        </div>
        {picking && row.card == null && row.vehicle && (
          <div className="brx-settle-status" style={{ textAlign: 'left', color: '#b45309' }}>
            {row.old_job
              ? `${row.vehicle} was repaired before Bodyshop files were kept in this app (job card ${row.old_job.job_card_no || '—'}, billed ${day(row.old_job.closed_on)}), so it has no file here.`
              : `If ${row.vehicle} is not in this list, it has no Bodyshop file. Search its car no. to be sure.`}{' '}
            Any file listed for another car is there only because the insurer and amount are close.
          </div>
        )}
        {picking && (
          <FilePicker
            fetcher={fetcher}
            initial={row.card}
            selected={file}
            onSelect={(f) => {
              setFile(f)
              setReplace(false)
              setError(null)
            }}
          />
        )}
        {file && !d && !error && <div className="brx-settle-status">Loading the file…</div>}
        {d && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '4px 28px' }}>
            <section>
              <h4 style={{ margin: '6px 0 2px' }}>Car</h4>
              <DetailRows
                rows={[
                  ['Car no.', <Compare key="c" mail={row.vehicle} file={d.reg_number} />],
                  ['Customer', [d.customer_name, d.phone].filter(Boolean).join(' · ')],
                  ['Job card', d.job_card_no],
                  ['Branch · advisor', [d.branch, d.sa_name].filter(Boolean).join(' · ')],
                  ['Received', day(d.received_at)],
                  ['Stage', d.delivered_at ? `Delivered ${day(d.delivered_at)}` : d.step ? `Step ${d.step}` : null],
                ]}
              />
            </section>
            <section>
              <h4 style={{ margin: '6px 0 2px' }}>Insurance</h4>
              <DetailRows
                rows={[
                  ['Company', d.insurance_company],
                  ['Claim no.', <Compare key="n" mail={row.claim_no} file={d.claim_no} />],
                  ['Policy no.', d.policy_no],
                  ['Policy type · valid till', [d.insurance_type, d.insurance_valid_date && day(d.insurance_valid_date)].filter(Boolean).join(' · ')],
                  ['Surveyor', [d.surveyor_name, d.surveyor_contact].filter(Boolean).join(' · ')],
                  ['Survey', [d.survey_status, d.survey_date && day(d.survey_date)].filter(Boolean).join(' · ')],
                  ['Estimate', inr(d.estimated_amount)],
                  ['Approved by insurer', inr(d.approved_amount)],
                ]}
              />
            </section>
            <section style={{ gridColumn: '1 / -1' }}>
              <h4 style={{ margin: '12px 0 2px' }}>Amounts</h4>
              <label className="brx-field" style={{ margin: '6px 0' }}>
                <span className="brx-field-label">DO amount (₹)</span>
                <input className="inp" type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              {row.amount == null && <div style={{ color: '#b45309', fontSize: 12.5 }}>The amount could not be read from this mail. Open the mail and type it.</div>}
              {row.amount_tier === 6 && <div style={{ color: '#b45309', fontSize: 12.5 }}>The mail gives only an assessment figure. Check the DO before applying.</div>}
              <DetailRows
                rows={[
                  ['Invoice', d.invoice_amount != null ? `${inr(d.invoice_amount)} · ${d.invoice_number || 'no number'} · ${day(d.invoice_date)}` : 'Not billed yet'],
                  ['DO on the file now', inr(old)],
                  ['Insurer has paid', inr(d.insurance_received)],
                  ['Customer share after this DO', share == null ? '—' : inr(Math.max(share, 0))],
                  ['Customer has paid', inr(d.customer_paid)],
                  ['Left to collect from the customer', left == null ? '—' : <strong key="l">{inr(Math.max(left, 0))}</strong>],
                ]}
              />
            </section>
          </div>
        )}
        {share != null && share < 0 && <div style={{ color: '#b45309', fontSize: 12.5, marginTop: 8 }}>The DO is more than the invoice. Check the amount.</div>}
        {delivers && (
          <div style={{ color: '#b45309', fontSize: 12.5, marginTop: 8 }}>This car is at step 9 and the customer has paid. Applying the DO also marks it Delivered, and Undo does not reopen it.</div>
        )}
        {changes && value > 0 && (
          <label style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            Replace the DO of {inr(old)} on this file with {inr(value)}
          </label>
        )}
      </Modal>
      {mailOpen && <MailModal eventId={row.event_id} onClose={() => setMailOpen(false)} />}
    </>
  )
}

function DoTab({ flash, reloadKey }: TabProps) {
  const [state, setState] = useState<DoState | 'all'>('to_apply')
  const fetcher = useCallback((q: string, p: number) => listInboxDos(state, q, p, PAGE), [state])
  const { data, error, load, search, setSearch, page, setPage } = useInboxList(fetcher, reloadKey)
  const [picking, setPicking] = useState<DoRow | null>(null)
  const [dismissing, setDismissing] = useState<DoRow | null>(null)
  const [mailId, setMailId] = useState<number | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const canModify = Boolean(data?.can_modify)

  async function run(key: string, job: () => Promise<unknown>, ok: string): Promise<boolean> {
    setBusyKey(key)
    try {
      await job()
      flash(ok)
      await load()
      return true
    } catch (e) {
      flash(errorText(e), false)
      void load()
      return false
    } finally {
      setBusyKey(null)
    }
  }

  function actions(r: DoRow) {
    if (!canModify) return null
    const busy = busyKey === r.do_key
    if (r.state === 'applied' || r.state === 'dismissed') {
      const id = r.action_id
      return id == null ? (
        <span className="adk-muted">On the file</span>
      ) : (
        <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => void run(r.do_key, () => undoInboxDo(id), 'Undone')}>
          Undo
        </button>
      )
    }
    const ready = r.state === 'to_apply' && r.amount != null && r.amount_tier !== 6 && matchNote(r).sure
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className={r.state === 'old' ? 'linkbtn linkbtn--sm' : 'btn btn--sm btn--primary'} disabled={busy} onClick={() => setPicking(r)}>
          {ready ? `Apply ${inr(r.amount)}` : r.state === 'no_file' || r.state === 'old' ? 'Choose file' : 'Check and apply'}
        </button>
        <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => setDismissing(r)}>
          Not needed
        </button>
      </div>
    )
  }

  return (
    <>
      <div className="brx-recov-kpis" style={{ marginBottom: 12 }}>
        <Kpi label="DOs to apply" value={data ? (data.counts.to_apply ?? 0) : '—'} />
        <Kpi label="Amount to apply" value={data ? inr(data.amounts?.to_apply ?? 0) : '—'} />
        <Kpi label="Last DO mail" value={when(data?.last_mail_at)} />
      </div>
      <div className="adk-chips-row">
        <FilterChips
          options={DO_STATES}
          value={state}
          counts={data?.counts}
          onChange={(v) => {
            setState(v)
            setPage(0)
          }}
        />
        <SearchBox value={search} onChange={setSearch} placeholder="Search claim, car no., insurer, amount" />
      </div>
      {state === 'old' && data && (
        <div className="adk-muted" style={{ marginBottom: 8 }}>
          Cars repaired before June 2026, when Bodyshop files began in this app. They have no file here; the job card and bill are from the DMS. Total DO {inr(data.amounts?.old ?? 0)}.
        </div>
      )}
      <ListPanel error={error} loading={!data} empty={data?.rows.length === 0} emptyText={DO_EMPTY[state] ?? 'Nothing here.'} total={data?.total ?? 0} page={page} setPage={setPage}>
        <thead>
          <tr>
            <th>Mail</th>
            <th>Insurer · claim</th>
            <th style={right}>DO amount</th>
            <th>Bodyshop file</th>
            <th style={right}>On the file</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {data?.rows.map((r) => {
            const note = matchNote(r)
            return (
              <tr key={r.do_key}>
                <td>
                  <MailCell at={r.mail_at} dated={r.mail_dated !== false} subject={r.subject} count={r.mail_count} onOpen={() => setMailId(r.event_id)} />
                </td>
                <td>
                  <div>{r.insurer || '—'}</div>
                  <div className="adk-muted">{r.claim_no || 'no claim no.'}</div>
                  <div className="adk-muted">{r.vehicle || ''}</div>
                </td>
                <td style={right}>
                  {r.amount != null ? <strong>{inr(r.amount)}</strong> : <span style={{ color: '#b45309' }}>Not read</span>}
                  {r.amount_tier === 6 && <div style={{ color: '#b45309', fontSize: 12 }}>assessment only</div>}
                </td>
                <td>
                  {r.state === 'old' && r.old_job ? (
                    <>
                      <div>{r.old_job.customer_name || 'Old repair'}</div>
                      <div className="adk-muted">{r.old_job.job_card_no || 'no JC'}</div>
                      <div className="adk-muted">
                        {[r.old_job.branch, `closed ${day(r.old_job.closed_on)}`].filter(Boolean).join(' · ')}
                      </div>
                    </>
                  ) : (
                    <FileCell file={r.card}>
                    {r.card && r.match_score != null && r.state !== 'dismissed' && (
                      <div style={{ fontSize: 12, color: note.sure ? '#166534' : '#b45309' }}>{note.text}</div>
                    )}
                  </FileCell>
                  )}
                </td>
                <td style={right}>
                  <div>DO {inr(r.card?.do_amount)}</div>
                  <div className="adk-muted">{r.state === 'old' ? `Bill ${inr(r.old_job?.bill)}` : `Invoice ${inr(r.card?.invoice_amount)}`}</div>
                </td>
                <td>{actions(r)}</td>
              </tr>
            )
          })}
        </tbody>
      </ListPanel>
      {mailId != null && <MailModal eventId={mailId} onClose={() => setMailId(null)} />}
      {picking && <ApplyDoModal row={picking} flash={flash} onDone={() => void load()} onClose={() => setPicking(null)} />}
      {dismissing && (
        <ReasonModal
          title="DO not needed"
          text={`The DO of ${inr(dismissing.amount)} from ${dismissing.insurer || 'the insurer'} leaves the list. No file is changed.`}
          action="Mark not needed"
          onSubmit={(reason) => run(dismissing.do_key, () => dismissInboxDo(dismissing, reason), 'DO marked not needed')}
          onClose={() => setDismissing(null)}
        />
      )}
    </>
  )
}

// ── Disbursements ───────────────────────────────────────────────────────────

const DISBURSEMENT_STATES: { value: DisbursementState | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'not_posted', label: 'Not on the file yet' },
  { value: 'check', label: 'Check: may be on the file' },
  { value: 'posted', label: 'Posted' },
  { value: 'no_file', label: 'No file' },
]

const DISBURSEMENT_BADGE: Record<DisbursementState, { text: string; color: string }> = {
  posted: { text: 'Posted', color: '#166534' },
  not_posted: { text: 'Not on the file yet', color: '#b45309' },
  check: { text: 'Check: may be on the file', color: '#b45309' },
  no_file: { text: 'No file', color: '#64748b' },
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const money = (v: number) => (v > 0 ? String(v) : '')

function PostDisbursementModal({ row, flash, onDone, onClose }: { row: DisbursementRow; flash: Flash; onDone: () => void; onClose: () => void }) {
  const part = row.posted_amount > 0
  const [file, setFile] = useState<InboxFile | null>(part ? null : row.card)
  const [detail, setDetail] = useState<InboxFileDetail | null>(null)
  const [picking, setPicking] = useState(part || row.card == null)
  // A payment that is partly posted covers more than one car: the rest is typed.
  const [main, setMain] = useState(part ? '' : money(row.main_part))
  const [gst, setGst] = useState(part ? '' : money(row.gst_part))
  const [tds, setTds] = useState(part ? '' : money(row.tds_part))
  const [date, setDate] = useState(row.paid_on ?? new Date(row.mail_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))
  const [reference, setReference] = useState(row.utr ?? '')
  /** Empty until typed: then it follows the amounts. */
  const [typedTotal, setTypedTotal] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mailOpen, setMailOpen] = useState(false)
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

  // Never show or post with the details of the file chosen before.
  const d = detail && detail.id === fileId ? detail : null
  const m = Number(main) || 0
  const g = Number(gst) || 0
  const t = Number(tds) || 0
  const received = m + g
  const left = (row.net_amount ?? row.gst_amount ?? 0) - row.posted_amount
  const utr = plain(reference)
  const lines = d?.insurance_lines ?? []
  // Without a DO, what the insurer pays for the car stands in for it.
  const noDo = d != null && (d.do_amount == null || d.do_from_payment)
  const onFile = lines.reduce((a, l) => a + l.amount, 0)
  const cents = (v: number) => Math.round(v * 100) / 100
  const least = cents(onFile + received + t)
  const total = typedTotal !== '' ? Number(typedTotal) || 0 : Math.max(cents(least + (row.gst_separate ? (row.gst_amount ?? 0) : 0)), d?.do_amount ?? 0)
  const short = noDo && total < least - 1
  const due = noDo ? cents(total - onFile) : (d?.insurance_due ?? 0)
  const customerLeft = d != null && d.invoice_amount != null ? d.invoice_amount - (noDo ? total : (d.do_amount ?? 0)) - d.customer_paid : null
  const delivers = d != null && noDo && d.step === 9 && !d.delivered_at && customerLeft != null && customerLeft <= 0
  const warning =
    !d || received <= 0
      ? null
      : lines.some((l) => utr.length >= 6 && plain(l.reference).includes(utr))
        ? 'This UTR is already on the file.'
        : lines.some((l) => (l.component === 'MAIN' && m > 0 && Math.abs(l.amount - m) <= 1) || (l.component === 'GST' && g > 0 && Math.abs(l.amount - g) <= 1))
          ? 'The same amount is already on the file.'
          : noDo
            ? d.invoice_amount != null && total > d.invoice_amount + 1
              ? `The insurer total is more than the invoice of ${inr(d.invoice_amount)}.`
              : null
            : received + t > due + 1
              ? `The insurer owes only ${inr(due)} on this file.`
              : null
  const ready = d != null && !short && received > 0 && m >= 0 && g >= 0 && t >= 0 && Boolean(date) && (!warning || Boolean(reason.trim()))

  async function submit() {
    if (!d) return
    setBusy(true)
    setError(null)
    try {
      await postInboxDisbursement(row.event_id, d.id, { main: m, gst: g, tds: t, date, reference: reference.trim(), reason: reason.trim(), insurerTotal: noDo ? total : null })
      flash(`${inr(received)} posted on ${d.reg_number || d.job_card_no}`)
      onDone()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  const amountField = (label: string, value: string, set: (v: string) => void) => (
    <label className="brx-field" style={{ margin: 0 }}>
      <span className="brx-field-label">{label}</span>
      <input className="inp" type="number" min="0" step="0.01" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  )

  return (
    <>
      <Modal
        title={`Post payment${d ? ` · ${d.reg_number || d.job_card_no}` : ''}`}
        busy={busy}
        wide
        onClose={onClose}
        foot={
          <>
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" disabled={busy || !ready} onClick={() => void submit()}>
              {busy ? 'Saving…' : received > 0 ? `Confirm and post ${inr(received)}` : 'Confirm and post'}
            </button>
          </>
        }
      >
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 10 }}>
          <div>
            <strong>{row.insurer || 'Insurer'}</strong> · {row.claim_no ? `claim ${row.claim_no}` : 'no claim no.'} · {row.vehicle || 'no car no.'}
            <div className="adk-muted">
              Paid {inr(row.net_amount ?? row.gst_amount)} · GST {inr(row.gst_amount)} · TDS {inr(row.tds_amount)}
              {part ? ` · ${inr(row.posted_amount)} posted, ${inr(left)} left` : ''}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <button type="button" className="linkbtn linkbtn--sm" onClick={() => setMailOpen(true)}>
              Open mail
            </button>
            {file && (
              <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => setPicking((p) => !p)}>
                {picking ? 'Hide files' : 'Other file'}
              </button>
            )}
          </div>
        </div>
        {picking && (
          <FilePicker
            fetcher={fetcher}
            initial={part ? null : row.card}
            selected={file}
            onSelect={(f) => {
              setFile(f)
              setReason('')
              setTypedTotal('')
              setError(null)
            }}
          />
        )}
        {file && !d && !error && <div className="brx-settle-status">Loading the file…</div>}
        {d && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '4px 28px' }}>
              <section>
                <h4 style={{ margin: '6px 0 2px' }}>Car</h4>
                <DetailRows
                  rows={[
                    ['Car no.', <Compare key="c" mail={row.vehicle} file={d.reg_number} />],
                    ['Customer', [d.customer_name, d.phone].filter(Boolean).join(' · ')],
                    ['Job card', d.job_card_no],
                    ['Company', d.insurance_company],
                    ['Claim no.', <Compare key="n" mail={row.claim_no} file={d.claim_no} />],
                  ]}
                />
              </section>
              <section>
                <h4 style={{ margin: '6px 0 2px' }}>Insurer money on this file</h4>
                <DetailRows
                  rows={[
                    ['Invoice', d.invoice_amount != null ? inr(d.invoice_amount) : 'Not billed yet'],
                    ['DO', d.do_amount == null ? 'Not received' : d.do_from_payment ? `${inr(d.do_amount)} · from insurer payment` : inr(d.do_amount)],
                    ...lines.map((l, i): [string, ReactNode] => [
                      `${l.component} · ${day(l.date)}`,
                      <span key={i}>
                        {inr(l.amount)} <span className="adk-muted">{l.reference || 'no UTR'}</span>
                      </span>,
                    ]),
                    ['Insurer still owes', <strong key="o">{inr(d.insurance_due)}</strong>],
                  ]}
                />
              </section>
            </div>
            <h4 style={{ margin: '12px 0 6px' }}>What to post</h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              {amountField('Main (₹)', main, setMain)}
              {amountField('GST (₹)', gst, setGst)}
              {amountField('TDS cut by insurer (₹)', tds, setTds)}
              <label className="brx-field" style={{ margin: 0 }}>
                <span className="brx-field-label">Payment date</span>
                <input className="inp" type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
              <label className="brx-field" style={{ margin: 0 }}>
                <span className="brx-field-label">UTR</span>
                <input className="inp" value={reference} onChange={(e) => setReference(e.target.value)} />
              </label>
            </div>
            {noDo && (
              <div style={{ marginTop: 10 }}>
                <label className="brx-field" style={{ margin: 0, maxWidth: 260 }}>
                  <span className="brx-field-label">Insurer pays in total for this car (₹)</span>
                  <input className="inp" type="number" min="0" step="0.01" value={typedTotal !== '' ? typedTotal : money(total)} onChange={(e) => setTypedTotal(e.target.value)} />
                </label>
                <div className="adk-muted" style={{ marginTop: 4 }}>
                  No DO came for this car, so this total is saved as its DO amount. Raise it if the insurer will pay more later.
                  {d.invoice_amount != null && ` Customer share: ${inr(Math.max(d.invoice_amount - total, 0))}, paid ${inr(d.customer_paid)}.`}
                </div>
                {short && <div style={{ color: '#b91c1c', fontSize: 12.5 }}>It cannot be less than {inr(least)}, the money on the file and this payment.</div>}
              </div>
            )}
            {delivers && <div style={{ color: '#b45309', fontSize: 12.5, marginTop: 8 }}>This car is at step 9 and the customer has paid. Posting also marks it Delivered, and Undo does not reopen it.</div>}
            <div style={{ marginTop: 8 }}>
              Received {inr(received)} + TDS {inr(t)} = <strong>{inr(received + t)}</strong>. Insurer will still owe <strong>{inr(Math.max(due - received - t, 0))}</strong>.
            </div>
            {row.gst_separate && (
              <div className="adk-muted" style={{ marginTop: 4 }}>
                {row.insurer || 'The insurer'} pays the GST of {inr(row.gst_amount)} later, in another payment. It is not in this one.
              </div>
            )}
            {row.is_batch && (
              <div className="adk-muted" style={{ marginTop: 4 }}>
                This payment has no claim no. If it is for more than one car, post each car’s part; the row stays open until all of it is posted.
              </div>
            )}
            {warning && (
              <label className="brx-field" style={{ marginTop: 10 }}>
                <span className="brx-field-label" style={{ color: '#b45309' }}>
                  {warning}
                  {warning.startsWith('The insurer total') ? ' Check the total.' : ' If it is this payment, close this and press “Already on the file”.'} Reason to post it anyway (required)
                </span>
                <textarea className="inp" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}
          </>
        )}
      </Modal>
      {mailOpen && <MailModal eventId={row.event_id} onClose={() => setMailOpen(false)} />}
    </>
  )
}

/** Files sent in one request. A posting is slower than closing a payment that is already on the file. */
const CLEAR_POST_BATCH = 6
const CLEAR_CLOSE_BATCH = 20

function ClearMatchesModal({ flash, onDone, onClose }: { flash: Flash; onDone: () => void; onClose: () => void }) {
  const [files, setFiles] = useState<ClearMatchFile[] | null>(null)
  const [skip, setSkip] = useState<Set<number>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<number | null>(null)
  const [mailId, setMailId] = useState<number | null>(null)
  const busy = done != null

  const find = useCallback(async () => {
    try {
      setFiles(await listClearMatches())
    } catch (e) {
      setError(errorText(e))
    }
  }, [])
  useEffect(() => {
    void find()
  }, [find])

  const chosen = (files ?? []).filter((f) => !skip.has(f.card.id))
  const items = chosen.flatMap((f) => f.items)
  const posts = items.filter((i) => i.what !== 'on_file').length
  const amount = chosen.reduce((sum, f) => sum + f.amount, 0)

  function toggle(id: number) {
    setSkip((old) => {
      const next = new Set(old)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  async function submit() {
    setError(null)
    setDone(0)
    const batches: ClearMatchFile[][] = []
    const split = (list: ClearMatchFile[], size: number) => {
      for (let i = 0; i < list.length; i += size) batches.push(list.slice(i, i + size))
    }
    split(chosen.filter((f) => f.amount > 0), CLEAR_POST_BATCH)
    split(chosen.filter((f) => f.amount === 0), CLEAR_CLOSE_BATCH)
    let posted = 0
    let closed = 0
    let total = 0
    let finished = 0
    const failed: string[] = []
    try {
      for (const batch of batches) {
        const res = await applyClearMatches(batch.map((f) => f.card.id))
        posted += res.posted
        closed += res.on_file
        total += res.amount
        for (const x of res.errors) failed.push(`${batch.find((f) => f.card.id === x.card_id)?.card.reg_number ?? x.card_id}: ${x.message}`)
        finished += batch.length
        setDone(finished)
      }
    } catch (e) {
      failed.push(`${errorText(e)}. The rest was not posted. Try again.`)
    }
    onDone()
    if (posted + closed > 0) flash(`${posted} posted (${inr(total)}), ${closed} closed as already on the file`)
    if (failed.length === 0) {
      onClose()
      return
    }
    setError(failed.join(' · '))
    setDone(null)
    setFiles(null)
    await find()
  }

  return (
    <>
      <Modal
        title="Clear matches"
        busy={busy}
        wide
        onClose={onClose}
        foot={
          <>
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" disabled={busy || chosen.length === 0} onClick={() => void submit()}>
              {busy ? `Working… ${done} of ${chosen.length} files` : posts > 0 ? `Post ${posts} (${inr(amount)})` : `Close ${items.length}`}
            </button>
          </>
        }
      >
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        {!files ? (
          !error && <div className="brx-settle-status">Checking claim no., car no., insurer and amount…</div>
        ) : files.length === 0 ? (
          <div className="brx-settle-status">No clear match now. The payments left in the list need a person.</div>
        ) : (
          <>
            <p style={{ marginTop: 0 }}>
              The claim no., car no., insurer and amount were compared. <strong>{posts}</strong> payments of <strong>{inr(amount)}</strong> go on the files and{' '}
              <strong>{items.length - posts}</strong> are closed because the money is already there. Untick a file to leave it for later. Each entry can be undone from the list.
            </p>
            <div className="acct-table-scroll" style={{ maxHeight: '52vh', overflow: 'auto' }}>
              <table className="brx-settle-table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="All files"
                        disabled={busy}
                        checked={chosen.length === files.length}
                        onChange={(e) => setSkip(e.target.checked ? new Set() : new Set(files.map((f) => f.card.id)))}
                      />
                    </th>
                    <th>Bodyshop file</th>
                    <th>Payment</th>
                    <th style={right}>To post</th>
                  </tr>
                </thead>
                <tbody>
                  {files.map((f) => (
                    <tr key={f.card.id}>
                      <td>
                        <input type="checkbox" aria-label={`File ${f.card.reg_number ?? f.card.id}`} disabled={busy} checked={!skip.has(f.card.id)} onChange={() => toggle(f.card.id)} />
                      </td>
                      <td>
                        <FileCell file={f.card} />
                        <div className="adk-muted">
                          DO {inr(f.card.do_amount)}
                        </div>
                      </td>
                      <td>
                        {f.items.map((i) => (
                          <div key={i.event_id} style={{ marginBottom: 6 }}>
                            <div>
                              {i.insurer || '—'} · {i.claim_no || i.vehicle || '—'} · {day(i.paid_on)}{' '}
                              <button type="button" className="linkbtn linkbtn--sm" onClick={() => setMailId(i.event_id)}>
                                Open mail
                              </button>
                            </div>
                            <div className="adk-muted" style={{ whiteSpace: 'normal' }}>
                              {i.why}.{i.sure ? '' : ' Matched by car no. and insurer, the claim no. is written differently.'}
                            </div>
                          </div>
                        ))}
                      </td>
                      <td style={right}>
                        {f.amount > 0 ? <strong>{inr(f.amount)}</strong> : <span className="adk-muted">only close</span>}
                        {f.items.map(
                          (i) =>
                            i.what !== 'on_file' && (
                              <div key={i.event_id} className="adk-muted">
                                {[i.main > 0 && `Main ${inr(i.main)}`, i.gst > 0 && `GST ${inr(i.gst)}`, i.tds > 0 && `TDS ${inr(i.tds)}`].filter(Boolean).join(' · ')}
                              </div>
                            ),
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Modal>
      {mailId != null && <MailModal eventId={mailId} onClose={() => setMailId(null)} />}
    </>
  )
}

function DisbursementsTab({ flash, reloadKey }: TabProps) {
  const [state, setState] = useState<DisbursementState | 'all'>('all')
  const fetcher = useCallback((q: string, p: number) => listInboxDisbursements(state, q, p, PAGE), [state])
  const { data, error, load, search, setSearch, page, setPage } = useInboxList<DisbursementRow, DisbursementState>(fetcher, reloadKey)
  const [mailId, setMailId] = useState<number | null>(null)
  const [posting, setPosting] = useState<DisbursementRow | null>(null)
  const [asking, setAsking] = useState<{ row: DisbursementRow; undo: boolean } | null>(null)
  const [clearing, setClearing] = useState(false)
  const canModify = Boolean(data?.can_modify)

  async function run(job: () => Promise<unknown>, ok: string): Promise<boolean> {
    try {
      await job()
      flash(ok)
      await load()
      return true
    } catch (e) {
      flash(errorText(e), false)
      void load()
      return false
    }
  }

  function actions(r: DisbursementRow) {
    if (!canModify) return null
    const undo = r.action_id != null && (
      <button type="button" className="linkbtn linkbtn--sm" onClick={() => setAsking({ row: r, undo: true })}>
        Undo
      </button>
    )
    if (r.state === 'posted') return undo || <span className="adk-muted">On the file</span>
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn--sm btn--primary" onClick={() => setPosting(r)}>
          {r.state === 'no_file' ? 'Match and post' : r.state === 'check' ? 'Check and post' : r.posted_amount > 0 ? 'Post the rest' : 'Post on the file'}
        </button>
        <button type="button" className="linkbtn linkbtn--sm" onClick={() => setAsking({ row: r, undo: false })}>
          Already on the file
        </button>
        {undo}
      </div>
    )
  }

  return (
    <>
      <div className="brx-recov-kpis" style={{ marginBottom: 12 }}>
        <Kpi label="Payments in the mails" value={data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : '—'} />
        <Kpi label="Not on the file yet" value={data ? (data.counts.not_posted ?? 0) : '—'} />
        <Kpi label="Last payment mail" value={when(data?.last_mail_at)} />
      </div>
      <div className="adk-chips-row">
        <FilterChips
          options={DISBURSEMENT_STATES}
          value={state}
          counts={data?.counts}
          onChange={(v) => {
            setState(v)
            setPage(0)
          }}
        />
        {canModify && (
          <button type="button" className="btn btn--sm btn--primary" onClick={() => setClearing(true)}>
            Post clear matches
          </button>
        )}
        <SearchBox value={search} onChange={setSearch} placeholder="Search UTR, claim, car no., insurer" />
      </div>
      <ListPanel error={error} loading={!data} empty={data?.rows.length === 0} emptyText="Nothing here." total={data?.total ?? 0} page={page} setPage={setPage}>
        <thead>
          <tr>
            <th>Mail</th>
            <th>Insurer · claim</th>
            <th style={right}>Net paid</th>
            <th style={right}>GST · TDS</th>
            <th>UTR · date</th>
            <th>Bodyshop file</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {data?.rows.map((r) => (
            <tr key={r.event_id}>
              <td>
                <MailCell at={r.mail_at} subject={r.subject} onOpen={() => setMailId(r.event_id)} />
                {r.event_id < 0 && <div className="adk-muted">From the attachment</div>}
              </td>
              <td>
                <div>{r.insurer || '—'}</div>
                <div className="adk-muted">{r.is_batch ? 'Payment without a claim no.' : r.claim_no || 'no claim no.'}</div>
                <div className="adk-muted">{r.vehicle || ''}</div>
              </td>
              <td style={right}>
                <strong>{inr(r.net_amount)}</strong>
              </td>
              <td style={right}>
                <div>GST {inr(r.gst_amount)}</div>
                <div className="adk-muted">TDS {inr(r.tds_amount)}</div>
              </td>
              <td>
                <div>{r.utr || '—'}</div>
                <div className="adk-muted">{day(r.paid_on)}</div>
              </td>
              <td>
                <FileCell file={r.card} />
              </td>
              <td>
                <strong style={{ color: DISBURSEMENT_BADGE[r.state].color }}>{DISBURSEMENT_BADGE[r.state].text}</strong>
                {r.action && (
                  <div className="adk-muted">
                    {r.action === 'on_file' ? 'Closed by' : `${inr(r.posted_amount)} posted by`} {r.action_by || '—'}
                  </div>
                )}
              </td>
              <td>{actions(r)}</td>
            </tr>
          ))}
        </tbody>
      </ListPanel>
      {mailId != null && <MailModal eventId={mailId} onClose={() => setMailId(null)} />}
      {clearing && <ClearMatchesModal flash={flash} onDone={() => void load()} onClose={() => setClearing(false)} />}
      {posting && <PostDisbursementModal row={posting} flash={flash} onDone={() => void load()} onClose={() => setPosting(null)} />}
      {asking &&
        (asking.undo ? (
          <ReasonModal
            title="Undo"
            text={
              asking.row.action === 'on_file'
                ? 'The payment goes back to the list. No file is changed.'
                : `The last posting of this payment on ${asking.row.card?.reg_number || 'the file'} is reversed and the payment goes back to the list. A DO amount saved with it is removed too, if no other money is on the file.`
            }
            action="Undo"
            onSubmit={(reason) => run(() => undoInboxDisbursement(asking.row.action_id as number, reason), 'Undone')}
            onClose={() => setAsking(null)}
          />
        ) : (
          <ReasonModal
            title="Already on the file"
            text={`The payment of ${inr(asking.row.net_amount ?? asking.row.gst_amount)} from ${asking.row.insurer || 'the insurer'} is marked Posted. Nothing is added to any file.`}
            action="Mark as posted"
            onSubmit={(reason) => run(() => markInboxDisbursementOnFile(asking.row.event_id, reason), 'Marked as posted')}
            onClose={() => setAsking(null)}
          />
        ))}
    </>
  )
}

// ── UPI and card ────────────────────────────────────────────────────────────

const PAYMENT_STATES: { value: PaymentState | 'all'; label: string }[] = [
  { value: 'open', label: 'Unmatched' },
  { value: 'matched', label: 'Matched' },
  { value: 'ignored', label: 'Not service' },
  { value: 'all', label: 'All' },
]

const METHODS: { value: 'both' | 'upi' | 'card'; label: string }[] = [
  { value: 'both', label: 'UPI + Card' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
]

function LinkPaymentModal({ row, flash, onDone, onClose }: { row: PaymentRow; flash: Flash; onDone: () => void; onClose: () => void }) {
  const [how, setHow] = useState<'entry' | 'file'>(row.suggestion && !row.entry ? 'file' : 'entry')
  const [entry, setEntry] = useState<InboxEntry | null>(row.entry)
  const [file, setFile] = useState<InboxFile | null>(row.suggestion)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const files = useCallback((q: string) => paymentCandidates(row.id, q), [row.id])
  const entries = useCallback((q: string) => paymentEntries(row.id, q), [row.id])
  const byEntry = how === 'entry'
  const picked = byEntry ? entry : file
  const why =
    byEntry && entry && Math.abs(row.amount - entry.amount) > 1
      ? `The entry is ${inr(entry.amount)}, the payment is ${inr(row.amount)}.`
      : !byEntry && file && row.amount > (file.due ?? 0) + 1
        ? `The payment is more than the ${inr(file.due)} due.`
        : null

  async function submit() {
    if (!picked) return
    setBusy(true)
    setError(null)
    const name = picked.reg_number || picked.job_card_no
    try {
      if (byEntry && entry) {
        await verifyInboxEntry(row.id, entry.kind, entry.line_id, reason.trim() || null)
        flash(`${inr(row.amount)} matched to the entry of ${name}`)
      } else if (file) {
        await linkInboxPayment(row.id, file.kind, file.id, reason.trim() || null)
        flash(`${inr(row.amount)} posted on ${name}`)
      }
      onDone()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Match ${inr(row.amount)} · ${row.payer_name || row.payer_vpa || row.masked_card || row.source_ref || ''}`}
      busy={busy}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" disabled={busy || !picked || (why != null && !reason.trim())} onClick={() => void submit()}>
            {busy ? 'Saving…' : byEntry ? 'Match and verify' : `Post ${inr(row.amount)}`}
          </button>
        </>
      }
    >
      <div className="adk-chips-row" style={{ marginTop: 0 }}>
        <FilterChips
          options={[
            { value: 'entry', label: 'Entry already on the desk' },
            { value: 'file', label: 'Post as a new receipt' },
          ]}
          value={how}
          onChange={(v) => {
            setHow(v)
            setReason('')
            setError(null)
          }}
        />
      </div>
      <p className="adk-muted" style={{ marginTop: 0 }}>
        {byEntry ? 'UPI and card receipts typed on the desk that are not verified yet. Matching posts nothing new.' : 'Files where the customer still has to pay. A new receipt is added to the file.'}
      </p>
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      {byEntry ? (
        <EntryPicker key="entry" fetcher={entries} initial={row.entry} selected={entry} onSelect={setEntry} />
      ) : (
        <FilePicker key="file" fetcher={files} initial={row.suggestion} selected={file} onSelect={setFile} />
      )}
      {!byEntry && row.entry && <div style={{ color: '#b45309', fontSize: 12.5 }}>A receipt of this amount is already typed on the desk. Check it first, or the money is counted twice.</div>}
      {why && (
        <label className="brx-field">
          <span className="brx-field-label">{why} Reason (required)</span>
          <textarea className="inp" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
    </Modal>
  )
}

const ENTRY_STATES: { value: EntryState | 'all'; label: string }[] = [
  { value: 'open', label: 'To verify' },
  { value: 'verified', label: 'Verified' },
  { value: 'before', label: 'Older than the Sales list' },
  { value: 'all', label: 'All' },
]

function VerifyEntryModal({ row, flash, onDone, onClose }: { row: EntryRow; flash: Flash; onDone: () => void; onClose: () => void }) {
  const [payment, setPayment] = useState<InboxPayment | null>(row.suggestion)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fetcher = useCallback((q: string) => entryCandidates(row.kind, row.line_id, q), [row.kind, row.line_id])
  const differs = payment != null && Math.abs(payment.amount - row.amount) > 1

  async function submit() {
    if (!payment) return
    setBusy(true)
    setError(null)
    try {
      await verifyInboxEntry(payment.id, row.kind, row.line_id, reason.trim() || null)
      flash(`Entry of ${row.file.reg_number || row.file.job_card_no} verified`)
      onDone()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Verify ${inr(row.amount)} · ${row.file.reg_number || row.file.job_card_no || ''}`}
      busy={busy}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" disabled={busy || !payment || (differs && !reason.trim())} onClick={() => void submit()}>
            {busy ? 'Saving…' : 'Match and verify'}
          </button>
        </>
      }
    >
      <p className="adk-muted" style={{ marginTop: 0 }}>
        {modeText(row.mode)} entry of {day(row.paid_on)}, reference {row.reference || 'not typed'}. Choose the payment that was received. Nothing new is posted.
      </p>
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      <PaymentPicker fetcher={fetcher} initial={row.suggestion} selected={payment} onSelect={setPayment} />
      {differs && (
        <label className="brx-field">
          <span className="brx-field-label">
            The entry is {inr(row.amount)}, the payment is {inr(payment.amount)}. Reason (required)
          </span>
          <textarea className="inp" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
    </Modal>
  )
}

/** Every UPI and card receipt typed on the desk, against the payments received in Sales. */
function EntriesView({ flash, reloadKey, view }: TabProps & { view: ReactNode }) {
  const [state, setState] = useState<EntryState | 'all'>('open')
  const [method, setMethod] = useState<'both' | 'upi' | 'card'>('both')
  const fetcher = useCallback((q: string, p: number) => listInboxEntries(state, method === 'both' ? null : method, q, p, PAGE), [state, method])
  const { data, error, load, search, setSearch, page, setPage } = useInboxList(fetcher, reloadKey)
  const [matching, setMatching] = useState<EntryRow | null>(null)
  const [unlinking, setUnlinking] = useState<EntryRow | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  async function run(id: string, job: () => Promise<unknown>, ok: string): Promise<boolean> {
    setBusyId(id)
    try {
      await job()
      flash(ok)
      await load()
      return true
    } catch (e) {
      flash(errorText(e), false)
      void load()
      return false
    } finally {
      setBusyId(null)
    }
  }

  function actions(r: EntryRow) {
    if (!data?.can_modify) return null
    const id = `${r.kind}-${r.line_id}`
    const busy = busyId === id
    if (r.state === 'verified') {
      return r.link_id == null ? (
        <span className="adk-muted">Same reference</span>
      ) : r.posted_here ? (
        <span className="adk-muted">Posted from here</span>
      ) : (
        <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => setUnlinking(r)}>
          Remove match
        </button>
      )
    }
    const s = r.suggestion
    const sure = s && s.others === 0 && s.reasons?.some((x) => x === 'Phone' || x === 'Name')
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {sure && (
          <button
            type="button"
            className="btn btn--sm btn--primary"
            disabled={busy}
            onClick={() => void run(id, () => verifyInboxEntry(s.id, r.kind, r.line_id, null), `Entry of ${r.file.reg_number || r.file.job_card_no} verified`)}
          >
            {busy ? 'Saving…' : 'Verify'}
          </button>
        )}
        <button type="button" className={`btn btn--sm ${sure ? '' : 'btn--primary'}`} disabled={busy} onClick={() => setMatching(r)}>
          {sure ? 'Other payment' : s ? 'Check and match' : 'Match'}
        </button>
      </div>
    )
  }

  return (
    <>
      <div className="brx-recov-kpis" style={{ marginBottom: 12 }}>
        <Kpi label="Entries to verify" value={data ? (data.counts.open ?? 0) : '—'} />
        <Kpi label="Amount to verify" value={data ? inr(data.amounts?.open ?? 0) : '—'} />
        <Kpi label="Verified entries" value={data ? (data.counts.verified ?? 0) : '—'} />
      </div>
      {view}
      <div className="adk-chips-row">
        <FilterChips
          options={ENTRY_STATES}
          value={state}
          counts={data?.counts}
          onChange={(v) => {
            setState(v)
            setPage(0)
          }}
        />
        <span style={{ width: 12 }} />
        <FilterChips
          options={METHODS}
          value={method}
          onChange={(v) => {
            setMethod(v)
            setPage(0)
          }}
        />
        <SearchBox value={search} onChange={setSearch} placeholder="Search car no., job card, customer, reference, amount" />
      </div>
      <ListPanel error={error} loading={!data} empty={data?.rows.length === 0} emptyText={state === 'open' ? 'Every entry is verified.' : 'Nothing here.'} total={data?.total ?? 0} page={page} setPage={setPage}>
        <thead>
          <tr>
            <th>Paid on</th>
            <th style={right}>Amount</th>
            <th>File</th>
            <th>Reference typed</th>
            <th>Payment received</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {data?.rows.map((r) => {
            const p = r.payment ?? r.suggestion
            return (
              <tr key={`${r.kind}-${r.line_id}`}>
                <td>
                  <div>{day(r.paid_on)}</div>
                  <div className="adk-muted">{modeText(r.mode)}</div>
                </td>
                <td style={right}>
                  <strong>{inr(r.amount)}</strong>
                </td>
                <td>
                  <FileCell file={r.file} />
                </td>
                <td>
                  <div>{r.reference || '—'}</div>
                  <div className="adk-muted">{r.entered_by || ''}</div>
                </td>
                <td>
                  {p ? (
                    <>
                      <div>
                        {inr(p.amount)} · {payerText(p)}
                      </div>
                      <div className="adk-muted">
                        {when(p.received_at)} · {p.reference || '—'}
                      </div>
                      {!r.payment && r.suggestion && (
                        <div style={{ fontSize: 12, color: '#166534' }}>
                          Same {r.suggestion.reasons?.join(', ').toLowerCase()}
                          {r.suggestion.others > 0 ? ` · ${r.suggestion.others} more possible` : ''}
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="adk-muted">No likely payment</span>
                  )}
                </td>
                <td>{actions(r)}</td>
              </tr>
            )
          })}
        </tbody>
      </ListPanel>
      {matching && <VerifyEntryModal row={matching} flash={flash} onDone={() => void load()} onClose={() => setMatching(null)} />}
      {unlinking && (
        <ReasonModal
          title="Remove match"
          text={`The entry of ${inr(unlinking.amount)} on ${unlinking.file.reg_number || 'the file'} stays, and is not verified any more.`}
          action="Remove match"
          onSubmit={(reason) => run(`${unlinking.kind}-${unlinking.line_id}`, () => unlinkInboxPayment(unlinking.link_id as number, reason), 'Match removed')}
          onClose={() => setUnlinking(null)}
        />
      )}
    </>
  )
}

function PaymentsTab(props: TabProps) {
  const [view, setView] = useState<'payments' | 'entries'>('payments')
  const chips = (
    <div className="adk-chips-row">
      <FilterChips
        options={[
          { value: 'payments', label: 'Payments received' },
          { value: 'entries', label: 'Desk entries (UPI and card)' },
        ]}
        value={view}
        onChange={setView}
      />
    </div>
  )
  return view === 'payments' ? <ReceivedView {...props} view={chips} /> : <EntriesView {...props} view={chips} />
}

function ReceivedView({ flash, reloadKey, view }: TabProps & { view: ReactNode }) {
  const [state, setState] = useState<PaymentState | 'all'>('open')
  const [method, setMethod] = useState<'both' | 'upi' | 'card'>('both')
  const fetcher = useCallback((q: string, p: number) => listInboxPayments(state, method === 'both' ? null : method, q, p, PAGE), [state, method])
  const { data, error, load, search, setSearch, page, setPage } = useInboxList(fetcher, reloadKey)
  const [matching, setMatching] = useState<PaymentRow | null>(null)
  const [unlinking, setUnlinking] = useState<PaymentRow | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const canModify = Boolean(data?.can_modify)

  async function run(id: string, job: () => Promise<unknown>, ok: string): Promise<boolean> {
    setBusyId(id)
    try {
      await job()
      flash(ok)
      await load()
      return true
    } catch (e) {
      flash(errorText(e), false)
      void load()
      return false
    } finally {
      setBusyId(null)
    }
  }

  function actions(r: PaymentRow) {
    if (!canModify) return null
    const busy = busyId === r.id
    if (r.state === 'matched') {
      return r.link_id == null ? (
        <span className="adk-muted">Entered on the desk</span>
      ) : (
        <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => setUnlinking(r)}>
          Remove match
        </button>
      )
    }
    if (r.state === 'ignored') {
      return (
        <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => void run(r.id, () => setInboxPaymentIgnored(r.id, false, null), 'Payment is back in Unmatched')}>
          Bring back
        </button>
      )
    }
    const s = r.suggestion
    const e = r.entry
    const verify = e && e.others === 0 && e.reasons?.some((x) => x === 'Phone' || x === 'Name')
    // With a receipt of this amount on the desk, a one-click post could count the money twice.
    const oneClick = !e && s && s.others === 0 && r.amount <= (s.due ?? 0) + 1 && (s.score ?? 0) >= 60
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {verify && (
          <button
            type="button"
            className="btn btn--sm btn--primary"
            disabled={busy}
            onClick={() => void run(r.id, () => verifyInboxEntry(r.id, e.kind, e.line_id, null), `${inr(r.amount)} matched to the entry of ${e.reg_number || e.job_card_no}`)}
          >
            {busy ? 'Saving…' : 'Verify'}
          </button>
        )}
        {oneClick && (
          <button
            type="button"
            className="btn btn--sm btn--primary"
            disabled={busy}
            onClick={() => void run(r.id, () => linkInboxPayment(r.id, s.kind, s.id, null), `${inr(r.amount)} posted on ${s.reg_number || s.job_card_no}`)}
          >
            {busy ? 'Posting…' : 'Post'}
          </button>
        )}
        <button type="button" className={`btn btn--sm ${oneClick || verify ? '' : 'btn--primary'}`} disabled={busy} onClick={() => setMatching(r)}>
          {verify ? 'Other match' : oneClick ? 'Other file' : s || e ? 'Check and match' : 'Match'}
        </button>
        <button type="button" className="linkbtn linkbtn--sm" disabled={busy} onClick={() => void run(r.id, () => setInboxPaymentIgnored(r.id, true, null), 'Marked as not a service payment')}>
          Not service
        </button>
      </div>
    )
  }

  const sync = data?.sync
  return (
    <>
      <div className="brx-recov-kpis" style={{ marginBottom: 12 }}>
        <Kpi label="Unmatched payments" value={data ? (data.counts.open ?? 0) : '—'} />
        <Kpi label="Unmatched amount" value={data ? inr(data.amounts?.open ?? 0) : '—'} />
        <Kpi label="Last UPI payment" value={when(data?.latest?.upi)} />
        <Kpi label="Last card payment" value={when(data?.latest?.card)} />
      </div>
      {sync?.last_error ? (
        <div className="brx-settle-banner is-error" style={{ marginBottom: 10 }}>
          Sync with the Sales payments has a problem: {sync.last_error}. Last good sync {when(sync.last_ok_at)}.
        </div>
      ) : (
        sync && (
          <div className="adk-muted" style={{ marginBottom: 8 }}>
            Synced from Sales every 30 seconds. Last sync {when(sync.last_ok_at)}. Card payments come when the bank file is uploaded in Sales.
          </div>
        )
      )}
      {view}
      <div className="adk-chips-row">
        <FilterChips
          options={PAYMENT_STATES}
          value={state}
          counts={data?.counts}
          onChange={(v) => {
            setState(v)
            setPage(0)
          }}
        />
        <span style={{ width: 12 }} />
        <FilterChips
          options={METHODS}
          value={method}
          onChange={(v) => {
            setMethod(v)
            setPage(0)
          }}
        />
        <SearchBox value={search} onChange={setSearch} placeholder="Search reference, payer, phone, amount" />
      </div>
      <ListPanel error={error} loading={!data} empty={data?.rows.length === 0} emptyText="Nothing here." total={data?.total ?? 0} page={page} setPage={setPage}>
        <thead>
          <tr>
            <th>Received</th>
            <th style={right}>Amount</th>
            <th>Payer</th>
            <th>Reference</th>
            <th>File</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {data?.rows.map((r) => {
            const file = r.used ?? r.entry ?? r.suggestion
            return (
              <tr key={r.id}>
                <td>
                  <div>{when(r.received_at)}</div>
                  <div className="adk-muted">{r.method === 'CARD' ? `Card${r.card_network ? ` · ${r.card_network}` : ''}` : r.method || 'UPI'}</div>
                </td>
                <td style={right}>
                  <strong>{inr(r.amount)}</strong>
                </td>
                <td>
                  <div>{r.payer_name || r.masked_card || '—'}</div>
                  <div className="adk-muted">{[r.payer_phone, r.payer_vpa].filter(Boolean).join(' · ')}</div>
                </td>
                <td>
                  <div>{r.source_ref || r.reference_no || '—'}</div>
                  <div className="adk-muted">{r.method === 'CARD' ? `Auth ${r.auth_code || '—'}` : r.source_ref ? r.reference_no : ''}</div>
                </td>
                <td>
                  {file ? (
                    <FileCell file={file}>
                      {r.entry && !r.used && (
                        <div style={{ fontSize: 12, color: '#166534' }}>
                          Already on the desk {day(r.entry.paid_on)} · same {r.entry.reasons?.join(', ').toLowerCase()}
                          {r.entry.others > 0 ? ` · ${r.entry.others} more possible` : ''}
                        </div>
                      )}
                      {r.suggestion && !r.entry && !r.used && (
                        <div style={{ fontSize: 12, color: '#166534' }}>
                          Due {inr(file.due)} · same {r.suggestion.reasons?.join(', ').toLowerCase()}
                          {r.suggestion.others > 0 ? ` · ${r.suggestion.others} more possible` : ''}
                        </div>
                      )}
                      {r.used && (
                        <div className="adk-muted">
                          {r.used_by || '—'} · {when(r.used_at)}
                        </div>
                      )}
                    </FileCell>
                  ) : (
                    <span className="adk-muted">{r.state === 'ignored' ? r.ignore_reason : 'No likely file'}</span>
                  )}
                  {r.conflict && <div style={{ color: '#b91c1c', fontSize: 12 }}>Also linked in Sales, check</div>}
                </td>
                <td>{actions(r)}</td>
              </tr>
            )
          })}
        </tbody>
      </ListPanel>
      {matching && <LinkPaymentModal row={matching} flash={flash} onDone={() => void load()} onClose={() => setMatching(null)} />}
      {unlinking && (
        <ReasonModal
          title="Remove match"
          text={
            unlinking.link_posted === false
              ? `The receipt typed on ${unlinking.used?.reg_number || 'the file'} stays. The payment goes back to Unmatched.`
              : `The receipt of ${inr(unlinking.amount)} on ${unlinking.used?.reg_number || 'the file'} is reversed and the payment goes back to Unmatched.`
          }
          action="Remove match"
          onSubmit={(reason) => run(unlinking.id, () => unlinkInboxPayment(unlinking.link_id as number, reason), 'Match removed')}
          onClose={() => setUnlinking(null)}
        />
      )}
    </>
  )
}

// ── Page section ────────────────────────────────────────────────────────────

const TABS = [
  ['do', 'DO'],
  ['disbursements', 'Disbursements'],
  ['payments', 'UPI + Credit card'],
] as const

export default function PaymentInboxTab({ flash, reloadKey }: TabProps) {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('do')
  return (
    <div>
      <div className="adk-tabs" role="tablist" aria-label="Payment Inbox">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={`adk-tab ${tab === key ? 'is-active' : ''}`} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'do' && <DoTab flash={flash} reloadKey={reloadKey} />}
      {tab === 'disbursements' && <DisbursementsTab flash={flash} reloadKey={reloadKey} />}
      {tab === 'payments' && <PaymentsTab flash={flash} reloadKey={reloadKey} />}
    </div>
  )
}
