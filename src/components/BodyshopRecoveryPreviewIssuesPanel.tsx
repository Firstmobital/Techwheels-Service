import { useCallback, useMemo, useState } from 'react'
import {
  clampFollowUpShortPaymentPct,
  loadFollowUpShortPaymentPct,
  saveFollowUpShortPaymentPct,
} from '../lib/bodyshopRecoveryPreviewFollowUp'
import { Link } from 'react-router-dom'
import type {
  BodyshopRecoveryPreviewDataset,
  InvoiceRecoveryPreviewRow,
} from '../lib/bodyshopRecoveryPreview'
import { convertToCSV, downloadCSV } from '../lib/exportUtils'
import {
  buildRecoveryPreviewIssuesDashboard,
  buildRecoveryPreviewIssueChaseExportContext,
  dedupeIssueCasesForChaseExport,
  emailReconDeepLink,
  filterRecoveryPreviewIssueCases,
  recoveryPreviewIssueChaseExportFilename,
  recoveryPreviewIssueChaseExportRows,
  RECOVERY_PREVIEW_ISSUE_CHASE_EXPORT_HEADERS,
  recoveryPreviewIssueSearchHits,
  RECOVERY_PREVIEW_ISSUE_GROUPS,
  recoveryPreviewIssueNatureLabel,
  type RecoveryPreviewIssueKpiId,
} from '../lib/bodyshopRecoveryPreviewIssues'
import {
  applyClaimIntimationFromImportForCards,
  type ClaimIntimationBulkApplySummary,
} from '../lib/api/bodyshopClaimIntimationImport'
import type { InsuranceReconMailboxFilter } from '../lib/insuranceReconAudit'
import type { RecoveryPreviewListFilters } from '../lib/bodyshopRecoveryPreviewAr'

