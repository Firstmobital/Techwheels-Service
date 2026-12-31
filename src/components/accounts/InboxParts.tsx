/** Building blocks shared by the Payment Inbox screens. */
import { useEffect, useState, type ReactNode } from 'react'
import type { InboxFile } from '../../lib/api/paymentInbox'
import { claimsText } from '../../lib/paymentDifference'
import { inr } from './format'
import { errorText } from './inboxFormat'
import Portal from './Portal'

const right = { textAlign: 'right' } as const

export function FileCell({ file, children }: { file: InboxFile | null; children?: ReactNode }) {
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

export function Modal({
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

export function DetailRows({ rows }: { rows: [string, ReactNode][] }) {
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

/** Suggested rows first; typing searches every row. */
export function PickList<T>({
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

export function Same({ reasons }: { reasons?: string[] }) {
  return reasons && reasons.length > 0 ? <span style={{ fontSize: 12, color: '#166534' }}>Same: {reasons.join(', ')}</span> : null
}

const fileKey = (f: InboxFile) => `${f.kind}-${f.id}`

export function FilePicker(props: { fetcher: (search: string) => Promise<InboxFile[]>; initial: InboxFile | null; selected: InboxFile | null; onSelect: (f: InboxFile) => void }) {
  return (
    <PickList {...props} idOf={fileKey} label="Search files" placeholder="Search car no., claim no., job card, customer, invoice" emptyText="No likely file. Search above.">
      {(f) => (
        <>
          <span style={{ flex: 1 }}>
            <FileCell file={f} />
            {f.kind === 'bodyshop' && <div className="adk-muted">Claim {claimsText(f) || 'not written'}</div>}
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
