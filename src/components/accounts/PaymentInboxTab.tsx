import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import './accountsDesk.css'
import { downloadCSV } from '../../lib/exportUtils'
import { cents, claimOnFile, claimsText, difference, explains, ownPart, partAmount, partWarning, plain, restHere, splitsCsv, toHold } from '../../lib/paymentDifference'
import { DoMailLink } from './DoMailLink'
import { CarClaims, RowClaims } from './InboxClaims'
import { MailModal } from './InboxMail'
import { DetailRows, FileCell, FilePicker, Modal, PickList, Same } from './InboxParts'
import { day, errorText, when } from './inboxFormat'
import { DifferenceChoice, PostHeldModal, Sure, type Plan } from './PaymentDifference'
import {
  applyClearMatches,
  applyInboxDo,
  disbursementCandidates,
  dismissInboxDo,
  doCandidates,
  entryCandidates,
  getInboxFileDetail,
  linkInboxPayment,
  listClearMatches,
  listInboxDisbursements,
  listInboxDos,
  listInboxEntries,
  listInboxPayments,
  listInboxSplits,
  markInboxDisbursementOnFile,
  paymentCandidates,
  paymentEntries,
  postInboxDisbursement,
  postInboxSplit,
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
  type FileDoMail,
  type InboxEntry,
  type InboxFile,
  type InboxFileDetail,
  type InboxList,
  type InboxPayment,
  type PaymentRow,
  type PaymentState,
  type SplitRules,
} from '../../lib/api/paymentInbox'
import { inr } from './format'

const PAGE = 50
const REFRESH_MS = 60_000

type Flash = (msg: string, ok?: boolean) => void
type TabProps = { flash: Flash; reloadKey?: number }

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

function Compare({ mail, file }: { mail: string | null | undefined; file: string | null | undefined }) {
  if (!mail || !file) return <>{file || '—'}</>
  const same = plain(mail) === plain(file)
  return (
    <>
      {file} <span style={{ color: same ? '#166534' : '#b91c1c', fontSize: 12 }}>{same ? '✓ same as mail' : `mail says ${mail}`}</span>
    </>
  )
}

function ClaimCompare({ mail, file }: { mail: string | null; file: InboxFileDetail }) {
  return claimOnFile(mail, file) === 'second' ? (
    <>
      {claimsText(file)} <span style={{ color: '#166534', fontSize: 12 }}>✓ second claim is same as mail</span>
    </>
  ) : (
    <Compare mail={mail} file={claimsText(file)} />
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

  /** The mail is for a second claim of this file: its DO comes on top of the first one. */
  const onTop = d != null && changes && old != null && old > 0 && row.amount != null && claimOnFile(row.claim_no, d) === 'second' ? cents(old + row.amount) : null

  function pick(f: InboxFile) {
    setFile(f)
    setReplace(false)
    setAmount(row.amount != null ? String(row.amount) : '')
    setError(null)
  }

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
            onSelect={pick}
          />
        )}
        {file && !d && !error && <div className="brx-settle-status">Loading the file…</div>}
        {(file != null || row.vehicle) && (
          <CarClaims
            claimNo={row.claim_no}
            vehicle={row.vehicle}
            file={d}
            onSaved={(f, mode) => {
              setDetail((x) => (x && x.id === f.id ? { ...x, claim_no: f.claim_no, other_claims: f.other_claims } : x))
              flash(mode === 'remove' ? 'Second claim no. taken off the file' : 'Claim no. saved on the file')
              onDone()
            }}
            onPick={(id) => {
              getInboxFileDetail(id)
                .then((f) => pick(f))
                .catch((e) => setError(errorText(e)))
            }}
          />
        )}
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
                  ['Claim no.', <ClaimCompare key="n" mail={row.claim_no} file={d} />],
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
        {onTop != null && value !== onTop && (
          <div style={{ marginTop: 10 }}>
            This is the DO of the second claim. The file now has {inr(old)} for the first one.{' '}
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => {
                setAmount(String(onTop))
                setReplace(false)
              }}
            >
              Use both: {inr(onTop)}
            </button>
          </div>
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
                  {r.state !== 'dismissed' && <RowClaims claimNo={r.claim_no} file={r.card} carFiles={r.car_files} />}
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
  { value: 'held', label: 'On hold' },
  { value: 'posted', label: 'Posted' },
  { value: 'no_file', label: 'No file' },
]

