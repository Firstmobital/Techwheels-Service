import { useEffect, useMemo, useState } from 'react'
import {
  captureDmsInvoice,
  fetchDmsInvoices,
  voidDmsCapture,
  type CashBookBranch,
  type DmsCapture,
  type DmsInvoiceList,
  type DmsInvoiceRow,
  type DmsInvoiceState,
} from '../../lib/api/cashBook'
import { formatDate, formatInr, money } from '../../lib/cashBook/core'
import { Field, FormShell, Modal } from './CashBookForms'

/**
 * DBL-0219: capture DMS invoices for a branch whose receipts come from the daily DMS sheet
 * (Ajmer Road, Shahpura). Only the cash part posts to the cash book.
 */

const PAGE = 100

const STATES: Array<[DmsInvoiceState | 'all', string]> = [
  ['pending', 'Pending'],
  ['captured', 'Captured'],
  ['flagged', 'Flagged'],
  ['cancelled', 'Cancelled'],
  ['no_charge', '₹0'],
  ['all', 'All'],
]

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}

function splitText(c: DmsCapture): string {
  const parts: string[] = []
  if (c.cash_amount) parts.push(`Cash ${formatInr(c.cash_amount)}`)
  if (c.upi_amount) parts.push(`UPI ${formatInr(c.upi_amount)}`)
  if (c.card_amount) parts.push(`Card ${formatInr(c.card_amount)}`)
  if (c.bank_amount) parts.push(`Bank ${formatInr(c.bank_amount)}`)
  if (c.credit_amount) parts.push(`Credit ${formatInr(c.credit_amount)}`)
  return parts.join(' + ')
}

