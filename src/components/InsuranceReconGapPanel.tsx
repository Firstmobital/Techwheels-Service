import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  loadInsuranceReconGapRows,
  reconNeedsAction,
  type InsuranceReconGapRow,
} from '../lib/insuranceReconAudit'

const ACTION_CODES = ['all', 'OK', 'NO_CARD', 'POST_MISSING', 'AMOUNT_MISMATCH', 'BATCH_LEAK'] as const

function inr(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function gapInr(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  const sign = n > 0 ? '+' : ''
  return `${sign}${inr(n)}`
}

function fmtWhen(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

function rowTone(actionCode: string | null | undefined, excluded: boolean): string {
  if (excluded) return 'is-excluded'
  const a = String(actionCode ?? '')
  if (a === 'NO_CARD') return 'is-no-card'
  if (a === 'POST_MISSING') return 'is-ref-missing'
  if (a === 'AMOUNT_MISMATCH') return 'is-amount'
  if (a === 'BATCH_LEAK') return 'is-batch'
  if (a.startsWith('EXCEPTION')) return 'is-exception'
  return ''
}

function formatMessages(msgs: unknown): string {
  if (msgs == null) return ''
  if (Array.isArray(msgs)) return msgs.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join(' · ')
  if (typeof msgs === 'object') return JSON.stringify(msgs)
  return String(msgs)
}

type Props = {
  onOpenRecovery?: (repairCardId: number) => void
}

export function InsuranceReconGapPanel({ onOpenRecovery }: Props) {
  const [rows, setRows] = useState<InsuranceReconGapRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [needsActionOnly, setNeedsActionOnly] = useState(true)
  const [last7Days, setLast7Days] = useState(true)
  const [actionCode, setActionCode] = useState<string>('all')
  const [collapsed, setCollapsed] = useState(false)

  const sinceIso = useMemo(() => {
    if (!last7Days) return null
    return new Date(Date.now() - 7 * 86400000).toISOString()
  }, [last7Days])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await loadInsuranceReconGapRows({
        since: sinceIso,
        actionCode,
        needsActionOnly,
      })
      setRows(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load insurance recon audit')
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [actionCode, needsActionOnly, sinceIso])

  useEffect(() => {
    void load()
  }, [load])

  const summary = useMemo(() => {
    const needs = rows.filter((r) => reconNeedsAction(r.action_code)).length
    const excluded = rows.filter((r) => r.evidence_excluded).length
    return { total: rows.length, needs, excluded }
  }, [rows])

  return (
    <section className="brx-recov-recon" aria-label="Insurance mailbox recon gaps">
      <div className="brx-recov-recon__head">
        <div>
          <div className="brx-recov-recon__title">Insurance recon gaps (mailbox)</div>
          <div className="brx-recov-recon__hint">
            Read-only queue from insurer mail ingest — preview and post payments only via Post Payment below (no automatic ledger).
          </div>
        </div>
        <div className="brx-recov-recon__head-actions">
          <button type="button" className="btn" onClick={() => setCollapsed((c) => !c)}>
            {collapsed ? 'Expand' : 'Collapse'}
          </button>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh recon'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <div className="brx-recov-recon__filters">
            <label className="brx-recov-recon__chk">
              <input
                type="checkbox"
                checked={needsActionOnly}
                onChange={(e) => setNeedsActionOnly(e.target.checked)}
              />
              Needs action
            </label>
            <label className="brx-recov-recon__chk">
              <input type="checkbox" checked={last7Days} onChange={(e) => setLast7Days(e.target.checked)} />
              Last 7 days
            </label>
            <select className="sel" value={actionCode} onChange={(e) => setActionCode(e.target.value)} aria-label="Action code">
              {ACTION_CODES.map((c) => (
                <option key={c} value={c}>
                  {c === 'all' ? 'All action codes' : c}
                </option>
              ))}
            </select>
            <span className="brx-recov-recon__meta">
              {summary.total} row{summary.total === 1 ? '' : 's'}
              {needsActionOnly ? ` · ${summary.needs} need action` : ''}
              {summary.excluded > 0 ? ` · ${summary.excluded} excluded evidence` : ''}
            </span>
          </div>

          {error && <div className="brx-settle-banner is-error">{error}</div>}

          <div className="brx-recov-recon__scroll">
            <table className="brx-recov-recon-table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Insurer</th>
                  <th>Claim</th>
                  <th>Vehicle / JC</th>
                  <th>Advised (mail)</th>
                  <th>Posted (ledger)</th>
                  <th>Gaps</th>
                  <th>UTR / ref</th>
                  <th>Evidence</th>
                  <th>Source mail</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={11}>
                      Loading…
                    </td>
                  </tr>
                )}
                {!loading && rows.length === 0 && (
                  <tr>
                    <td colSpan={11}>
                      No recon rows for this filter.
                    </td>
                  </tr>
                )}
                {!loading &&
                  rows.map((r) => {
                    const tone = rowTone(r.action_code, r.evidence_excluded)
                    const msg = formatMessages(r.messages)
                    return (
                      <tr key={r.match_key} className={tone}>
                        <td>
                          <span className="brx-recov-recon__code">{r.action_code ?? '—'}</span>
                          {msg ? (
                            <div className="brx-recov-recon__sub" title={msg}>
                              {msg.slice(0, 80)}
                              {msg.length > 80 ? '…' : ''}
                            </div>
                          ) : null}
                        </td>
                        <td>{r.insurer ?? '—'}</td>
                        <td>{r.claim_raw ?? r.match_key.split('|')[1] ?? '—'}</td>
                        <td>
                          <div>{r.vehicle ?? '—'}</div>
                          <div className="brx-recov-recon__sub">{r.job_card_no ?? (r.repair_card_id ? `Card #${r.repair_card_id}` : 'Unmatched')}</div>
                        </td>
                        <td>
                          {r.evidence_excluded ? (
                            <span className="brx-recov-recon__muted">Not used for posting</span>
                          ) : (
                            <>
                              <div>Main {inr(r.suggested_main)}</div>
                              <div className="brx-recov-recon__sub">
                                GST {inr(r.suggested_gst)} · TDS {inr(r.suggested_tds)}
                              </div>
                            </>
                          )}
                        </td>
                        <td>
                          <div>Main {inr(r.posted_main)}</div>
                          <div className="brx-recov-recon__sub">
                            GST {inr(r.posted_gst)} · TDS {inr(r.posted_tds)}
                          </div>
                        </td>
                        <td>
                          {r.evidence_excluded ? (
                            '—'
                          ) : (
                            <>
                              <div>Main {gapInr(r.gap_main)}</div>
                              <div className="brx-recov-recon__sub">
                                GST {gapInr(r.gap_gst)} · TDS {gapInr(r.gap_tds)}
                              </div>
                            </>
                          )}
                        </td>
                        <td>
                          <div>{r.advised_utr ?? '—'}</div>
                          <div className="brx-recov-recon__sub">Sugg. ref {r.suggested_reference ?? '—'}</div>
                        </td>
                        <td>
                          <span
                            className={
                              r.evidence_excluded ? 'brx-recov-recon__badge is-excluded' : 'brx-recov-recon__badge is-advice'
                            }
                          >
                            {r.evidence_label}
                          </span>
                        </td>
                        <td>
                          <div className="brx-recov-recon__sub" title={r.email_subject ?? undefined}>
                            {r.email_subject ? (r.email_subject.length > 48 ? `${r.email_subject.slice(0, 48)}…` : r.email_subject) : '—'}
                          </div>
                          <div className="brx-recov-recon__sub" title={r.gmail_references ?? undefined}>
                            {r.gmail_references ? `Msg-Id: ${r.gmail_references.slice(0, 40)}${r.gmail_references.length > 40 ? '…' : ''}` : 'No Gmail ref'}
                          </div>
                          <div className="brx-recov-recon__sub">{fmtWhen(r.last_event_at)}</div>
                        </td>
                        <td>
                          {r.repair_card_id && onOpenRecovery ? (
                            <button type="button" className="btn btn--sm" onClick={() => onOpenRecovery(r.repair_card_id!)}>
                              Post Payment
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}