function inr(v: number | null | undefined, detailed = false) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', {
    minimumFractionDigits: detailed ? 2 : 0,
    maximumFractionDigits: detailed ? 2 : 0,
  })}`
}

function gapCell(v: number | null | undefined) {
  if (v == null || Math.abs(v) < 0.005) return '—'
  const sign = v > 0 ? '+' : ''
  return `${sign}${inr(v, true)}`
}

function kpiMailboxFilter(kpi: RecoveryPreviewIssueKpiId): InsuranceReconMailboxFilter | undefined {
  const map: Partial<Record<RecoveryPreviewIssueKpiId, InsuranceReconMailboxFilter>> = {
    no_card: 'NO_CARD',
    ref_missing: 'REF_MISSING',
    post_missing: 'POST_MISSING',
    amount_mismatch: 'AMOUNT_MISMATCH',
    batch_leak: 'BATCH_LEAK',
    duplicate_evidence: 'needs_action',
    excluded_evidence: 'excluded',
    do_gaps: 'DO_CAPTURE_MISSING',
  }
  return map[kpi]
}

type Props = {
  dataset: BodyshopRecoveryPreviewDataset
  /** Period-scoped preview rows (same as Recovery tab); drives settlement-only / DMS invoice issues. */
  invoiceRows?: InvoiceRecoveryPreviewRow[]
  listFilters: RecoveryPreviewListFilters
  loading: boolean
  onReload?: () => void | Promise<void>
}

function bulkApplyWouldChange(s: ClaimIntimationBulkApplySummary['counts']): number {
  return (
    (s.applied_empty ?? 0) +
    (s.applied_confident ?? 0) +
    (s.applied_overwrite ?? 0)
  )
}

function formatBulkApplyPreview(s: ClaimIntimationBulkApplySummary['counts']): string {
  return (
    `Will update workshop claim: ${bulkApplyWouldChange(s)}\n` +
    `  (empty: ${s.applied_empty ?? 0}, confident: ${s.applied_confident ?? 0}, overwrite: ${s.applied_overwrite ?? 0})\n` +
    `Already correct (skipped_same): ${s.skipped_same ?? 0}\n` +
    `No VISOF row for JC (skipped_no_import): ${s.skipped_no_import ?? 0}\n` +
    `Different claim, not overwritten (skipped_conflict): ${s.skipped_conflict ?? 0}\n` +
    `No card (skipped_no_card): ${s.skipped_no_card ?? 0}`
  )
}

export function BodyshopRecoveryPreviewIssuesPanel({
  dataset,
  invoiceRows,
  listFilters,
  loading,
  onReload,
}: Props) {
  const { search } = listFilters
  const [shortPaymentPct, setShortPaymentPct] = useState(loadFollowUpShortPaymentPct)
  const [claimApplyBusy, setClaimApplyBusy] = useState(false)

  const applyShortPaymentPct = useCallback((raw: number) => {
    const next = clampFollowUpShortPaymentPct(raw)
    setShortPaymentPct(next)
    saveFollowUpShortPaymentPct(next)
  }, [])

  const dash = useMemo(
    () =>
      buildRecoveryPreviewIssuesDashboard(dataset, {
        invoiceRows,
        followUpShortPaymentPct: shortPaymentPct,
        listFilters,
      }),
    [dataset, invoiceRows, shortPaymentPct, listFilters],
  )
  const [kpi, setKpi] = useState<RecoveryPreviewIssueKpiId | 'all'>('all')

  const invoiceRowsForIssues = invoiceRows ?? dataset.rows

  const chaseCtx = useMemo(
    () => buildRecoveryPreviewIssueChaseExportContext(dataset, invoiceRowsForIssues),
    [dataset, invoiceRowsForIssues],
  )

  const pageFilterCtx = useMemo(
    () => ({ ctx: chaseCtx, invoiceRows: invoiceRowsForIssues }),
    [chaseCtx, invoiceRowsForIssues],
  )

  const searchIndex = useMemo(
    () => recoveryPreviewIssueSearchHits(dash.cases, listFilters, pageFilterCtx),
    [dash.cases, listFilters, pageFilterCtx],
  )

  const searchActive = search.trim().length > 0

  const hitCountByKpi = useMemo(() => {
    const m = new Map<RecoveryPreviewIssueKpiId, number>()
    for (const h of searchIndex.hits) m.set(h.id, h.unique_claims)
    return m
  }, [searchIndex.hits])

  const filtered = useMemo(
    () => filterRecoveryPreviewIssueCases(dash.cases, listFilters, kpi, pageFilterCtx),
    [dash.cases, listFilters, kpi, pageFilterCtx],
  )

  const exportCases = useMemo(
    () => dedupeIssueCasesForChaseExport(filtered),
    [filtered],
  )

  const kpiLabelById = useMemo(
    () => Object.fromEntries(dash.kpis.map((k) => [k.id, k.label])) as Partial<
      Record<RecoveryPreviewIssueKpiId, string>
    >,
    [dash.kpis],
  )

  const claimApplyCardIds = useMemo(() => {
    const ids = new Set<number>()
    for (const c of filtered) {
      if (c.repair_card_id != null) ids.add(c.repair_card_id)
    }
    return [...ids]
  }, [filtered])

  const runVisofClaimBulkApply = useCallback(
    async (forceVisofSource: boolean) => {
      if (claimApplyCardIds.length === 0) return
      setClaimApplyBusy(true)
      try {
        const preview = await applyClaimIntimationFromImportForCards(claimApplyCardIds, true, {
          forceVisofSource,
        })
        const wouldApply = bulkApplyWouldChange(preview.counts)
        const conflicts = preview.counts.skipped_conflict ?? 0
        const mode = forceVisofSource
          ? 'VISOF source of truth (overwrite workshop claim when VISOF differs)'
          : 'Safe apply (empty + mail-recon confident only)'
        const ok = window.confirm(
          `${mode}\n${claimApplyCardIds.length} repair cards in current filter\n\n` +
            `${formatBulkApplyPreview(preview.counts)}\n\n` +
            (forceVisofSource
              ? 'Conflicts with a VISOF row will be overwritten. Cards with no VISOF import are unchanged.\n\n'
              : conflicts > 0
                ? `${conflicts} card(s) have a different workshop claim than VISOF — use “VISOF source” to overwrite those.\n\n`
                : '') +
            'Apply now?',
        )
        if (!ok) return
        const live = await applyClaimIntimationFromImportForCards(claimApplyCardIds, false, {
          forceVisofSource,
        })
        window.alert(
          `Done. Updated ${bulkApplyWouldChange(live.counts)} workshop claim(s).\n\n${formatBulkApplyPreview(live.counts)}`,
        )
        await onReload?.()
      } catch (e) {
        window.alert(e instanceof Error ? e.message : String(e))
      } finally {
        setClaimApplyBusy(false)
      }
    },
    [claimApplyCardIds, onReload],
  )

  const insurerOptions = useMemo(() => {
    const set = new Set<string>()
    for (const c of dash.cases) {
      if (c.insurer) set.add(c.insurer)
    }
    return [...set].sort()
  }, [dash.cases])

  return (
    <section className="recov-ar-panel recov-ar-issues" aria-label="Insurance automation issues">
      <header className="recov-ar-issues__head">
        <h2 className="recov-ar-panel-title">Issues — automation diagnostics</h2>
        <p className="recov-ar-inv-meta">{dash.baseline_note}</p>
        <p className="recov-ar-inv-meta">
          Loaded {dash.mailbox_rows_loaded.toLocaleString('en-IN')} mailbox claims ·{' '}
          {dash.managed_open_loaded.toLocaleString('en-IN')} open managed exceptions ·{' '}
          <strong>{dash.unique_claims_with_issues.toLocaleString('en-IN')}</strong> unique claims ·{' '}
          {dash.total_issue_tags.toLocaleString('en-IN')} issue tags (overlap allowed)
        </p>
        <p className="recov-ar-inv-meta">
          Snapshot: {new Date(dash.loaded_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
        </p>
        <p className="recov-ar-inv-meta">
          Use the page <strong>Search</strong> box for a global lookup across all issue KPIs — results show which
          card(s) contain the claim, then click that card or the table below for details.
        </p>
        {dash.follow_up_skipped_mailbox_unavailable ? (
          <p className="recov-ar-issues__mailbox-warn" role="alert">
            Email Recon mailbox could not be loaded
            {dash.follow_up_mailbox_error ? ` (${dash.follow_up_mailbox_error})` : ''}. Follow-Up KPIs are withheld
            — refresh after recon access is restored. Other automation issue KPIs may still use loaded mailbox rows.
          </p>
        ) : dash.follow_up_mailbox_status === 'empty' ? (
          <p className="recov-ar-inv-meta">
            Email Recon mailbox loaded with zero claim rows (successful empty result). Follow-Up uses invoice + mailbox
            evidence only — No Advisory counts reflect validated advice absence, not a load failure.
          </p>
        ) : null}
      </header>

      {searchActive ? (
        <div className="recov-ar-issues__search-hits" role="status" aria-live="polite">
          <p className="recov-ar-issues__search-hits-title">
            Search <strong>&ldquo;{search.trim()}&rdquo;</strong>
            {searchIndex.total_unique_claims > 0 ? (
              <>
                {' '}
                — {searchIndex.total_unique_claims.toLocaleString('en-IN')} unique claim
                {searchIndex.total_unique_claims === 1 ? '' : 's'} in{' '}
                {searchIndex.hits.length.toLocaleString('en-IN')} KPI card
                {searchIndex.hits.length === 1 ? '' : 's'}
              </>
            ) : (
              <> — no matches (try claim, VRN, JC, match_key, card #, UTR, invoice)</>
            )}
          </p>
          {searchIndex.hits.length > 0 ? (
            <div className="recov-ar-issues__search-chips">
              {searchIndex.hits.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className={`recov-ar-issues__search-chip${kpi === h.id ? ' is-active' : ''}`}
                  onClick={() => setKpi(h.id)}
                  title={`${h.unique_claims} claim(s) · ${h.issue_tags} tag(s)`}
                >
                  <span className="recov-ar-issues__search-chip-l">{h.label}</span>
                  <span className="recov-ar-issues__search-chip-n">{h.unique_claims}</span>
                </button>
              ))}
              <button
                type="button"
                className={`recov-ar-issues__search-chip recov-ar-issues__search-chip--all${
                  kpi === 'all' ? ' is-active' : ''
                }`}
                onClick={() => setKpi('all')}
              >
                <span className="recov-ar-issues__search-chip-l">All matching KPIs</span>
                <span className="recov-ar-issues__search-chip-n">{searchIndex.total_unique_claims}</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {RECOVERY_PREVIEW_ISSUE_GROUPS.map((group) => {
        const groupKpis = dash.kpis.filter((k) => k.group_id === group.id)
        return (
          <div key={group.id} className="recov-ar-issues__group">
            <div className="recov-ar-issues__group-head">
              <h3 className="recov-ar-issues__group-title">{group.title}</h3>
              {group.id === 'follow_up' ? (
                <label className="recov-ar-issues__short-pay-pct">
                  Short payment tolerance
                  <input
                    type="number"
                    className="recov-ar-issues__short-pay-input"
                    min={0}
                    max={50}
                    step={0.5}
                    value={shortPaymentPct}
                    title="Flag when advisory received is below invoice minus this percent of invoice"
                    onChange={(e) => applyShortPaymentPct(Number(e.target.value))}
                  />
                  % of invoice
                </label>
              ) : null}
            </div>
            <p className="recov-ar-inv-meta">{group.description}</p>
            <div className="recov-ar-issues__kpis">
              {groupKpis.map((k) => {
                const searchMatches = hitCountByKpi.get(k.id) ?? 0
                const searchDim =
                  searchActive && searchMatches === 0 && searchIndex.total_unique_claims > 0
                return (
                <button
                  key={k.id}
                  type="button"
                  className={`recov-ar-issues__kpi${kpi === k.id ? ' is-active' : ''}${
                    searchActive && searchMatches > 0 ? ' is-search-hit' : ''
                  }${searchDim ? ' is-search-dim' : ''}`}
                  onClick={() => setKpi((prev) => (prev === k.id ? 'all' : k.id))}
                  title={
                    searchActive && searchMatches > 0
                      ? `${searchMatches} search match(es) · ${k.hint}`
                      : k.hint
                  }
                  aria-pressed={kpi === k.id}
                >
                  <span className="recov-ar-issues__kpi-n">{k.unique_claims.toLocaleString('en-IN')}</span>
                  <span className="recov-ar-issues__kpi-l">{k.label}</span>
                  {searchActive && searchMatches > 0 ? (
                    <span className="recov-ar-issues__kpi-match">
                      {searchMatches} search match{searchMatches === 1 ? '' : 'es'}
                    </span>
                  ) : null}
                  <span className="recov-ar-issues__kpi-s">
                    {k.issue_tags} tag{k.issue_tags === 1 ? '' : 's'} · {k.hint}
                  </span>
                </button>
              )})}
            </div>
          </div>
        )
      })}

      <div className="recov-ar-issues__toolbar">
        <span className="recov-ar-drill-bar__label">
          Showing <strong>{filtered.length.toLocaleString('en-IN')}</strong> case
          {filtered.length === 1 ? '' : 's'}
          {kpi !== 'all' ? (
            <>
              {' '}
              · filter: <strong>{dash.kpis.find((x) => x.id === kpi)?.label ?? kpi}</strong>
            </>
          ) : null}
        </span>
        {kpi !== 'all' ? (
          <button type="button" className="btn btn--sm" onClick={() => setKpi('all')}>
            Clear KPI filter
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn--sm"
          disabled={loading || exportCases.length === 0}
          title="Insurer chase CSV for the current Issues filter (branch, insurer, search, KPI). One row per invoice/claim; standardized insurer and split claim numbers."
          onClick={() => {
            const label = kpi !== 'all' ? dash.kpis.find((x) => x.id === kpi)?.label : undefined
            const rows = recoveryPreviewIssueChaseExportRows({
              cases: filtered,
              ctx: chaseCtx,
              allInvoiceRows: invoiceRowsForIssues,
              kpiLabels: kpiLabelById,
              dedupe: true,
            })
            const csv = convertToCSV(rows as Array<Record<string, unknown>>, [
              ...RECOVERY_PREVIEW_ISSUE_CHASE_EXPORT_HEADERS,
            ])
            downloadCSV(
              `\ufeff${csv}`,
              `${recoveryPreviewIssueChaseExportFilename(kpi, label)}.csv`,
            )
          }}
        >
          Export CSV ({exportCases.length.toLocaleString('en-IN')}
          {exportCases.length !== filtered.length
            ? ` of ${filtered.length.toLocaleString('en-IN')} table rows`
            : ''}
          )
        </button>
        <button
          type="button"
          className="btn btn--sm"
          disabled={loading || claimApplyBusy || claimApplyCardIds.length === 0}
          title="Fill blank workshop claims and overwrite only when mail recon supports VISOF (DBL-0163)"
          onClick={() => void runVisofClaimBulkApply(false)}
        >
          {claimApplyBusy ? 'Applying…' : `Apply VISOF (safe) (${claimApplyCardIds.length})`}
        </button>
        <button
          type="button"
          className="btn btn--sm"
          disabled={loading || claimApplyBusy || claimApplyCardIds.length === 0}
          title="VISOF Claim Detail is source of truth: overwrite workshop claim intimation when latest VISOF IC claim differs (still skips job cards with no VISOF import)"
          onClick={() => void runVisofClaimBulkApply(true)}
        >
          {claimApplyBusy ? 'Applying…' : `VISOF source (${claimApplyCardIds.length})`}
        </button>
        {insurerOptions.length > 0 ? (
          <span className="recov-ar-inv-meta">
            Insurers in issues: {insurerOptions.length} (use page Insurance filter)
          </span>
        ) : null}
      </div>

      <div className="brx-recov-preview-table-wrap recov-ar-table-wrap recov-ar-issues__table-wrap">
        <table className="brx-recov-table brx-recov-preview-table recov-ar-table recov-ar-issues__table">
          <thead>
            <tr>
              <th>Nature</th>
              <th>Insurer / claim</th>
              <th>VRN · JC</th>
              <th>Card</th>
              <th className="num">Advice M/G/T</th>
              <th className="num">Posted M/G/T</th>
              <th className="num">Gap M/G/T</th>
              <th>Blocking reason</th>
              <th>Automation</th>
              <th>Evidence &amp; links</th>
            </tr>
          </thead>
          <tbody>
            {loading && filtered.length === 0 && (
              <tr>
                <td colSpan={10}>Loading…</td>
              </tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={10}>No open issues for this filter (resolved claims drop off on refresh).</td>
              </tr>
            )}
            {filtered.map((c) => {
              const mbFilter = kpi !== 'all' ? kpiMailboxFilter(kpi) : undefined
              const reconHref = emailReconDeepLink(
                c.match_key,
                mbFilter ?? (c.kinds.includes('no_card') ? 'NO_CARD' : undefined),
              )
              const repairHref =
                c.repair_card_id != null
                  ? `/bodyshop-repair/board/car/${c.repair_card_id}`
                  : null
              return (
                <tr key={c.issue_row_key}>
                  <td>
                    <span className={`recov-ar-issues__nature recov-ar-issues__nature--${c.nature}`}>
                      {recoveryPreviewIssueNatureLabel(c.nature)}
                    </span>
                    <div className="recov-ar-issues__sub">
                      {c.kinds.join(', ')}
                      {c.managed_codes.length ? ` · P8: ${c.managed_codes.join(', ')}` : ''}
                    </div>
                  </td>
                  <td>
                    <div>{c.insurer ?? '—'}</div>
                    <div className="recov-ar-issues__sub" title={c.match_key ?? undefined}>
                      {c.claim_raw ?? c.claim_norm ?? c.match_key ?? '—'}
                    </div>
                    {c.invoice_number ? (
                      <div className="recov-ar-issues__sub">Inv {c.invoice_number}</div>
                    ) : null}
                  </td>
                  <td>
                    <div>{c.vehicle ?? '—'}</div>
                    <div className="recov-ar-issues__sub">{c.job_card_no ?? '—'}</div>
                  </td>
                  <td>
                    {c.repair_card_id != null ? (
                      <>
                        <div>#{c.repair_card_id}</div>
                        {repairHref ? (
                          <Link className="recov-ar-issues__link" to={repairHref}>
                            Repair card
                          </Link>
                        ) : null}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="num">
                    {inr(c.advised_main, true)}
                    <br />
                    <span className="recov-ar-issues__sub">
                      {inr(c.advised_gst, true)} / {inr(c.advised_tds, true)}
                    </span>
                  </td>
                  <td className="num">
                    {inr(c.posted_main, true)}
                    <br />
                    <span className="recov-ar-issues__sub">
                      {inr(c.posted_gst, true)} / {inr(c.posted_tds, true)}
                    </span>
                  </td>
                  <td className="num">
                    {gapCell(c.gap_main)}
                    <br />
                    <span className="recov-ar-issues__sub">
                      {gapCell(c.gap_gst)} / {gapCell(c.gap_tds)}
                    </span>
                  </td>
                  <td>
                    <div>{c.blocking_reason}</div>
                    {c.action_code ? (
                      <div className="recov-ar-issues__sub">action_code {c.action_code}</div>
                    ) : null}
                    {c.suggested_reference || c.advised_utr ? (
                      <div className="recov-ar-issues__sub">
                        UTR {c.advised_utr ?? '—'} · sugg. {c.suggested_reference ?? '—'}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <span className="recov-ar-issues__auto">{c.automation_status}</span>
                    <div className="recov-ar-issues__sub">{c.evidence_label ?? '—'}</div>
                    <div className="recov-ar-issues__sub">Mail ts: {c.mail_received_label ?? '—'}</div>
                  </td>
                  <td>
                    <Link className="recov-ar-issues__link" to={reconHref}>
                      Email Recon
                    </Link>
                    {c.source_event_id ? (
                      <div className="recov-ar-issues__sub" title={c.source_event_id}>
                        evt {c.source_event_id.slice(0, 28)}
                        {c.source_event_id.length > 28 ? '…' : ''}
                      </div>
                    ) : null}
                    {c.email_subject ? (
                      <div className="recov-ar-issues__sub" title={c.email_subject}>
                        {c.email_subject.length > 48 ? `${c.email_subject.slice(0, 48)}…` : c.email_subject}
                      </div>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}