const DISBURSEMENT_BADGE: Record<DisbursementState, { text: string; color: string }> = {
  posted: { text: 'Posted', color: '#166534' },
  not_posted: { text: 'Not on the file yet', color: '#b45309' },
  check: { text: 'Check: may be on the file', color: '#b45309' },
  no_file: { text: 'No file', color: '#64748b' },
  held: { text: 'Partly on hold', color: '#b45309' },
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const money = (v: number) => (v > 0 ? String(v) : '')

/** rules: undefined until the database can split a payment; then a difference is only warned about, as before. */
function PostDisbursementModal({ row, rules, flash, onDone, onClose }: { row: DisbursementRow; rules?: SplitRules; flash: Flash; onDone: () => void; onClose: () => void }) {
  const part = row.posted_amount > 0
  /** The payment's file is fully paid, but some of the payment is on no file. */
  const restOnly = (row.rest_amount ?? 0) > 0
  const [file, setFile] = useState<InboxFile | null>(part && !restOnly ? null : row.card)
  const [detail, setDetail] = useState<InboxFileDetail | null>(null)
  const [picking, setPicking] = useState((part && !restOnly) || row.card == null)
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
  const [doMail, setDoMail] = useState<FileDoMail | null>(null)
  const [plan, setPlan] = useState<Plan>({ where: null, parts: [], reason: '' })
  const [sure, setSure] = useState(false)
  /** Only when the insurer paid less than the DO. */
  const [writeOff, setWriteOff] = useState(false)
  const [offReason, setOffReason] = useState('')
  const fetcher = useCallback((q: string) => disbursementCandidates(row.event_id, q), [row.event_id])
  const fileId = file?.id ?? null
  const filled = useRef(false)

  useEffect(() => {
    if (fileId == null) return
    let live = true
    getInboxFileDetail(fileId)
      .then((d) => {
        if (!live) return
        setDetail(d)
        // The rest of a payment goes on its own file as long as the insurer still owes it there.
        if (!restOnly || filled.current || d.id !== row.card?.id) return
        filled.current = true
        const onlyGst = row.gst_amount != null && row.gst_amount === row.net_amount
        const fill = restHere({ rest: row.rest_amount ?? 0, due: d.insurance_due ?? 0, onlyGst, tds: row.tds_amount, utr: row.utr ?? '', lines: d.insurance_lines ?? [] })
        setMain(money(fill.main))
        setGst(money(fill.gst))
        setTds(money(fill.tds))
      })
      .catch((e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [fileId, restOnly, row])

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
  const least = cents(onFile + received + t)
  const total = typedTotal !== '' ? Number(typedTotal) || 0 : Math.max(cents(least + (row.gst_separate ? (row.gst_amount ?? 0) : 0)), d?.do_amount ?? 0)
  const short = noDo && total < least - 1
  const due = noDo ? cents(total - onFile) : (d?.insurance_due ?? 0)
  const customerLeft = d != null && d.invoice_amount != null ? d.invoice_amount - (noDo ? total : (d.do_amount ?? 0)) - d.customer_paid : null
  const delivers = d != null && noDo && d.step === 9 && !d.delivered_at && customerLeft != null && customerLeft <= 0

  // What does not fit this file, and where it goes. Without a DO there is nothing to compare with: the total is typed above.
  const diff = difference({ left, main: m, gst: g, tds: t, due })
  const split = rules != null && d != null && !noDo && diff.amount > 0
  const mustChoose = diff.excess > 1
  const where = split ? (plan.where ?? (mustChoose || restOnly ? null : 'open')) : null
  const parts = where === 'other' ? plan.parts : []
  const hold = where === 'other' ? toHold(diff.amount, parts.map(partAmount)) : where === 'hold' ? diff.amount : 0
  const out = cents(parts.reduce((a, p) => a + partAmount(p), 0) + hold)
  const own = where === 'this' || where === 'other' || where === 'hold' ? ownPart(left, g, out) : { main: m, gst: g }
  const ownReceived = cents(own.main + own.gst)
  const moved = cents(out - hold)
  const partsReady = parts.every((p) => p.detail != null && partAmount(p) > 0 && !partWarning(p.detail, partAmount(p), reference, inr)?.block)
  const twice = new Set(parts.map((p) => p.file?.id)).size < parts.length
  const splitError =
    where !== 'other'
      ? null
      : twice
        ? 'The same file is chosen twice.'
        : moved > left
          ? `Only ${inr(left)} of this payment is left.`
          : rules && !rules.is_admin && moved > rules.admin_above
            ? `More than ${inr(rules.admin_above)} of one payment on other files needs an admin.`
            : null
  const shortBy = rules != null && d != null && !noDo && !row.gst_separate && !split ? diff.short : 0
  const canWriteOff = shortBy > 1 && (rules?.is_admin || shortBy * 100 <= (d?.do_amount ?? 0))
  const off = writeOff && canWriteOff

  const warning =
    !d || ownReceived <= 0
      ? null
      : lines.some((l) => utr.length >= 6 && plain(l.reference).includes(utr))
        ? restOnly
          ? null
          : 'This UTR is already on the file.'
        : lines.some((l) => (l.component === 'MAIN' && own.main > 0 && Math.abs(l.amount - own.main) <= 1) || (l.component === 'GST' && own.gst > 0 && Math.abs(l.amount - own.gst) <= 1))
          ? 'The same amount is already on the file.'
          : noDo
            ? d.invoice_amount != null && total > d.invoice_amount + 1
              ? `The insurer total is more than the invoice of ${inr(d.invoice_amount)}.`
              : null
            : ownReceived + t > due + 1 && !split
              ? `The insurer owes only ${inr(due)} on this file.`
              : null
  const isSplit = where === 'other' || where === 'hold'
  /** The payment counts as posted, so the server wants to know why more of it is posted. */
  const askWhy = restOnly && !isSplit && where !== 'this'
  const doubts = isSplit && (warning != null || parts.some((p) => p.detail && partWarning(p.detail, partAmount(p), reference, inr)))
  const why = where === 'this' || isSplit ? plan.reason.trim() : reason.trim()
  const ready =
    d != null &&
    !short &&
    m >= 0 &&
    g >= 0 &&
    t >= 0 &&
    Boolean(date) &&
    (ownReceived > 0 || (isSplit && moved > 0) || (isSplit && restOnly)) &&
    (!(warning || askWhy) || Boolean(why)) &&
    (!split || (where != null && (where === 'open' || Boolean(why)))) &&
    (!isSplit || (partsReady && !splitError && (!doubts || sure))) &&
    (!off || Boolean(offReason.trim()))
  // The insurer's and the customer's money together, once this is posted here.
  const overInvoice = d != null && where === 'this' && d.invoice_amount != null ? cents(onFile + ownReceived + t + d.customer_paid - d.invoice_amount) : 0

  function pick(f: InboxFile) {
    setFile(f)
    setReason('')
    setTypedTotal('')
    setPlan({ where: null, parts: [], reason: '' })
    setSure(false)
    setWriteOff(false)
    setError(null)
  }

  async function submit() {
    if (!d) return
    setBusy(true)
    setError(null)
    const v = { main: own.main, gst: own.gst, tds: ownReceived > 0 ? t : 0, date, reference: reference.trim(), reason: why, insurerTotal: noDo && ownReceived > 0 ? total : null }
    try {
      if (isSplit || off) {
        await postInboxSplit(row.event_id, d.id, v, {
          parts: parts.map((p) => ({ card_id: p.file?.id as number, amount: partAmount(p) })),
          hold,
          writeOff: off ? offReason.trim() : '',
          confirm: isSplit ? sure : Boolean(why),
        })
      } else {
        await postInboxDisbursement(row.event_id, d.id, v)
      }
      const done = [
        ownReceived > 0 && `${inr(ownReceived)} posted on ${d.reg_number || d.job_card_no}`,
        moved > 0 && `${inr(moved)} on ${parts.map((p) => p.file?.reg_number || p.file?.job_card_no).join(', ')}`,
        hold > 0 && `${inr(hold)} on hold`,
      ]
      flash(done.filter(Boolean).join(' · '))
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
              {busy ? 'Saving…' : ownReceived + moved > 0 ? `Confirm and post ${inr(ownReceived + moved)}` : 'Confirm'}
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
            onSelect={pick}
          />
        )}
        {file && !d && !error && <div className="brx-settle-status">Loading the file…</div>}
        {(file != null || row.vehicle) && (
          <CarClaims
            claimNo={row.claim_no}
            vehicle={row.vehicle}
            file={d}
            onSaved={(f, mode) => {
              setDetail((x) => (x && x.id === f.id ? { ...x, claim_no: f.claim_no, other_claims: f.other_claims } : x))
              flash(mode === 'remove' ? 'Second claim no. taken off the file' : 'Claim no. saved on the file')
              onDone()
            }}
            onPick={(id) => {
              getInboxFileDetail(id)
                .then((f) => pick(f))
                .catch((e) => setError(errorText(e)))
            }}
          />
        )}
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
                    ['Claim no.', <ClaimCompare key="n" mail={row.claim_no} file={d} />],
                  ]}
                />
              </section>
              <section>
                <h4 style={{ margin: '6px 0 2px' }}>Insurer money on this file</h4>
                <DetailRows
                  rows={[
                    ['Invoice', d.invoice_amount != null ? inr(d.invoice_amount) : 'Not billed yet'],
                    ['DO', d.do_amount == null ? 'Not received' : d.do_from_payment ? `${inr(d.do_amount)} · from insurer payment` : inr(d.do_amount)],
                    ['DO check', <DoMailLink key={`m${d.id}`} cardId={d.id} doAmount={d.do_amount} onInfo={setDoMail} />],
                    ...lines.map((l, i): [string, ReactNode] => [
                      `${l.component} · ${day(l.date)}`,
                      <span key={i}>
                        {inr(l.amount)} <span className="adk-muted">{l.reference || 'no UTR'}</span>
                        {l.note && <div className="adk-muted">{l.note}</div>}
                      </span>,
                    ]),
                    ...(!noDo && onFile > (d.do_amount ?? 0) + 1 ? ([['Above the DO', <strong key="a" style={{ color: '#b45309' }}>{inr(cents(onFile - (d.do_amount ?? 0)))}</strong>]] as [string, ReactNode][]) : []),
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
            {split && (
              <DifferenceChoice
                row={row}
                file={d}
                amount={diff.amount}
                mustChoose={mustChoose}
                tdsInDo={explains(doMail?.mail?.tds, diff.amount)}
                utr={reference}
                plan={{ ...plan, where }}
                onChange={(change) => {
                  setPlan(change)
                  setSure(false)
                }}
              />
            )}
            <div style={{ marginTop: 8 }}>
              On {d.reg_number || d.job_card_no}: Main {inr(own.main)}
              {own.gst > 0 && ` + GST ${inr(own.gst)}`} + TDS {inr(ownReceived > 0 ? t : 0)} = <strong>{inr(cents(ownReceived + (ownReceived > 0 ? t : 0)))}</strong>. Insurer will still owe{' '}
              <strong>{inr(Math.max(cents(due - ownReceived - t), 0))}</strong>.
              {moved > 0 && ` On other files: ${inr(moved)}.`}
              {hold > 0 && ` On hold: ${inr(hold)}.`}
            </div>
            {splitError && <div style={{ color: '#b91c1c', fontSize: 12.5 }}>{splitError}</div>}
            {overInvoice > 1 && (
              <div style={{ color: '#b45309', fontSize: 12.5 }}>
                The insurer and the customer together will then have paid {inr(overInvoice)} more than the invoice. Check whether the customer gets it back; nothing changes by itself.
              </div>
            )}
            {shortBy > 1 && (
              <div style={{ marginTop: 10, padding: 12, border: '1px solid var(--border)', borderRadius: 8 }}>
                <strong>{inr(shortBy)} less than what the insurer owes</strong>
                {t === 0 && explains(doMail?.mail?.tds, shortBy) != null && (
                  <div style={{ color: '#166534', fontSize: 12.5 }}>
                    The DO mail shows a TDS of {inr(explains(doMail?.mail?.tds, shortBy))}. If the insurer cut it, use it as TDS.{' '}
                    <button type="button" className="linkbtn linkbtn--sm" onClick={() => setTds(String(explains(doMail?.mail?.tds, shortBy)))}>
                      Use it
                    </button>
                  </div>
                )}
                <label style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <input type="radio" name="payment-short" checked={!off} onChange={() => setWriteOff(false)} />
                  The insurer will pay it later
                </label>
                <label style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <input type="radio" name="payment-short" checked={off} disabled={!canWriteOff} onChange={() => setWriteOff(true)} />
                  <span>It will not come: write it off{!canWriteOff && <span className="adk-muted"> (above 1% of the DO only an admin can)</span>}</span>
                </label>
                {off && <textarea className="inp" rows={2} aria-label="Reason for the write-off" placeholder="Reason (required)" value={offReason} onChange={(e) => setOffReason(e.target.value)} />}
              </div>
            )}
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
            {doubts && (
              <>
                {warning && <div style={{ color: '#b45309', fontSize: 12.5 }}>{warning}</div>}
                <Sure checked={sure} onChange={setSure} />
              </>
            )}
            {warning && where === 'this' && <div style={{ color: '#b45309', fontSize: 12.5 }}>{warning}</div>}
            {(warning || askWhy) && !isSplit && where !== 'this' && (
              <label className="brx-field" style={{ marginTop: 10 }}>
                <span className="brx-field-label" style={{ color: '#b45309' }}>
                  {warning ? `${warning}${warning.startsWith('The insurer total') ? ' Check the total.' : ' If it is this payment, close this and press “Already on the file”.'} Reason to post it anyway (required)` : 'Reason (required)'}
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
  const [holding, setHolding] = useState<DisbursementRow | null>(null)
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

  /** For Busy: one row for each file of a split payment. */
  async function splitsFile() {
    const from = new Date()
    from.setMonth(from.getMonth() - 3)
    try {
      const rows = await listInboxSplits(from.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), today())
      if (rows.length === 0) flash('No split payments in the last 3 months')
      else downloadCSV(`\ufeff${splitsCsv(rows)}`, `split-payments-${today()}.csv`)
    } catch (e) {
      flash(errorText(e), false)
    }
  }

  function actions(r: DisbursementRow) {
    if (!canModify) return null
    const undo = r.action_id != null && (
      <button type="button" className="linkbtn linkbtn--sm" onClick={() => setAsking({ row: r, undo: true })}>
        Undo
      </button>
    )
    if (r.state === 'held')
      return (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn--sm btn--primary" onClick={() => setHolding(r)}>
            Post held amount
          </button>
          {undo}
        </div>
      )
    if (r.state === 'posted' && (r.rest_amount ?? 0) > 0)
      return (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn--sm" onClick={() => setPosting(r)}>
            Post the other {inr(r.rest_amount)}
          </button>
          {undo}
        </div>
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
        {data?.split && (
          <button type="button" className="linkbtn linkbtn--sm" onClick={() => void splitsFile()}>
            Split payments, 3 months (Excel)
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
                {!r.is_batch && <RowClaims claimNo={r.claim_no} file={r.card} carFiles={r.car_files} />}
              </td>
              <td>
                <strong style={{ color: DISBURSEMENT_BADGE[r.state].color }}>{DISBURSEMENT_BADGE[r.state].text}</strong>
                {r.action && (
                  <div className="adk-muted">
                    {r.action === 'on_file' ? 'Closed by' : `${inr(r.posted_amount)} posted by`} {r.action_by || '—'}
                  </div>
                )}
                {r.parts?.map((p, i) => (
                  <div key={i} className="adk-muted">
                    {inr(p.amount)} of it on {p.reg_number || p.job_card_no}
                  </div>
                ))}
                {(r.held_amount ?? 0) > 0 && (
                  <div style={{ color: '#b45309', fontSize: 12 }}>
                    {inr(r.held_amount)} on hold{r.held_note ? `: ${r.held_note}` : ''}
                  </div>
                )}
                {(r.rest_amount ?? 0) > 0 && <div style={{ color: '#b45309', fontSize: 12 }}>{inr(r.rest_amount)} is on no file</div>}
              </td>
              <td>{actions(r)}</td>
            </tr>
          ))}
        </tbody>
      </ListPanel>
      {mailId != null && <MailModal eventId={mailId} onClose={() => setMailId(null)} />}
      {clearing && <ClearMatchesModal flash={flash} onDone={() => void load()} onClose={() => setClearing(false)} />}
      {holding && <PostHeldModal row={holding} flash={flash} onDone={() => void load()} onClose={() => setHolding(null)} />}
      {posting && <PostDisbursementModal row={posting} rules={data?.split} flash={flash} onDone={() => void load()} onClose={() => setPosting(null)} />}
      {asking &&
        (asking.undo ? (
          <ReasonModal
            title="Undo"
            text={
              asking.row.action === 'on_file'
                ? 'The payment goes back to the list. No file is changed.'
                : asking.row.parts?.length || asking.row.held_amount
                  ? `The whole split is taken back: ${[asking.row.card?.reg_number, ...(asking.row.parts ?? []).map((p) => p.reg_number || p.job_card_no)].filter(Boolean).join(', ')}${asking.row.held_amount ? ' and the amount on hold' : ''}. The payment goes back to the list.`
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
