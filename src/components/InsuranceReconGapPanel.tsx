import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  fmtMailboxIngestLabel,
  fmtMailboxReceivedLabel,
  type EmailReceivedPrecision,
} from '../lib/insuranceReconEmailReceived'
import {
  captureInsuranceReconDoFromMail,
  filterInsuranceReconMailboxRows,
  rowTrackerDoCaptureMissing,
  insuranceReconMailboxCounts,
  insuranceReconRevisionCoverage,
  insuranceReconValidatedFinancialTotals,
  insuranceReconExceptionLabel,
  formatInsuranceReconMessages,
  insuranceReconRowExceptions,
  insuranceReconSinceForScope,
  listInsuranceReconCandidatesBatch,
  countInsuranceReconManagedExceptionsOpen,
  insuranceReconOutstandingVsAdvice,
  loadInsuranceReconGapRows,
  rowHasInsuranceReconException,
  type InsuranceReconMailboxTimeScope,
  refreshInsuranceReconMatchAdmin,
  applyInsuranceReconAmountMismatchFix,
  buildReconDoPaymentPrefill,
  insuranceReconAdvisedAmounts,
  insuranceReconHasValidatedPaymentAdvice,
  insuranceReconPartialAdvisoryAuthority,
  insuranceReconRowNeedsComponentAlignFix,
  insuranceReconAmountMismatchFixPlan,
  insuranceReconMailClaimConflictsCard,
  insuranceReconTreatAsNoCard,
  insuranceReconGapRowAfterAmountFix,
  INSURANCE_RECON_DEDUP_REVISION_ACTIVE,
  INSURANCE_RECON_KPI_REVISION_ACTIVE,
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

function rowTone(actionCode: string | null | undefined, excluded: boolean): string {
  if (excluded) return 'is-excluded'
  const a = String(actionCode ?? '')
  if (a === 'NO_CARD') return 'is-no-card'
  if (a === 'DO_CAPTURE_MISSING' || a === 'DO_AMOUNT_MISMATCH') return 'is-do-gap'
  if (a === 'POST_MISSING') return 'is-post-missing'
  if (a === 'REF_MISSING') return 'is-ref-missing'
  if (a === 'AMOUNT_MISMATCH') return 'is-amount'
  if (a === 'BATCH_LEAK') return 'is-batch'
  if (a.startsWith('EXCEPTION')) return 'is-exception'
  return ''
}

function needsCandidateHints(row: InsuranceReconGapRow): boolean {
  if (!row.repair_card_id) return true
  if (insuranceReconTreatAsNoCard(row)) return true
  if (insuranceReconMailClaimConflictsCard(row)) return true
  return (row.match_confidence ?? 0) < 90
}

function rowNeedsDoOnCardFix(row: InsuranceReconGapRow): boolean {
  if (!row.repair_card_id) return false
  return (
    rowTrackerDoCaptureMissing(row) || rowHasInsuranceReconException(row, 'DO_AMOUNT_MISMATCH')
  )
}

function repairTrackerOpenHref(row: InsuranceReconGapRow): string | null {
  if (!row.repair_card_id) return null
  if (row.job_card_no) return `/bodyshop-repair/board?q=${encodeURIComponent(row.job_card_no)}`
  return `/bodyshop-repair/board?q=${encodeURIComponent(String(row.repair_card_id))}`
}

const SUB_FILTERS: { key: InsuranceReconMailboxFilter; label: string; hint: string }[] = [
  { key: 'needs_action', label: 'Needs action', hint: 'Unique claims with any open exception' },
  { key: 'NO_CARD', label: 'No card', hint: 'Unmatched claim' },
  {
    key: 'DO_CAPTURE_MISSING',
    label: 'DO missing',
    hint: 'Tracker DO blank/zero · mail advice or mail DO on file',
  },
  { key: 'DO_AMOUNT_MISMATCH', label: 'DO mismatch', hint: 'Mail DO vs tracker DO' },
  { key: 'POST_MISSING', label: 'Post missing', hint: 'Advisory not posted to ledger' },
  { key: 'REF_MISSING', label: 'Ref missing', hint: 'Posted lines missing UTR/ref' },
  { key: 'AMOUNT_MISMATCH', label: 'Amount mismatch', hint: 'Mail vs ledger' },
  { key: 'BATCH_LEAK', label: 'Batch / bank', hint: 'Excluded control rows' },
  { key: 'excluded', label: 'Excluded evidence', hint: 'Not for posting' },
  { key: 'all', label: 'All', hint: 'Full mailbox queue' },
]

type Props = {
  active: boolean
  preload: boolean
  /** Increment after mailbox Post Payment so audit rows reload. */
  externalReloadKey?: number
  subFilter: InsuranceReconMailboxFilter
  onSubFilterChange: (f: InsuranceReconMailboxFilter) => void
  onSummary: (summary: { needsAction: number; queueTotal: number; scope: InsuranceReconMailboxTimeScope }) => void
  onOpenRecovery?: (repairCardId: number, prefill?: ReconDoPaymentPrefill | null) => void
  /** Bump parent reload after ledger posts from mailbox recon. */
  onReconMutated?: () => void
  /** Deep link from Recovery Preview Issues (`q` query param). */
  highlightMatchKey?: string | null
}

export function InsuranceReconGapPanel({
  active,
  preload,
  externalReloadKey = 0,
  subFilter,
  onSubFilterChange,
  onSummary,
  onOpenRecovery,
  onReconMutated,
  highlightMatchKey = null,
}: Props) {
  const [rows, setRows] = useState<InsuranceReconGapRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [timeScope, setTimeScope] = useState<InsuranceReconMailboxTimeScope>('since_mar_2026')
  const [bundlesByKey, setBundlesByKey] = useState<Record<string, InsuranceReconCandidateBundle>>({})
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null)
  const [capturingCardId, setCapturingCardId] = useState<number | null>(null)
  const [fixingMatchKey, setFixingMatchKey] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [managedExceptionsOpen, setManagedExceptionsOpen] = useState<number | null>(null)

  const sinceIso = useMemo(() => insuranceReconSinceForScope(timeScope), [timeScope])

  const scopeLabel = useMemo(() => {
    if (timeScope === 'realtime_7d') return 'Last 7 days · newest mail first'
    if (timeScope === 'since_mar_2026') return 'Mar 2026 → now · newest first'
    return 'All rows in DB (newest first)'
  }, [timeScope])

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
      onSummary({ needsAction: counts.needs_action, queueTotal: counts.all, scope: timeScope })
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.message
          : e && typeof e === 'object' && 'message' in e
            ? String((e as { message: string }).message)
            : 'Could not load insurance recon audit'
      setError(msg)
      setRows([])
      onSummary({ needsAction: 0, queueTotal: 0, scope: timeScope })
    } finally {
      setLoading(false)
    }
  }, [onSummary, sinceIso, timeScope])

  useEffect(() => {
    if (preload || active) void load()
  }, [active, load, preload])

  useEffect(() => {
    if (!active && !preload) return
    void countInsuranceReconManagedExceptionsOpen().then(setManagedExceptionsOpen)
  }, [active, preload, externalReloadKey])

  useEffect(() => {
    if (externalReloadKey > 0 && (preload || active)) void load()
  }, [externalReloadKey, active, load, preload])

  const counts = useMemo(() => insuranceReconMailboxCounts(rows), [rows])
  const revisionCov = useMemo(() => insuranceReconRevisionCoverage(rows), [rows])
  const validatedTotals = useMemo(() => insuranceReconValidatedFinancialTotals(rows), [rows])
  const visible = useMemo(() => {
    let v = filterInsuranceReconMailboxRows(rows, subFilter)
    const hk = highlightMatchKey?.trim().toLowerCase()
    if (hk) {
      v = v.filter((r) => {
        const mk = r.match_key.toLowerCase()
        const claim = String(r.claim_raw ?? '').toLowerCase()
        const jc = String(r.job_card_no ?? '').toLowerCase()
        return mk.includes(hk) || claim.includes(hk) || jc.includes(hk)
      })
    }
    return v
  }, [rows, subFilter, highlightMatchKey])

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

  async function captureDo(row: InsuranceReconGapRow) {
    if (!row.repair_card_id) return
    const mailDo = row.mail_do_inr
    if (mailDo == null || Number(mailDo) <= 0) {
      setToast('No mailbox DO amount on this row — capture DO on Repair Tracker billing')
      return
    }
    const ok = window.confirm(
      `Capture DO ₹${Number(mailDo).toLocaleString('en-IN')} on ${row.job_card_no ?? `card #${row.repair_card_id}`}?`,
    )
    if (!ok) return
    setCapturingCardId(row.repair_card_id)
    setToast(null)
    try {
      await captureInsuranceReconDoFromMail(row.repair_card_id, Number(mailDo))
      setToast('DO captured — reconciliation refreshed')
      await load()
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not capture DO')
    } finally {
      setCapturingCardId(null)
    }
  }

  async function fixAmountMismatch(row: InsuranceReconGapRow) {
    const plan = insuranceReconAmountMismatchFixPlan(row)
    if (!plan || !row.repair_card_id || !insuranceReconRowNeedsComponentAlignFix(row)) {
      setToast('No auto ledger correction available on this row')
      return
    }
    const advised = insuranceReconAdvisedAmounts(row)
    const ref = plan.reference ? `\nReference: ${plan.reference}` : ''
    const ok = window.confirm(
      `Align insurance ledger to mail advice for ${row.job_card_no ?? `card #${row.repair_card_id}`}?\n` +
        `Target Main ${inr(advised.main)} · GST ${inr(advised.gst)} · TDS ${inr(advised.tds)}\n` +
        `(May reverse/rebook MAIN/GST/TDS lines — not only add positive gaps.)${ref}`,
    )
    if (!ok) return
    setFixingMatchKey(row.match_key)
    setToast(null)
    try {
      const outcome = await applyInsuranceReconAmountMismatchFix(row)
      setRows((prev) =>
        prev.map((r) => (r.match_key === row.match_key ? insuranceReconGapRowAfterAmountFix(r, plan) : r)),
      )
      setToast(
        outcome === 'already_posted'
          ? 'Gap already on ledger — cleared from amount mismatch'
          : 'Gap posted — removed from amount mismatch',
      )
      onReconMutated?.()
      await load()
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not fix amount mismatch')
    } finally {
      setFixingMatchKey(null)
    }
  }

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
      {highlightMatchKey ? (
        <p className="brx-settle-banner">
          Filtered to match <strong>{highlightMatchKey}</strong> (from Recovery Preview Issues link).
        </p>
      ) : null}
      <div className="brx-recov-mailbox__bar">
        <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh recon'}
        </button>
        <select
          className="sel"
          value={timeScope}
          onChange={(e) => setTimeScope(e.target.value as InsuranceReconMailboxTimeScope)}
          aria-label="Mailbox time scope"
        >
          <option value="realtime_7d">Realtime — last 7 days</option>
          <option value="since_mar_2026">Since 1 Mar 2026 (full queue)</option>
          <option value="all_loaded">All in database (max 5k)</option>
        </select>
        <span className="brx-recov-recon__meta">
          {counts.all} row{counts.all === 1 ? '' : 's'} · {scopeLabel} · smoke hidden
          {managedExceptionsOpen != null && managedExceptionsOpen > 0
            ? ` · P8 review queue: ${managedExceptionsOpen} open`
            : ''}
        </span>
      </div>

      {revisionCov.stale_calculation > 0 ? (
        <div className="brx-settle-banner">
          Financial calc mixed revision: {revisionCov.dedup_stamped} of {revisionCov.total} claims on dedup
          revision {INSURANCE_RECON_DEDUP_REVISION_ACTIVE}. Queue-wide Main/GST/TDS sums are not fully validated until all rows are
          refreshed.
        </div>
      ) : revisionCov.total > 0 ? (
        <div className="brx-settle-banner">
          All {revisionCov.total} loaded claims use dedup revision {INSURANCE_RECON_DEDUP_REVISION_ACTIVE} (KPI{' '}
          {INSURANCE_RECON_KPI_REVISION_ACTIVE}; validated advised totals below).
        </div>
      ) : null}
      {validatedTotals.row_count > 0 ? (
        <p className="brx-recov-recon__meta">
          Validated advised totals ({validatedTotals.row_count} claims): Main ₹
          {validatedTotals.main.toLocaleString('en-IN', { maximumFractionDigits: 2 })} · GST ₹
          {validatedTotals.gst.toLocaleString('en-IN', { maximumFractionDigits: 2 })} · TDS ₹
          {validatedTotals.tds.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
        </p>
      ) : null}

      <div className="brx-recov-kpis brx-recov-kpis--mailbox">
        {SUB_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`brx-recov-kpi ${subFilter === f.key ? 'is-active' : ''}`}
            onClick={() => onSubFilterChange(f.key)}
          >
            <span className="brx-recov-kpi__l">{f.label}</span>
            <span className="brx-recov-kpi__v">
              {f.key === 'needs_action'
                ? counts.needs_action
                : (counts as Record<string, number>)[f.key] ?? 0}
            </span>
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
                  <th>
                    Source mail
                    <div className="brx-recov-recon__sub">Mail received · subject</div>
                  </th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const partialAuthority = insuranceReconPartialAdvisoryAuthority(r)
                  const mailboxEligible = !r.evidence_excluded || partialAuthority
                  const exceptions = insuranceReconRowExceptions(r)
                  const toneCode = exceptions[0] ?? r.action_code ?? 'OK'
                  const tone = rowTone(toneCode, r.evidence_excluded && !partialAuthority)
                  const msg = formatInsuranceReconMessages(r.messages)
                  const bundle = bundlesByKey[r.match_key] ?? { candidates: [], utr_hits: [] }
                  const candidates = bundle.candidates
                  const utrHits = bundle.utr_hits
                  const showHints = needsCandidateHints(r)
                  const needsDoOnCard = rowNeedsDoOnCardFix(r)
                  const needsPostPayment =
                    Boolean(r.repair_card_id && mailboxEligible) &&
                    rowHasInsuranceReconException(r, 'POST_MISSING')
                  const canFixAmountMismatch =
                    Boolean(r.repair_card_id && insuranceReconRowNeedsComponentAlignFix(r)) &&
                    rowHasInsuranceReconException(r, 'AMOUNT_MISMATCH')
                  return (
                    <Fragment key={r.match_key}>
                    <tr className={tone}>
                      <td>
                        {exceptions.length === 0 ? (
                          <>
                            <span
                              className="brx-recov-recon__code"
                              title="No open matcher exceptions for this claim — not the same as validated payment advice"
                            >
                              OK
                            </span>
                            {!insuranceReconHasValidatedPaymentAdvice(r) &&
                            ((Number(r.mail_do_inr) || 0) > 0 ||
                              (Number(r.posted_main) || 0) > 0 ||
                              (Number(r.posted_gst) || 0) > 0) ? (
                              <div className="brx-recov-recon__sub">
                                Queue clear · payment advice not validated
                              </div>
                            ) : null}
                          </>
                        ) : (
                          <div className="brx-recov-recon__exceptions">
                            {exceptions.map((code) => (
                              <span key={code} className="brx-recov-recon__code" title={code}>
                                {insuranceReconExceptionLabel(code)}
                              </span>
                            ))}
                          </div>
                        )}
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
                        {r.mail_do_inr != null || r.internal_do_inr != null ? (
                          <div className="brx-recov-recon__sub">
                            Mail DO {inr(r.mail_do_inr)} · Tracker {inr(r.internal_do_inr)}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        {!mailboxEligible ? (
                          <>
                            <span className="brx-recov-recon__muted">Not used for posting</span>
                            {(() => {
                              const m = insuranceReconAdvisedAmounts(r)
                              if (m.main == null && m.gst == null && m.tds == null) return null
                              return (
                                <div
                                  className="brx-recov-recon__sub"
                                  title="Matcher totals from eligible insurer advisories (latest mail row is excluded bank/batch evidence)"
                                >
                                  Matcher Main {inr(m.main)}
                                  <br />
                                  GST {inr(m.gst)} · TDS {inr(m.tds)}
                                </div>
                              )
                            })()}
                          </>
                        ) : (
                          <>
                            <div>Main {inr(r.suggested_main)}</div>
                            <div className="brx-recov-recon__sub">
                              GST {inr(r.suggested_gst)} · TDS {inr(r.suggested_tds)}
                            </div>
                            {r.effective_liability_inr != null &&
                            Number(r.effective_liability_inr) > 0 &&
                            Math.abs(Number(r.effective_liability_inr) - Number(r.suggested_main ?? 0)) > 0.5 ? (
                              <div className="brx-recov-recon__sub" title="DO / liability channel (not payment advice)">
                                Liability (DO) {inr(r.effective_liability_inr)}
                              </div>
                            ) : null}
                            {(() => {
                              const o = insuranceReconOutstandingVsAdvice(r)
                              if (o.outstanding == null) return null
                              return (
                                <div className="brx-recov-recon__sub" title="Liability minus net advised (P4 preview)">
                                  Outstanding vs advice {gapInr(o.outstanding)}
                                </div>
                              )
                            })()}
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
                        {!mailboxEligible ? (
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
                        {r.excluded_advice_mail_present &&
                        !r.evidence_excluded &&
                        !insuranceReconHasValidatedPaymentAdvice(r) ? (
                          <div
                            className="brx-recov-recon__sub"
                            title={r.excluded_advice_email_subject ?? undefined}
                          >
                            Also: excluded payment mail (not validated advice)
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <div
                          className="brx-recov-recon__sub"
                          title="Original insurer Gmail received (IST). Ingest is separate."
                        >
                          Mail received:{' '}
                          {fmtMailboxReceivedLabel({
                            received_at: r.mail_received_at,
                            precision: (r.mail_received_precision ?? 'unknown') as EmailReceivedPrecision,
                            received_date_ist: r.mail_received_date_ist,
                          })}
                        </div>
                        {r.mail_first_ingested_at ? (
                          <div className="brx-recov-recon__sub" title="First Techwheels ingest for this claim">
                            First ingest: {fmtMailboxIngestLabel(r.mail_first_ingested_at)}
                          </div>
                        ) : null}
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
                        {r.mail_last_ingested_at ? (
                          <div className="brx-recov-recon__sub" title="Latest Techwheels ingest for this claim">
                            Last ingest: {fmtMailboxIngestLabel(r.mail_last_ingested_at)}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <div className="brx-recov-actions">
                          {rowTrackerDoCaptureMissing(r) &&
                          r.repair_card_id &&
                          (r.mail_do_inr ?? 0) > 0 ? (
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={capturingCardId === r.repair_card_id || loading}
                              onClick={() => void captureDo(r)}
                            >
                              {capturingCardId === r.repair_card_id ? '…' : 'Capture mail DO'}
                            </button>
                          ) : null}
                          {needsDoOnCard && repairTrackerOpenHref(r) ? (
                            <Link
                              className={`btn btn--sm${needsPostPayment ? '' : ' btn--primary'}`}
                              to={repairTrackerOpenHref(r)!}
                              title="Open repair tracker — correct DO amount on Billing and save"
                            >
                              Open Card
                            </Link>
                          ) : null}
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
                          {needsPostPayment && onOpenRecovery ? (
                            <button
                              type="button"
                              className="btn btn--sm btn--primary"
                              onClick={() => onOpenRecovery(r.repair_card_id!, buildReconDoPaymentPrefill(r))}
                            >
                              Post Payment
                            </button>
                          ) : null}
                          {canFixAmountMismatch ? (
                            <button
                              type="button"
                              className="btn btn--sm btn--primary"
                              disabled={fixingMatchKey === r.match_key || loading}
                              title="Post Main / GST / TDS gap amounts to the insurance ledger"
                              onClick={() => void fixAmountMismatch(r)}
                            >
                              {fixingMatchKey === r.match_key ? '…' : 'Fix'}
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
                                {insuranceReconMailClaimConflictsCard(r) ? (
                                  <>
                                    {' '}
                                    · JC claim <strong>{r.card_claim_raw ?? '—'}</strong> — wrong card link;
                                    use Re-run match after DB migration, do not Fix
                                  </>
                                ) : null}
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
                                        to={`/bodyshop-repair/board?q=${encodeURIComponent(c.job_card_no ?? String(c.repair_card_id))}`}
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