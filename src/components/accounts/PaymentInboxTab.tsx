import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import './accountsDesk.css'
import {
  applyInboxDo,
  dismissInboxDo,
  doCandidates,
  linkInboxPayment,
  listInboxDisbursements,
  listInboxDos,
  listInboxPayments,
  paymentCandidates,
  setInboxPaymentIgnored,
  undoInboxDo,
  unlinkInboxPayment,
  type DisbursementRow,
  type DisbursementState,
  type DoRow,
  type DoState,
  type InboxFile,
  type InboxList,
  type PaymentRow,
  type PaymentState,
} from '../../lib/api/paymentInbox'
import { inr } from './format'
import Portal from './Portal'

const PAGE = 50
const REFRESH_MS = 30_000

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
        {file.kind === 'mechanical' ? 'Mechanical' : 'Bodyshop'} · {file.job_card_no || 'no JC'}
        {file.kind === 'bodyshop' && file.step ? ` · step ${file.step}` : ''}
      </div>
      {children}
    </>
  )
}

function MailCell({ at, subject, url, count }: { at: string; subject: string | null; url: string | null; count?: number }) {
  return (
    <>
      <div>{when(at)}</div>
      <div className="adk-muted" style={{ maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={subject ?? undefined}>
        {subject || '—'}
      </div>
      {url && (
        <a className="linkbtn linkbtn--sm" href={url} target="_blank" rel="noreferrer">
          Open mail
        </a>
      )}
      {count != null && count > 1 && <span className="adk-muted"> {count} mails</span>}
    </>
  )
}

function Modal({ title, busy, onClose, children, foot }: { title: string; busy: boolean; onClose: () => void; children: ReactNode; foot?: ReactNode }) {
  return (
    <Portal>
      <div className="modal-back" role="presentation" onClick={() => !busy && onClose()}>
        <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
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

/** Suggested files first; typing searches every file. */
function FilePicker({
  fetcher,
  initial,
  selected,
  onSelect,
}: {
  fetcher: (search: string) => Promise<InboxFile[]>
  initial: InboxFile | null
  selected: InboxFile | null
  onSelect: (f: InboxFile) => void
}) {
  const [search, setSearch] = useState('')
  const [files, setFiles] = useState<InboxFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const t = window.setTimeout(
      () => {
        fetcher(search.trim())
          .then((f) => {
            if (!live) return
            setFiles(f)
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

  const same = (a: InboxFile, b: InboxFile | null) => b != null && a.kind === b.kind && a.id === b.id
  const found = files ?? []
  const list = !search && initial && !found.some((f) => same(f, initial)) ? [initial, ...found] : found

  return (
    <div>
      <input
        className="inp"
        placeholder="Search car no., job card, customer, phone, invoice"
        aria-label="Search files"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      <div style={{ maxHeight: 280, overflowY: 'auto', margin: '8px 0', border: '1px solid var(--border)', borderRadius: 8 }}>
        {files == null && !error ? (
          <div className="brx-settle-status">Loading…</div>
        ) : list.length === 0 ? (
          <div className="brx-settle-status">{search ? 'No file found.' : 'No likely file. Search above.'}</div>
        ) : (
          list.map((f) => (
            <label
              key={`${f.kind}-${f.id}`}
              style={{ display: 'flex', gap: 10, padding: '8px 10px', cursor: 'pointer', borderBottom: '1px solid var(--border)', alignItems: 'flex-start' }}
            >
              <input type="radio" name="inbox-file" style={{ marginTop: 4 }} checked={same(f, selected)} onChange={() => onSelect(f)} />
              <span style={{ flex: 1 }}>
                <FileCell file={f} />
                {f.reasons && f.reasons.length > 0 && <span style={{ fontSize: 12, color: '#166534' }}>Same: {f.reasons.join(', ')}</span>}
              </span>
              <span style={{ ...right, fontSize: 12.5 }}>
                {f.invoice_amount != null && <div>Invoice {inr(f.invoice_amount)}</div>}
                {f.do_amount != null && <div>DO {inr(f.do_amount)}</div>}
                {f.due != null && <div>Customer due {inr(f.due)}</div>}
              </span>
            </label>
          ))
        )}
      </div>
    </div>
  )
}

// ── DO ──────────────────────────────────────────────────────────────────────

const DO_STATES: { value: DoState | 'all'; label: string }[] = [
  { value: 'to_apply', label: 'To apply' },
  { value: 'differs', label: 'Amount differs' },
  { value: 'no_file', label: 'No file' },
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

function ApplyDoModal({ row, flash, onDone, onClose }: { row: DoRow; flash: Flash; onDone: () => void; onClose: () => void }) {
  const [file, setFile] = useState<InboxFile | null>(row.card)
  const [amount, setAmount] = useState(row.amount != null ? String(row.amount) : '')
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fetcher = useCallback((q: string) => doCandidates(row.do_key, q), [row.do_key])

  const value = Number(amount)
  const old = file?.do_amount ?? null
  const changes = old != null && Math.abs(old - value) > 0.5

  async function submit() {
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      await applyInboxDo(row, file.id, value, changes && replace)
      flash(`DO of ${inr(value)} applied to ${file.reg_number || file.job_card_no}`)
      onDone()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Apply DO · ${row.insurer || 'Insurer'} · ${row.claim_no || row.vehicle || ''}`}
      busy={busy}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" disabled={busy || !file || !(value > 0) || (changes && !replace)} onClick={() => void submit()}>
            {busy ? 'Saving…' : 'Apply DO'}
          </button>
        </>
      }
    >
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      <FilePicker
        fetcher={fetcher}
        initial={row.card}
        selected={file}
        onSelect={(f) => {
          setFile(f)
          setReplace(false)
        }}
      />
      <label className="brx-field">
        <span className="brx-field-label">DO amount (₹)</span>
        <input className="inp" type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      {row.amount == null && <div className="adk-muted">The amount could not be read from this mail. Open the mail and type it.</div>}
      {row.amount_tier === 6 && <div style={{ color: '#b45309', fontSize: 12.5 }}>The mail gives only an assessment figure. Check the DO before applying.</div>}
      {changes && value > 0 && (
        <label style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          Replace the DO of {inr(old)} on this file with {inr(value)}
        </label>
      )}
    </Modal>
  )
}

function DoTab({ flash, reloadKey }: TabProps) {
  const [state, setState] = useState<DoState | 'all'>('to_apply')
  const fetcher = useCallback((q: string, p: number) => listInboxDos(state, q, p, PAGE), [state])
  const { data, error, load, search, setSearch, page, setPage } = useInboxList(fetcher, reloadKey)
  const [picking, setPicking] = useState<DoRow | null>(null)
  const [dismissing, setDismissing] = useState<DoRow | null>(null)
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
    const { card, amount } = r
    const oneClick = r.state === 'to_apply' && card && amount != null && r.amount_tier !== 6 && matchNote(r).sure
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {oneClick ? (
          <>
            <button
              type="button"
              className="btn btn--sm btn--primary"
              disabled={busy}
              onClick={() => void run(r.do_key, () => applyInboxDo(r, card.id, amount, false), `DO of ${inr(amount)} applied to ${card.reg_number || card.job_card_no}`)}
            >
              {busy ? 'Applying…' : `Apply ${inr(amount)}`}
            </button>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => setPicking(r)}>
              Other file
            </button>
          </>
        ) : (
          <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => setPicking(r)}>
            {r.state === 'no_file' ? 'Choose file' : 'Check and apply'}
          </button>
        )}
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
                  <MailCell at={r.mail_at} subject={r.subject} url={r.mail_url} count={r.mail_count} />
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
                  <FileCell file={r.card}>
                    {r.card && r.match_score != null && r.state !== 'dismissed' && (
                      <div style={{ fontSize: 12, color: note.sure ? '#166534' : '#b45309' }}>{note.text}</div>
                    )}
                  </FileCell>
                </td>
                <td style={right}>
                  <div>DO {inr(r.card?.do_amount)}</div>
                  <div className="adk-muted">Invoice {inr(r.card?.invoice_amount)}</div>
                </td>
                <td>{actions(r)}</td>
              </tr>
            )
          })}
        </tbody>
      </ListPanel>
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
  { value: 'posted', label: 'Posted' },
  { value: 'no_file', label: 'No file' },
]

const DISBURSEMENT_BADGE: Record<DisbursementState, { text: string; color: string }> = {
  posted: { text: 'Posted', color: '#166534' },
  not_posted: { text: 'Not on the file yet', color: '#b45309' },
  no_file: { text: 'No file', color: '#64748b' },
}

function DisbursementsTab({ reloadKey }: { reloadKey?: number }) {
  const [state, setState] = useState<DisbursementState | 'all'>('all')
  const fetcher = useCallback((q: string, p: number) => listInboxDisbursements(state, q, p, PAGE), [state])
  const { data, error, search, setSearch, page, setPage } = useInboxList<DisbursementRow, DisbursementState>(fetcher, reloadKey)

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
          </tr>
        </thead>
        <tbody>
          {data?.rows.map((r) => (
            <tr key={r.event_id}>
              <td>
                <MailCell at={r.mail_at} subject={r.subject} url={r.mail_url} />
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
              </td>
            </tr>
          ))}
        </tbody>
      </ListPanel>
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
  const [file, setFile] = useState<InboxFile | null>(row.suggestion)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fetcher = useCallback((q: string) => paymentCandidates(row.id, q), [row.id])
  const over = file != null && row.amount > (file.due ?? 0) + 1

  async function submit() {
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      await linkInboxPayment(row.id, file.kind, file.id, reason.trim() || null)
      flash(`${inr(row.amount)} posted on ${file.reg_number || file.job_card_no}`)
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
          <button type="button" className="btn btn--primary" disabled={busy || !file || (over && !reason.trim())} onClick={() => void submit()}>
            {busy ? 'Saving…' : `Post ${inr(row.amount)}`}
          </button>
        </>
      }
    >
      <p className="adk-muted" style={{ marginTop: 0 }}>
        Files where the customer still has to pay.
      </p>
      {error && <div className="brx-settle-banner is-error">{error}</div>}
      <FilePicker fetcher={fetcher} initial={row.suggestion} selected={file} onSelect={setFile} />
      {over && (
        <label className="brx-field">
          <span className="brx-field-label">
            The payment is more than the {inr(file.due)} due. Reason (required)
          </span>
          <textarea className="inp" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
    </Modal>
  )
}

function PaymentsTab({ flash, reloadKey }: TabProps) {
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
    const oneClick = s && s.others === 0 && r.amount <= (s.due ?? 0) + 1 && (s.score ?? 0) >= 60
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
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
        <button type="button" className={`btn btn--sm ${oneClick ? '' : 'btn--primary'}`} disabled={busy} onClick={() => setMatching(r)}>
          {oneClick ? 'Other file' : s ? 'Check and match' : 'Match'}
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
            const file = r.used ?? r.suggestion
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
                      {r.suggestion && !r.used && (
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
          text={`The receipt of ${inr(unlinking.amount)} on ${unlinking.used?.reg_number || 'the file'} is reversed and the payment goes back to Unmatched.`}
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
      {tab === 'disbursements' && <DisbursementsTab reloadKey={reloadKey} />}
      {tab === 'payments' && <PaymentsTab flash={flash} reloadKey={reloadKey} />}
    </div>
  )
}
