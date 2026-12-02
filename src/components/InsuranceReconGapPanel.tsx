import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  filterInsuranceReconMailboxRows,
  insuranceReconMailboxCounts,
  listInsuranceReconCandidatesBatch,
  loadInsuranceReconGapRows,
  refreshInsuranceReconMatchAdmin,
  buildReconDoPaymentPrefill,
  type InsuranceReconGapRow,
  type ReconDoPaymentPrefill,
  type InsuranceReconMailboxFilter,
  type InsuranceReconCandidateBundle,
} from '../lib/insuranceReconAudit'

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

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(`${String(iso).slice(0, 10)}T00:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })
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

function needsCandidateHints(row: InsuranceReconGapRow): boolean {
  if (!row.repair_card_id) return true
  if (row.action_code === 'NO_CARD') return true
  return (row.match_confidence ?? 0) < 90
}

function formatMessages(msgs: unknown): string {
  if (msgs == null) return ''
  if (Array.isArray(msgs)) return msgs.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join(' · ')
  if (typeof msgs === 'object') return JSON.stringify(msgs)
  return String(msgs)
}

const SUB_FILTERS: { key: InsuranceReconMailboxFilter; label: string; hint: string }[] = [
  { key: 'needs_action', label: 'Needs action', hint: 'Open recon exceptions' },
  { key: 'NO_CARD', label: 'No card', hint: 'Unmatched claim' },
  { key: 'POST_MISSING', label: 'Ref missing', hint: 'UTR / reference gap' },
  { key: 'AMOUNT_MISMATCH', label: 'Amount mismatch', hint: 'Mail vs ledger' },
  { key: 'BATCH_LEAK', label: 'Batch / bank', hint: 'Excluded control rows' },
  { key: 'excluded', label: 'Excluded evidence', hint: 'Not for posting' },
  { key: 'all', label: 'All', hint: 'Full mailbox queue' },
]

type Props = {
  active: boolean
  preload: boolean
  subFilter: InsuranceReconMailboxFilter
  onSubFilterChange: (f: InsuranceReconMailboxFilter) => void
  onSummary: (summary: { needsAction: number; last7Total: number }) => void
  onOpenRecovery?: (repairCardId: number, prefill?: ReconDoPaymentPrefill | null) => void
}

export function InsuranceReconGapPanel({
  active,
  preload,
  subFilter,
  onSubFilterChange,
  onSummary,
  onOpenRecovery,
}: Props) {
  const [rows, setRows] = useState<InsuranceReconGapRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [last7Days, setLast7Days] = useState(true)
  const [bundlesByKey, setBundlesByKey] = useState<Record<string, InsuranceReconCandidateBundle>>({})
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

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
        needsActionOnly: false,
      })
      setRows(data)
      const counts = insuranceReconMailboxCounts(data)
      onSummary({ needsAction: counts.needs_action, last7Total: counts.all })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load insurance recon audit')
      setRows([])
      onSummary({ needsAction: 0, last7Total: 0 })
    } finally {
      setLoading(false)
    }
  }, [onSummary, sinceIso])

  useEffect(() => {
    if (preload || active) void load()
  }, [active, load, preload])

  const counts = useMemo(() => insuranceReconMailboxCounts(rows), [rows])
  const visible = useMemo(() => filterInsuranceReconMailboxRows(rows, subFilter), [rows, subFilter])

  useEffect(() => {
    if (!active || visible.length === 0) return
    const keys = visible.filter(needsCandidateHints).map((r) => r.match_key)
    if (keys.length === 0) {
      setBundlesByKey({})
      return
    }
    let cancelled = false
    void listInsuranceReconCandidatesBatch(keys)
      .then((map) => {
        if (!cancelled) setBundlesByKey(map)
      })
      .catch(() => {
        if (!cancelled) setBundlesByKey({})
      })
    return () => {
      cancelled = true
    }
  }, [active, visible])

  async function rerunMatch(matchKey: string) {
    setRefreshingKey(matchKey)
    setToast(null)
    try {
      await refreshInsuranceReconMatchAdmin(matchKey)
      setToast('Matcher refreshed — reload after you fix claim / VRN on Repair Tracker')
      await load()
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not refresh match')
    } finally {
      setRefreshingKey(null)
    }
  }

  if (!active) return null

  return (
    <div className="brx-recov-mailbox" aria-label="Insurance mailbox recon workspace">
      <div className="brx-recov-mailbox__bar">
        <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh recon'}
        </button>
        <label className="brx-recov-recon__chk">
          <input type="checkbox" checked={last7Days} onChange={(e) => setLast7Days(e.target.checked)} />
          Last 7 days
        </label>
        <span className="brx-recov-recon__meta">
          {counts.all} production row{counts.all === 1 ? '' : 's'} · smoke / test rows hidden
        </span>
      </div>

      <div className="brx-recov-kpis brx-recov-kpis--mailbox">
        {SUB_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`brx-recov-kpi ${subFilter === f.key ? 'is-active' : ''}`}
            onClick={() => onSubFilterChange(f.key)}
          >
            <span className="brx-recov-kpi__l">{f.label}</span>
            <span className="brx-recov-kpi__v">{f.key === 'needs_action' ? counts.needs_action : counts[f.key]}</span>
            <span className="brx-recov-kpi__s">{f.hint}</span>
          </button>
        ))}
      </div>

      {error && <div className="brx-settle-banner is-error">{error}</div>}
      {toast && <div className="brx-settle-banner">{toast}</div>}

      <div className="brx-panel acct-table-panel">
        <div className="brx-panel-h">Mailbox recon — {SUB_FILTERS.find((f) => f.key === subFilter)?.label ?? subFilter}</div>
        {loading && rows.length === 0 ? (
          <div className="brx-settle-status">Loading mailbox recon…</div>
        ) : visible.length === 0 ? (
          <div className="brx-settle-status">No rows for this filter (production ingest only).</div>
        ) : (
          <div className="acct-table-scroll">
            <table className="brx-settle-table brx-recov-recon-table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Insurer / claim</th>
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
                {visible.map((r) => {
                  const tone = rowTone(r.action_code, r.evidence_excluded)
                  const msg = formatMessages(r.messages)
                  const bundle = bundlesByKey[r.match_key] ?? { candidates: [], utr_hits: [] }
                  const candidates = bundle.candidates
                  const utrHits = bundle.utr_hits
                  const showHints = needsCandidateHints(r)
                  return (
                    <Fragment key={r.match_key}>
                    <tr className={tone}>
                      <td>
                        <span className="brx-recov-recon__code">{r.action_code ?? '—'}</span>
                        {msg ? (
                          <div className="brx-recov-recon__sub" title={msg}>
                            {msg.slice(0, 64)}
                            {msg.length > 64 ? '…' : ''}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <div>{r.insurer ?? '—'}</div>
                        <div className="brx-recov-recon__sub">{r.claim_raw ?? r.match_key.split('|')[1] ?? '—'}</div>
                      </td>
                      <td>
                        <div>{r.vehicle ?? '—'}</div>
                        <div className="brx-recov-recon__sub">
                          {r.job_card_no ?? (r.repair_card_id ? `Card #${r.repair_card_id}` : 'Unmatched')}
                        </div>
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
                          {r.email_subject
                            ? r.email_subject.length > 56
                              ? `${r.email_subject.slice(0, 56)}…`
                              : r.email_subject
                            : '—'}
                        </div>
                        <div className="brx-recov-recon__sub" title={r.gmail_references ?? undefined}>
                          {r.gmail_references
                            ? `Msg-Id: ${r.gmail_references.slice(0, 36)}${r.gmail_references.length > 36 ? '…' : ''}`
                            : 'No Gmail ref'}
                        </div>
                        <div className="brx-recov-recon__sub">{fmtWhen(r.last_event_at)}</div>
                      </td>
                      <td>
                        <div className="brx-recov-actions">
                          {showHints ? (
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={refreshingKey === r.match_key || loading}
                              onClick={() => void rerunMatch(r.match_key)}
                            >
                              {refreshingKey === r.match_key ? '…' : 'Re-run match'}
                            </button>
                          ) : null}
                          {r.repair_card_id && onOpenRecovery && !r.evidence_excluded ? (
                            <button
                              type="button"
                              className="btn btn--sm btn--primary"
                              onClick={() => onOpenRecovery(r.repair_card_id!, buildReconDoPaymentPrefill(r))}
                            >
                              Post Payment
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                    {showHints ? (
                      <tr key={`${r.match_key}-hints`} className="brx-recov-candidates-row">
                        <td colSpan={10}>
                          <div className="brx-recov-candidates">
                            <div className="brx-recov-candidates__title">
                              Match candidates (manual verify — fix claim / VRN on card, then Re-run match)
                            </div>
                            {r.claim_raw ? (
                              <div className="brx-recov-candidates__mail">
                                Mail claim: <strong>{r.claim_raw}</strong>
                                {r.vehicle ? ` · VRN ${r.vehicle}` : ''}
                              </div>
                            ) : null}
                            {utrHits.length > 0 ? (
                              <div className="brx-recov-utr-hits">
                                <div className="brx-recov-utr-hits__title">UTR already on insurance ledger</div>
                                <ul>
                                  {utrHits.map((h) => (
                                    <li key={`${h.repair_card_id}-${h.component}-${h.reference}`}>
                                      {h.job_card_no ?? `Card #${h.repair_card_id}`} · {h.component ?? '—'}{' '}
                                      {inr(h.amount)} · ref {h.reference ?? '—'}
                                      {h.same_card ? ' (matched card)' : ' (other card — possible batch UTR)'}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            {candidates.length === 0 ? (
                              <div className="brx-recov-candidates__empty">
                                No scored candidates (need VRN or claim on mail + invoice in last ~60d). Check Repair Tracker data.
                              </div>
                            ) : (
                              <div className="brx-recov-candidates__grid">
                                {candidates.map((c) => (
                                  <div key={c.repair_card_id} className="brx-recov-candidate">
                                    <div className="brx-recov-candidate__score">{c.score} pts</div>
                                    <div className="brx-recov-candidate__jc">
                                      {c.job_card_no ?? `Card #${c.repair_card_id}`} · {c.reg_number ?? '—'}
                                    </div>
                                    <div className="brx-recov-candidate__meta">
                                      Invoice {c.invoice_number ?? '—'} · {fmtDate(c.invoice_date)}
                                    </div>
                                    <div className="brx-recov-candidate__meta">
                                      Claim on card: {c.claim_intimation_no ?? '—'} · Insurer {c.insurance_company ?? '—'}
                                    </div>
                                    {c.invoice_account ? (
                                      <div className="brx-recov-candidate__meta">DMS bill-to: {c.invoice_account}</div>
                                    ) : null}
                                    <ul className="brx-recov-candidate__reasons">
                                      {(c.reasons ?? []).map((reason) => (
                                        <li key={reason}>{reason}</li>
                                      ))}
                                    </ul>
                                    <div className="brx-recov-candidate__actions">
                                      <Link
                                        className="btn btn--sm"
                                        to={`/bodyshop-repair?q=${encodeURIComponent(c.job_card_no ?? String(c.repair_card_id))}`}
                                      >
                                        Open Repair Tracker
                                      </Link>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}