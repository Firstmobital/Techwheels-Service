import { useCallback, useEffect, useState } from 'react'
import './accountsDesk.css'
import {
  decideExcessRefund,
  listExcessRefunds,
  reopenExcessRefund,
  type ExcessRefundList,
  type ExcessRefundRow,
  type ExcessRefundSource,
  type ExcessRefundStatus,
} from '../../lib/api/accountsProcess'
import { inr } from './format'
import Portal from './Portal'

const PAGE = 50

const STATUS_TABS: { value: ExcessRefundStatus | 'all'; label: string }[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'denied', label: 'Denied' },
  { value: 'all', label: 'All' },
]

const SOURCE_TABS: { value: ExcessRefundSource | 'all'; label: string }[] = [
  { value: 'all', label: 'Mechanical + Bodyshop' },
  { value: 'mechanical', label: 'Mechanical' },
  { value: 'bodyshop', label: 'Bodyshop' },
]

function day(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  return new Date(`${String(ymd).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })
}

function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}

type Decision = { row: ExcessRefundRow; kind: 'approve' | 'deny' | 'reopen' }

export default function ExcessRefundsTab({
  flash,
  reloadKey,
}: {
  flash: (msg: string, ok?: boolean) => void
  reloadKey?: number
}) {
  const [status, setStatus] = useState<ExcessRefundStatus | 'all'>('pending')
  const [source, setSource] = useState<ExcessRefundSource | 'all'>('all')
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [page, setPage] = useState(0)
  const [data, setData] = useState<ExcessRefundList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [decision, setDecision] = useState<Decision | null>(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebounced(search.trim())
      setPage(0)
    }, 300)
    return () => window.clearTimeout(t)
  }, [search])

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    listExcessRefunds(status, source === 'all' ? null : source, debounced, page, PAGE)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'))
      .finally(() => setLoading(false))
  }, [status, source, debounced, page])

  useEffect(load, [load, reloadKey])

  function openDecision(d: Decision) {
    setNote('')
    setDecision(d)
  }

  async function submitDecision() {
    if (!decision) return
    const text = note.trim()
    if (decision.kind !== 'approve' && !text) return
    const { row } = decision
    setSaving(true)
    try {
      if (decision.kind === 'reopen') {
        if (row.decision_id == null) return
        await reopenExcessRefund(row.decision_id, text)
        flash(`Reopened ${row.invoice_number || row.jc_number || ''}`)
      } else {
        await decideExcessRefund(row.source, row.source_id, decision.kind === 'approve', text || null)
        flash(
          decision.kind === 'approve'
            ? `Refund of ${inr(row.excess_now)} approved for ${row.customer_name || row.jc_number}`
            : `Refund denied for ${row.invoice_number || row.jc_number}`,
        )
      }
      setDecision(null)
      setNote('')
      load()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSaving(false)
    }
  }

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const canDecide = Boolean(data?.can_decide)

  return (
    <div>
      <div className="brx-recov-kpis" style={{ marginBottom: 12 }}>
        <div className="brx-recov-kpi is-static">
          <span className="brx-recov-kpi__l">Pending refunds</span>
          <span className="brx-recov-kpi__v">{data ? data.counts.pending : '—'}</span>
        </div>
        <div className="brx-recov-kpi is-static">
          <span className="brx-recov-kpi__l">Pending excess amount</span>
          <span className="brx-recov-kpi__v">{data ? inr(data.pending_amount) : '—'}</span>
        </div>
        <div className="brx-recov-kpi is-static">
          <span className="brx-recov-kpi__l">Approved to refund</span>
          <span className="brx-recov-kpi__v">{data ? inr(data.approved_amount) : '—'}</span>
        </div>
      </div>

      <div className="adk-chips-row">
        {STATUS_TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            className={`adk-fchip ${status === t.value ? 'is-active' : ''}`}
            onClick={() => {
              setStatus(t.value)
              setPage(0)
            }}
          >
            {t.label}
            {data ? ` (${data.counts[t.value]})` : ''}
          </button>
        ))}
        <span style={{ width: 12 }} />
        {SOURCE_TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            className={`adk-fchip ${source === t.value ? 'is-active' : ''}`}
            onClick={() => {
              setSource(t.value)
              setPage(0)
            }}
          >
            {t.label}
          </button>
        ))}
        <input
          className="inp"
          style={{ maxWidth: 260, marginLeft: 'auto' }}
          placeholder="Search invoice, JC, customer, car no."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {data && !canDecide && (
        <div className="adk-muted" style={{ margin: '4px 0 8px' }}>
          You can view these. Only the Accounts team (modify access) and admins can approve or deny refunds.
        </div>
      )}

      <div className="brx-panel acct-table-panel">
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        {loading && !data ? (
          <div className="brx-settle-status">Loading excess payments…</div>
        ) : rows.length === 0 ? (
          <div className="brx-settle-status">{status === 'pending' ? 'No excess payments of ₹500 or more waiting for a decision.' : 'Nothing here.'}</div>
        ) : (
          <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>Invoice no.</th>
                  <th>Customer</th>
                  <th>Car no.</th>
                  <th style={{ textAlign: 'right' }}>Invoice amount</th>
                  <th style={{ textAlign: 'right' }}>Received · DO</th>
                  <th style={{ textAlign: 'right' }}>Received · Customer</th>
                  <th style={{ textAlign: 'right' }}>Total received</th>
                  <th style={{ textAlign: 'right' }}>Excess received</th>
                  <th>Refund</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const shownExcess = r.decision_id != null ? r.decided_excess ?? r.excess_now : r.excess_now
                  const changed = r.decision_id != null && r.decided_excess != null && Math.abs(r.decided_excess - r.excess_now) >= 0.01
                  return (
                    <tr key={`${r.source}-${r.source_id}`}>
                      <td>
                        <div>
                          <strong>{r.invoice_number || '—'}</strong>
                        </div>
                        <div className="adk-muted">
                          {day(r.invoice_date)} · {r.source === 'mechanical' ? 'Mechanical' : 'Bodyshop'}
                        </div>
                        <div className="adk-muted">{r.jc_number || '—'}</div>
                      </td>
                      <td>
                        <div>{r.customer_name || '—'}</div>
                        {r.customer_phone && <div className="adk-muted">{r.customer_phone}</div>}
                        {r.sa_name && <div className="adk-muted">SA: {r.sa_name}</div>}
                      </td>
                      <td>{r.reg_number || '—'}</td>
                      <td style={{ textAlign: 'right' }}>{inr(r.invoice_amount)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {r.source === 'mechanical' ? <span className="adk-muted">—</span> : inr(r.do_received)}
                        {r.insurance_company && <div className="adk-muted">{r.insurance_company}</div>}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {inr(r.customer_received)}
                        {r.cash_received != null && r.cash_received > 0 && <div className="adk-muted">cash {inr(r.cash_received)}</div>}
                      </td>
                      <td style={{ textAlign: 'right' }}>{inr(r.total_received)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <strong style={{ color: '#b45309' }}>{inr(shownExcess)}</strong>
                        {changed && (
                          <div className="adk-muted" title="The received amount changed after the decision">
                            now {inr(r.excess_now)}
                          </div>
                        )}
                      </td>
                      <td>
                        {r.decision_id == null ? (
                          canDecide ? (
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button type="button" className="btn btn--sm btn--primary" onClick={() => openDecision({ row: r, kind: 'approve' })}>
                                Approve
                              </button>
                              <button type="button" className="btn btn--sm" onClick={() => openDecision({ row: r, kind: 'deny' })}>
                                Deny
                              </button>
                            </div>
                          ) : (
                            <span className="adk-muted">Pending</span>
                          )
                        ) : (
                          <>
                            <div>
                              <strong style={{ color: r.decision_status === 'approved' ? '#166534' : '#b91c1c' }}>
                                {r.decision_status === 'approved' ? 'Approved' : 'Denied'}
                              </strong>
                              {r.decided_by_name && <span className="adk-muted"> · {r.decided_by_name}</span>}
                            </div>
                            <div className="adk-muted">{when(r.decided_at)}</div>
                            {r.note && <div className="adk-muted" style={{ maxWidth: 220 }}>{r.note}</div>}
                            {canDecide && (
                              <button type="button" className="linkbtn linkbtn--sm" onClick={() => openDecision({ row: r, kind: 'reopen' })}>
                                Reopen
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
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

      {decision && (
        <Portal>
          <div className="modal-back" role="presentation" onClick={() => !saving && setDecision(null)}>
            <div className="modal modal--sm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <div className="modal__head">
                <h3>
                  {decision.kind === 'approve' ? 'Approve refund' : decision.kind === 'deny' ? 'Deny refund' : 'Reopen'} ·{' '}
                  {decision.row.invoice_number || decision.row.jc_number}
                </h3>
                <button type="button" className="modal__x" aria-label="Close" onClick={() => setDecision(null)}>
                  ×
                </button>
              </div>
              <div className="modal__body">
                <p style={{ marginTop: 0 }}>
                  {decision.row.customer_name || 'The customer'} ({decision.row.reg_number || 'no car no.'}) paid{' '}
                  {inr(decision.row.total_received)} against an invoice of {inr(decision.row.invoice_amount)}.
                  {decision.kind === 'approve' && ` ${inr(decision.row.excess_now)} will be marked for refund to the customer.`}
                  {decision.kind === 'deny' && ` The excess of ${inr(decision.row.excess_now)} will not be refunded.`}
                  {decision.kind === 'reopen' && ' The decision is removed and the invoice goes back to Pending.'}
                </p>
                <label className="brx-field">
                  <span className="brx-field-label">{decision.kind === 'approve' ? 'Note (optional)' : 'Reason (required)'}</span>
                  <textarea className="inp" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
              </div>
              <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button type="button" className="btn" disabled={saving} onClick={() => setDecision(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={saving || (decision.kind !== 'approve' && !note.trim())}
                  onClick={() => void submitDecision()}
                >
                  {saving ? 'Saving…' : decision.kind === 'approve' ? 'Approve' : decision.kind === 'deny' ? 'Deny' : 'Reopen'}
                </button>
              </div>
            </div>
          </div>
        </Portal>
      )}
    </div>
  )
}