function monthStart(iso: string, back = 0): string {
  const d = new Date(`${iso.slice(0, 7)}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() - back)
  return d.toISOString().slice(0, 10)
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function DmsCaptureView({ branch, today, canPost, refreshKey, onChanged }: {
  branch: CashBookBranch
  today: string
  canPost: boolean
  refreshKey: number
  onChanged: (msg: string) => void
}) {
  const [state, setState] = useState<DmsInvoiceState | 'all'>('pending')
  // Default: the whole current month (DBL-0220). Captured invoices never show as pending again.
  const [from, setFrom] = useState(() => monthStart(today))
  const [to, setTo] = useState('')
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const [page, setPage] = useState(0)
  const [data, setData] = useState<DmsInvoiceList | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [capturing, setCapturing] = useState<DmsInvoiceRow | null>(null)
  const [voiding, setVoiding] = useState<DmsInvoiceRow | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => { setPage(0) }, [state, from, to, debounced, branch.branch])

  useEffect(() => {
    let live = true
    setLoading(true)
    fetchDmsInvoices(branch.branch, { state, from: from || null, to: to || null, search: debounced || null, limit: PAGE, offset: page * PAGE })
      .then((r) => { if (live) { setData(r); setErr(null) } })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'Could not load the DMS invoices') })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [branch.branch, state, from, to, debounced, page, refreshKey])

  const s = data?.summary
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE))
  const periods: Array<[string, string, string]> = [
    ['This month', monthStart(today), ''],
    ['Last month', monthStart(today, 1), addDays(monthStart(today), -1)],
    ['Last 3 months', monthStart(today, 2), ''],
  ]
  const stale = s?.latest_invoice_date ? s.latest_invoice_date < addDays(today, -1) : true

  return (
    <div>
      <div className={`cb-dms-sheet ${stale ? 'is-stale' : ''}`} role="status">
        <strong>DMS sheet</strong>
        <span>Last upload {formatDateTime(s?.last_upload_at)}</span>
        <span>Latest invoice {s?.latest_invoice_date ? formatDate(s.latest_invoice_date) : '—'}</span>
        <span>{s?.invoice_count ?? 0} invoices {data ? `${formatDate(data.from)} – ${formatDate(data.to)}` : ''}</span>
        <span className="cb-dms-pending">{s?.pending_count ?? 0} pending · {formatInr(s?.pending_amount)}</span>
        {s?.flagged_count ? <span className="cb-neg">{s.flagged_count} flagged</span> : null}
        {stale ? <span className="cb-dms-stale">Yesterday's DMS sheet is not uploaded yet (Import → PSF Revenue Report (DMS)).</span> : null}
      </div>

      <div className="toolbar cb-toolbar">
        <div className="cb-seg" role="group" aria-label="Capture status">
          {STATES.map(([v, l]) => (
            <button key={v} type="button" className={`cb-seg__btn ${state === v ? 'is-on' : ''}`} aria-pressed={state === v} onClick={() => setState(v)}>
              {l}
              {v === 'pending' && s?.pending_count ? ` · ${s.pending_count}` : ''}
              {v === 'flagged' && s?.flagged_count ? ` · ${s.flagged_count}` : ''}
            </button>
          ))}
        </div>
        <div className="cb-seg" role="group" aria-label="Invoice period">
          {periods.map(([label, f, t]) => (
            <button key={label} type="button" className={`cb-seg__btn ${from === f && to === t ? 'is-on' : ''}`} aria-pressed={from === f && to === t}
              onClick={() => { setFrom(f); setTo(t) }}>{label}</button>
          ))}
        </div>
        <label className="cb-inline">Invoice from <input className="inp inp--compact" type="date" max={today} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="cb-inline">To <input className="inp inp--compact" type="date" max={today} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <input className="inp inp--compact grow" placeholder="Search invoice, vehicle, JC, customer" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}

      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead>
            <tr>
              <th>DMS invoice</th><th>Customer</th><th>Vehicle</th><th>Job card</th>
              <th className="text-right">Amount</th><th>Status</th><th />
            </tr>
          </thead>
          <tbody>
            {(data?.rows ?? []).map((r) => (
              <tr key={r.invoice_key} className={r.state === 'flagged' ? 'cb-dms-flagged' : ''}>
                <td className="mono">
                  <span className="strong">{r.invoice_number}</span>
                  <span className="cb-sub">{formatDate(r.invoice_date)}{r.sr_type ? ` · ${r.sr_type}` : ''}</span>
                </td>
                <td className="cb-wrap">
                  <span className="strong">{r.customer_name ?? '—'}</span>
                  {r.customer_mobile ? <span className="cb-sub">{r.customer_mobile}</span> : null}
                </td>
                <td>{r.vehicle_reg_no ? <span className="cb-veh">{r.vehicle_reg_no}</span> : null}</td>
                <td className="cb-small">{r.job_card_number ?? ''}</td>
                <td className="text-right num strong">{formatInr(r.invoice_amount)}</td>
                <td className="cb-wrap"><StateCell row={r} /></td>
                <td>
                  {canPost && r.state === 'pending' ? (
                    <button type="button" className="btn btn--sm btn--soft" onClick={() => setCapturing(r)}>Capture</button>
                  ) : null}
                  {canPost && r.capture && (r.state === 'captured' || r.state === 'flagged') ? (
                    <button type="button" className="btn btn--sm btn--quiet" onClick={() => setVoiding(r)}>Void</button>
                  ) : null}
                </td>
              </tr>
            ))}
            {!loading && data && data.rows.length === 0 ? (
              <tr><td colSpan={7} className="cb-empty">{state === 'pending' ? 'Nothing pending: every DMS invoice in this period is captured.' : 'No DMS invoices match these filters.'}</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="cb-pager">
        <span>{loading ? 'Loading… ' : ''}{data ? `${data.total} invoices · page ${page + 1} of ${pages}` : ''}</span>
        <span className="cb-pager__btns">
          <button type="button" className="btn btn--sm btn--ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <button type="button" className="btn btn--sm btn--ghost" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
        </span>
      </div>

      {capturing ? (
        <CaptureModal
          branch={branch}
          row={capturing}
          onClose={() => setCapturing(null)}
          onDone={(c) => {
            setCapturing(null)
            onChanged(c.voucher_no
              ? `${c.invoice_number} captured · ${c.voucher_no} cash ${formatInr(c.cash_amount)} posted · cash in hand ${formatInr(c.cash_in_hand)}`
              : `${c.invoice_number} captured · no cash part, nothing posted to the cash book`)
          }}
        />
      ) : null}
      {voiding?.capture ? (
        <VoidModal
          row={voiding}
          capture={voiding.capture}
          onClose={() => setVoiding(null)}
          onDone={(c) => {
            setVoiding(null)
            onChanged(`${c.invoice_number} capture voided${c.cash_amount ? ` · ${formatInr(c.cash_amount)} reversed` : ''} · capture it again with the right split`)
          }}
        />
      ) : null}
    </div>
  )
}

function StateCell({ row }: { row: DmsInvoiceRow }) {
  const c = row.capture
  if (row.state === 'pending') return <span className="cb-dms-chip is-pending">Pending capture</span>
  if (row.state === 'cancelled') return <span className="cb-dms-chip">Cancelled in DMS</span>
  if (row.state === 'no_charge') return <span className="cb-dms-chip">₹0 invoice</span>
  if (!c) return null
  return (
    <>
      <span className={`cb-dms-chip ${row.state === 'flagged' ? 'is-flagged' : 'is-done'}`}>
        {row.state === 'flagged' ? 'Flagged' : 'Captured'}
      </span>
      <span className="cb-sub">{splitText(c)}{c.voucher_no ? ` · ${c.voucher_no}` : ''}</span>
      {row.state === 'flagged' ? (
        <span className="cb-sub cb-neg">
          {row.is_cancelled ? 'Cancelled in DMS after capture.' : `DMS now shows ${formatInr(row.invoice_amount)}, captured against ${formatInr(c.invoice_amount)}.`} Void and capture again.
        </span>
      ) : null}
      <span className="cb-sub">{formatDate(c.received_date)} · {c.created_by ?? ''}{c.reference ? ` · Ref ${c.reference}` : ''}</span>
    </>
  )
}

function CaptureModal({ branch, row, onClose, onDone }: {
  branch: CashBookBranch; row: DmsInvoiceRow; onClose: () => void; onDone: (c: DmsCapture) => void
}) {
  const [cash, setCash] = useState(String(row.invoice_amount))
  const [upi, setUpi] = useState('')
  const [card, setCard] = useState('')
  const [bank, setBank] = useState('')
  const [credit, setCredit] = useState('')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const amounts = useMemo(() => ({ cash: money(cash), upi: money(upi), card: money(card), bank: money(bank), credit: money(credit) }), [cash, upi, card, bank, credit])
  const total = Math.round((amounts.cash + amounts.upi + amounts.card + amounts.bank + amounts.credit) * 100) / 100
  const diff = Math.round((row.invoice_amount - total) * 100) / 100
  const nonCash = amounts.upi + amounts.card + amounts.bank > 0
  const nextVoucher = branch.voucher_series?.find((x) => x.voucher_type === 'RCPT')?.next_voucher ?? 'next receipt'

  const submit = async () => {
    setErr(null)
    if (Object.values(amounts).some((v) => v < 0)) return setErr('Amounts cannot be negative.')
    if (Math.abs(diff) > 1) return setErr(`The split adds up to ${formatInr(total)}; the invoice is ${formatInr(row.invoice_amount)}. Up to ₹1 round-off is allowed.`)
    if (nonCash && !reference.trim()) return setErr('Enter the UPI transaction id, card approval code or UTR for the non-cash part.')
    setBusy(true)
    try {
      onDone(await captureDmsInvoice({
        branch: branch.branch, invoiceNumber: row.invoice_number, ...amounts, reference, note,
      }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not capture the invoice')
    } finally {
      setBusy(false)
    }
  }

  const amountField = (label: string, value: string, set: (v: string) => void, autoFocus?: boolean) => (
    <Field label={`${label} (₹)`}>
      <input className="inp num" type="number" min="0" step="0.01" inputMode="decimal" value={value} autoFocus={autoFocus}
        onChange={(e) => set(e.target.value)} onFocus={(e) => e.target.select()} />
    </Field>
  )

  return (
    <Modal title={`Capture ${row.invoice_number}`} sub={`${row.customer_name ?? 'Customer'}${row.vehicle_reg_no ? ` · ${row.vehicle_reg_no}` : ''} · invoice ${formatDate(row.invoice_date)}`} onClose={onClose}>
      <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Capture & post" tone="in">
        <div className="cb-note">Invoice amount <strong className="num">{formatInr(row.invoice_amount)}</strong>{row.job_card_number ? ` · ${row.job_card_number}` : ''}</div>
        {row.invoice_date < branch.auto_post_from ? (
          <div className="brx-settle-banner">
            This invoice is from before the cash book started ({formatDate(branch.auto_post_from)}). Its cash posts today: capture it only if that cash is not already in the opening cash.
          </div>
        ) : null}
        <div className="cb-grid-2">
          {amountField('Cash', cash, setCash, true)}
          {amountField('UPI', upi, setUpi)}
          {amountField('Card', card, setCard)}
          {amountField('Bank / NEFT', bank, setBank)}
          {amountField('Credit (customer owes)', credit, setCredit)}
        </div>
        <div className={`cb-dms-total ${Math.abs(diff) > 1 ? 'cb-neg' : 'cb-in'}`}>
          Total {formatInr(total)} · {Math.abs(diff) < 0.005 ? 'matches the invoice' : Math.abs(diff) <= 1 ? `round-off ${formatInr(diff)}` : `${formatInr(Math.abs(diff))} ${diff > 0 ? 'short' : 'over'}`}
        </div>
        {nonCash ? (
          <Field label="Reference (UPI id / card approval / UTR)" req>
            <input className="inp" value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
        ) : null}
        <Field label="Note">
          <input className="inp" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <p className="cb-muted cb-small">
          {amounts.cash > 0
            ? `Cash ${formatInr(amounts.cash)} posts to the ${branch.branch} cash book today as receipt ${nextVoucher}.`
            : 'No cash part: nothing is posted to the cash book.'}
          {nonCash ? ' UPI / card / bank are recorded on the capture only.' : ''}
        </p>
      </FormShell>
    </Modal>
  )
}

function VoidModal({ row, capture, onClose, onDone }: {
  row: DmsInvoiceRow; capture: DmsCapture; onClose: () => void; onDone: (c: DmsCapture) => void
}) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setErr(null)
    if (!reason.trim()) return setErr('Enter why this capture is being voided.')
    setBusy(true)
    try {
      onDone(await voidDmsCapture(capture.id, reason.trim()))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not void the capture')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={`Void capture of ${row.invoice_number}`} onClose={onClose}>
      <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Void capture" tone="out">
        <p className="cb-muted">
          {capture.cash_amount > 0
            ? `The cash receipt ${capture.voucher_no ?? ''} of ${formatInr(capture.cash_amount)} is reversed today (both stay in the ledger). `
            : 'This capture posted nothing to the cash book. '}
          The invoice goes back to Pending so it can be captured again.
        </p>
        <div className="cb-note">{splitText(capture)}</div>
        <Field label="Reason" req>
          <textarea className="inp cb-textarea" rows={2} value={reason} autoFocus onChange={(e) => setReason(e.target.value)} />
        </Field>
      </FormShell>
    </Modal>
  )
}
