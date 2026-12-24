import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import DateRangeFilter, { currentMonthRange, type DateRange } from '../components/DateRangeFilter'
import {
  applyRecoveryPreviewPeriod,
  loadBodyshopRecoveryPreviewDataset,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
} from '../lib/bodyshopRecoveryPreview'
import {
  buildRecoveryPreviewArDashboard,
  buildRecoveryPreviewCaseRows,
  caseRepairCardInvoiceAmount,
  currentIndianFyStartYear,
  indianFyLabel,
  matchesListFilters,
  periodFromDateRange,
  RECOVERY_PREVIEW_DO_GAP_PENDING,
  RECOVERY_PREVIEW_EMAIL_EXCESS_PENDING,
  RECOVERY_PREVIEW_EMAIL_INSURER_DUE_PENDING,
  rowMatchesArDrill,
  rowMatchesRecoveryCaseDrill,
  recoveryDrillLabel,
  sumRecoveryCaseDrillColumn,
  sumRecoveryUniqueInvoiceDrillColumn,
  type ArDrillFocus,
  type PreviewTab,
  type RecoveryPreviewCaseRow,
  type RecoveryPreviewFinancialPanels,
  type RecoveryPreviewListFilters,
} from '../lib/bodyshopRecoveryPreviewAr'
import {
  APPLIED_AUTO_ADVICE_AMOUNT_LABEL,
  APPLIED_AUTO_KPI_TOOLTIP,
  APPLIED_AUTO_PROVENANCE_NOTE,
  APPLIED_AUTO_TRACKING_SINCE_LABEL,
  buildAppliedAutoDashboard,
  shortJobCardNo,
  fmtAppliedAutoMailOrUnverified,
  fmtAppliedAutoMailboxReceived,
  type AppliedAutoDrillFocus,
} from '../lib/bodyshopRecoveryPreviewAppliedAuto'
import { AppliedAutoUniqueTableRows } from '../components/AppliedAutoUniqueTableRows'
import {
  APPLIED_AUTO_OPS_METRICS,
  fetchAppliedAutoOperations,
  inr as inrOps,
  type AppliedAutoOpsDetailRow,
  type AppliedAutoOpsHours,
  type AppliedAutoOperationsReport,
} from '../lib/bodyshopRecoveryPreviewAppliedAutoOps'
import {
  advisoryAgeingBucketLabel,
  attachAdvisoryToInvoicePeriodCases,
  isAdvisoryActionDrill,
  recoveryCaseAdvisoryStatusDisplay,
} from '../lib/bodyshopRecoveryPreviewAdvisory'
import { fetchIsAdmin } from '../lib/api/bodyshopSettlement'
import { BODYSHOP_INSURER_FILTER_UNRESOLVED, businessInsurerFilterToken } from '../lib/bodyshopInsurerIdentity'
import { BodyshopRecoveryPreviewIssuesPanel } from '../components/BodyshopRecoveryPreviewIssuesPanel'
import { emailReconDeepLink } from '../lib/bodyshopRecoveryPreviewIssues'

declare const __APP_BUILD_SHA__: string

const ALL = 'all'
const PREVIEW_BUILD = typeof __APP_BUILD_SHA__ !== 'undefined' ? __APP_BUILD_SHA__ : 'local'

function inr(v: number | null | undefined, detailed = false) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', {
    minimumFractionDigits: detailed ? 2 : 0,
    maximumFractionDigits: detailed ? 2 : 0,
  })}`
}

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(`${String(iso).slice(0, 10)}T00:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

function fmtApplyDateTime(iso: string | null | undefined) {
  if (!iso) return '—'
  return `${new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })} IST`
}

function opsUnmatchedStatusLower(row: AppliedAutoOpsDetailRow): string {
  return String(row.status ?? '').toLowerCase()
}

function opsUnmatchedIsCorrespondence(row: AppliedAutoOpsDetailRow): boolean {
  if (row.bucket !== 'unmatched') return false
  const st = opsUnmatchedStatusLower(row)
  return (
    st.includes('dealer_do_request')
    || st.includes('surveyor')
    || st.includes('dealer_claim')
    || st.includes('correspondence')
    || st.includes('supplementary')
  )
}

/** Ops SQL buckets unmatched ingest into do vs advice pipelines; dealer mail is not insurer advice. */
function opsLaneDisplayLabel(row: AppliedAutoOpsDetailRow): string {
  const lane = String(row.lane ?? '').toLowerCase()
  if (row.bucket === 'unmatched' && lane === 'advice') {
    if (opsUnmatchedIsCorrespondence(row)) return 'Correspondence'
    const st = opsUnmatchedStatusLower(row)
    if (st.includes('payment_advisory') || st.includes('insurer_payment') || st.includes('bank_only')) {
      return 'Payment advice'
    }
    return 'Other mail'
  }
  if (lane === 'do') return 'DO'
  if (lane === 'advice') return 'Payment advice'
  if (lane === 'invoice') return 'Invoice'
  return row.lane ?? '—'
}

function opsUnmatchedKindLabel(row: AppliedAutoOpsDetailRow): string | null {
  if (row.bucket !== 'unmatched') return null
  const amt = Number(row.amount_inr ?? 0)
  if (amt > 0.01) return 'Unresolved financial (no match key)'
  if (opsUnmatchedIsCorrespondence(row)) return 'Correspondence only (not applied auto)'
  return 'Mailbox intake (₹0, no claim key)'
}

function opsDetailMailboxSearch(row: AppliedAutoOpsDetailRow): string | null {
  return (
    row.match_key?.trim() ||
    (row.insurer && row.claim_norm ? `${row.insurer}|${row.claim_norm}` : null) ||
    row.claim_norm?.trim() ||
    row.source_event_id?.trim() ||
    null
  )
}

function AmtButton({
  label,
  value,
  focus,
  active,
  onPick,
  tone,
}: {
  label: string
  value: number | null | undefined
  focus: ArDrillFocus
  active: ArDrillFocus
  onPick: (f: ArDrillFocus) => void
  tone: 'inv' | 'recv' | 'out' | 'warn' | 'adj' | 'neutral'
}) {
  return (
    <button
      type="button"
      className={`recov-ar-amt recov-ar-amt--${tone}${active === focus ? ' is-active' : ''}`}
      onClick={() => onPick(active === focus ? 'all' : focus)}
      aria-pressed={active === focus}
    >
      <span className="recov-ar-amt__l">{label}</span>
      <span className="recov-ar-amt__v">{inr(value)}</span>
    </button>
  )
}

function CountKpiButton({
  label,
  count,
  sublabel,
  title,
  active,
  onPick,
}: {
  label: string
  count: number
  sublabel?: string
  title?: string
  active: boolean
  onPick: () => void
}) {
  return (
    <button
      type="button"
      className={`recov-ar-amt recov-ar-amt--auto${active ? ' is-active' : ''}`}
      onClick={onPick}
      aria-pressed={active}
      aria-expanded={active}
      title={title}
    >
      <span className="recov-ar-amt__l">{label}</span>
      <span className="recov-ar-amt__v">{count.toLocaleString('en-IN')}</span>
      {sublabel ? <span className="recov-ar-amt__sub">{sublabel}</span> : null}
    </button>
  )
}

export default function BodyshopRecoveryPreviewPage() {
  const [adminChecked, setAdminChecked] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dataset, setDataset] = useState<BodyshopRecoveryPreviewDataset | null>(null)

  const [dateRange, setDateRange] = useState<DateRange>(() => currentMonthRange())
  const [branch, setBranch] = useState(ALL)
  const [insurer, setInsurer] = useState(ALL)
  const [search, setSearch] = useState('')
  const [showHistorical, setShowHistorical] = useState(false)
  const [tab, setTab] = useState<PreviewTab>('recovery')
  const [drill, setDrill] = useState<ArDrillFocus>('all')
  const [appliedAutoOpen, setAppliedAutoOpen] = useState(false)
  const [appliedAutoDrill, setAppliedAutoDrill] = useState<AppliedAutoDrillFocus>('unique')
  const [appliedAutoOpsHours, setAppliedAutoOpsHours] = useState<AppliedAutoOpsHours>(48)
  const [appliedAutoOps, setAppliedAutoOps] = useState<AppliedAutoOperationsReport | null>(null)
  const [appliedAutoOpsErr, setAppliedAutoOpsErr] = useState<string | null>(null)
  const [appliedAutoOpsFocus, setAppliedAutoOpsFocus] = useState<string | null>(null)

  useEffect(() => {
    if (!appliedAutoOpen || !isAdmin) return
    let cancelled = false
    setAppliedAutoOpsErr(null)
    void fetchAppliedAutoOperations(appliedAutoOpsHours).then(
      (r) => {
        if (!cancelled) setAppliedAutoOps(r)
      },
      (e) => {
        if (!cancelled) {
          const msg =
            e instanceof Error
              ? e.message
              : e && typeof e === 'object' && 'message' in e
                ? String((e as { message: unknown }).message)
                : String(e)
          setAppliedAutoOpsErr(msg)
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [appliedAutoOpen, appliedAutoOpsHours, isAdmin])
  const caseTableRef = useRef<HTMLDivElement>(null)

  const fyStart = useMemo(() => currentIndianFyStartYear(), [])

  const scrollToCaseTable = useCallback(() => {
    if (tab !== 'recovery') return
    requestAnimationFrame(() => {
      caseTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }, [tab])

  const pickDrill = useCallback(
    (next: ArDrillFocus) => {
      setDrill((prev) => (prev === next ? 'all' : next))
      scrollToCaseTable()
    },
    [scrollToCaseTable],
  )

  async function load() {
    setLoading(true)
    setError(null)
    try {
      setDataset(await loadBodyshopRecoveryPreviewDataset())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load preview')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const ok = await fetchIsAdmin()
        if (!cancelled) {
          setIsAdmin(ok)
          setAdminChecked(true)
        }
      } catch {
        if (!cancelled) {
          setIsAdmin(false)
          setAdminChecked(true)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (isAdmin) void load()
  }, [isAdmin])

  const period = useMemo(() => periodFromDateRange(dateRange), [dateRange])
  const periodView = useMemo(() => {
    if (!dataset) return null
    return applyRecoveryPreviewPeriod(
      dataset.rows,
      period,
      dataset.legacy_recovery,
      dataset.payment_lines,
    )
  }, [dataset, period])

  const listFilters: RecoveryPreviewListFilters = useMemo(
    () => ({ branch, insurer, search, showHistorical }),
    [branch, insurer, search, showHistorical],
  )

  const dash = useMemo(() => {
    if (!periodView || !dataset) return null
    return buildRecoveryPreviewArDashboard({
      rows: periodView.rows,
      period,
      filters: listFilters,
      mailboxRows: dataset.mailbox_recon,
    })
  }, [periodView, period, listFilters, dataset])

  const appliedAuto = useMemo(() => {
    if (!periodView || !dataset) return null
    return buildAppliedAutoDashboard({
      events: dataset.auto_apply_events,
      rows: periodView.rows,
      period,
      filters: listFilters,
      drill: appliedAutoDrill,
      mailboxRows: dataset.mailbox_recon,
      claimIntimationByCardId: dataset.claim_intimation_by_card_id,
    })
  }, [periodView, dataset, period, listFilters, appliedAutoDrill])

  const filterOptions = useMemo(() => {
    const rows = periodView?.rows.filter((r) => r.in_period) ?? []
    const branches = new Set<string>()
    const insurers = new Map<string, string>()
    for (const r of rows) {
      if (r.branch) branches.add(r.branch)
      const companyId = r.invoice_business_company_id ?? r.business_company_id
      const key = businessInsurerFilterToken(companyId)
      const label = r.invoice_business_display_name ?? r.business_display_name ?? 'Unresolved / review'
      if (!insurers.has(key)) insurers.set(key, label)
    }
    return {
      branches: [...branches].sort(),
      insurers: [...insurers.entries()].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)),
    }
  }, [periodView, dataset])

  const caseRows = useMemo(() => {
    if (!periodView || !dataset) return []
    const claimIntimationByCardId = new Map(
      Object.entries(dataset.claim_intimation_by_card_id ?? {}).map(([id, claim]) => [
        Number(id),
        claim,
      ]),
    )
    const rows = buildRecoveryPreviewCaseRows({
      rows: periodView.rows,
      period,
      filters: listFilters,
      mailboxRows: dataset.mailbox_recon,
      claimIntimationByCardId,
    })
    return attachAdvisoryToInvoicePeriodCases(rows, dataset.mailbox_recon)
  }, [periodView, period, listFilters, dataset])

  const filtered = useMemo(() => {
    return (periodView?.rows ?? []).filter((r) => {
      if (!r.in_period) return false
      if (!matchesListFilters(r, listFilters)) return false
      return rowMatchesArDrill(r, drill, tab)
    })
  }, [periodView, listFilters, drill, tab])

  const filteredCases = useMemo(() => {
    if (tab !== 'recovery') return []
    return caseRows.filter((c) => rowMatchesRecoveryCaseDrill(c, drill))
  }, [caseRows, drill, tab])

  const drillSummary = useMemo(() => {
    if (tab !== 'recovery' || drill === 'all') return null
  const population = (periodView?.rows ?? []).filter(
      (r) => r.in_period && matchesListFilters(r, listFilters),
    )
    const uniqueAmt = sumRecoveryUniqueInvoiceDrillColumn(population, drill)
    const usePopulationDrill = uniqueAmt != null
    return {
      label: recoveryDrillLabel(drill),
      count: usePopulationDrill
        ? population.filter((r) => rowMatchesArDrill(r, drill, 'recovery')).length
        : filteredCases.length,
      amount: usePopulationDrill ? uniqueAmt : sumRecoveryCaseDrillColumn(filteredCases, drill),
    }
  }, [tab, drill, filteredCases, periodView?.rows, listFilters])

  function selectTab(next: PreviewTab) {
    setTab(next)
    if (next === 'recovery') setDrill('all')
    else if (next === 'insurance_recon') setDrill('ins_received')
    else if (next === 'issues') setDrill('all')
    else setDrill('excess_total')
  }

  if (!adminChecked) {
    return <div className="page acct-page recov-ar-page"><p className="recov-pagehead-hint">Checking access…</p></div>
  }
  if (!isAdmin) return <Navigate to="/bodyshop-recovery" replace />

  const inv = dash?.invoicing
  const mx = dash?.matrix
  const ir = dash?.insurance_recon
  const panels = dash?.panels

  return (
    <div className="page acct-page recov-ar-page">
      <header className="recov-ar-header">
        <PageHead title="Bodyshop Recovery" fy={indianFyLabel(fyStart)} build={PREVIEW_BUILD} />
        <div className="acct-pagehead-actions">
          <Link to="/bodyshop-recovery" className="btn btn--sm">Legacy</Link>
          <button type="button" className="btn btn--sm" onClick={() => void load()} disabled={loading}>
            {loading ? '…' : 'Refresh'}
          </button>
        </div>
      </header>

      {error && <div className="brx-settle-banner recov-ar-banner">{error}</div>}

      <div className="acct-filter-strip recov-ar-filter-strip">
        <div className="acct-date-range">
          <DateRangeFilter
            range={dateRange}
            onChange={setDateRange}
            label="Period:"
            includeAll
            allLabel="All"
            stackCustomDates
          />
        </div>
        <input
          className="inp recov-ar-search"
          placeholder={
            tab === 'issues'
              ? 'Search all issue KPIs (claim, VRN, JC, card #, UTR…)'
              : 'Search'
          }
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label={tab === 'issues' ? 'Global issues search' : 'Search'}
        />
        <span className="cft__label">Branch</span>
        <select className="cft__sel" value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value={ALL}>All</option>
          {filterOptions.branches.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <span className="cft__label">Insurance Co.</span>
        <select
          className="cft__sel"
          value={insurer}
          onChange={(e) => setInsurer(e.target.value)}
          title="Insurance company (insurer)"
        >
          <option value={ALL}>All insurance companies</option>
          <option value={BODYSHOP_INSURER_FILTER_UNRESOLVED}>Unresolved / review</option>
          {filterOptions.insurers.map((b) => (
            <option key={b.key} value={b.key}>{b.label}</option>
          ))}
        </select>
        <label className="brx-recov-preview-chk">
          <input type="checkbox" checked={showHistorical} onChange={(e) => setShowHistorical(e.target.checked)} />
          Pre-ledger DMS
        </label>
      </div>

      <nav className="recov-ar-tabs" aria-label="Recovery views">
        {(
          [
            ['recovery', 'Recovery'],
            ['insurance_recon', 'Insurance Recon'],
            ['excess', 'Excess / Refunds'],
            ['issues', 'Issues'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`recov-ar-tab${tab === id ? ' is-active' : ''}`}
            onClick={() => selectTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      {dash && tab === 'recovery' && (
        <section className="recov-ar-summary">
          {dash.management ? (
            <section className="recov-ar-mgmt" aria-label="Invoice financial position">
              <div className="recov-ar-inv-row recov-ar-inv-row--four">
                <AmtButton
                  label="Total Invoice"
                  value={dash.management.total_invoice}
                  focus="total_invoice"
                  active={drill}
                  onPick={pickDrill}
                  tone="inv"
                />
                <AmtButton
                  label="Applied Settlement"
                  value={dash.management.applied_settlement}
                  focus="received_total"
                  active={drill}
                  onPick={pickDrill}
                  tone="recv"
                />
                <AmtButton
                  label="Approved Waiver"
                  value={dash.management.approved_waiver}
                  focus="ins_adjusted"
                  active={drill}
                  onPick={pickDrill}
                  tone="adj"
                />
                <AmtButton
                  label="Total Outstanding"
                  value={dash.management.total_outstanding}
                  focus="outstanding_total"
                  active={drill}
                  onPick={pickDrill}
                  tone="out"
                />
              </div>
              <p className="recov-ar-inv-meta">
                {inv?.dms_invoice_count ?? 0} DMS invoices in period (deduped) · DMS is source of truth for
                invoice amount
              </p>
              <p className="recov-ar-inv-meta">
                {dash.management.settled_pct != null
                  ? `${dash.management.settled_pct.toLocaleString('en-IN')}% settled on applied settlement`
                  : '—'}{' '}
                · Recorded settlement (gross) {inr(dash.management.settlement_recorded_gross)} · Excess / refund
                liability {inr(dash.management.excess_total)} (not in outstanding)
              </p>
              <div className="recov-ar-inv-row recov-ar-inv-row--four">
                <AmtButton
                  label="Insurance Due"
                  value={dash.management.insurance_due}
                  focus="ins_outstanding"
                  active={drill}
                  onPick={pickDrill}
                  tone="out"
                />
                <AmtButton
                  label="Customer Due"
                  value={dash.management.customer_due}
                  focus="cust_outstanding"
                  active={drill}
                  onPick={pickDrill}
                  tone="out"
                />
                <AmtButton
                  label="Unallocated Due"
                  value={dash.management.unallocated_due}
                  focus="unresolved_liability"
                  active={drill}
                  onPick={pickDrill}
                  tone="warn"
                />
                <CountKpiButton
                  label="Applied Auto"
                  count={appliedAuto?.kpi.unique_cards ?? 0}
                  sublabel="Unique repair cards · View details"
                  title={APPLIED_AUTO_KPI_TOOLTIP}
                  active={appliedAutoOpen}
                  onPick={() => {
                    setAppliedAutoOpen((o) => !o)
                    if (!appliedAutoOpen) setAppliedAutoDrill('unique')
                  }}
                />
              </div>
            </section>
          ) : null}
          {appliedAutoOpen && appliedAuto && (
            <section className="recov-ar-applied-auto" aria-label="Applied Auto details">
              <h3 className="recov-ar-applied-auto__title">
                Applied Auto — Details
                <span
                  className="recov-ar-applied-auto__hint"
                  title={APPLIED_AUTO_KPI_TOOLTIP}
                  aria-label={APPLIED_AUTO_KPI_TOOLTIP}
                >
                  ⓘ
                </span>
              </h3>
              <div className="recov-ar-applied-auto__kpis">
                {(
                  [
                    ['do', 'DO Applied', appliedAuto.kpi.do_cards],
                    ['advice', 'Advice Applied', appliedAuto.kpi.advice_cards],
                    ['invoice', 'Invoice Applied', appliedAuto.kpi.invoice_cards],
                    ['unique', 'Unique', appliedAuto.kpi.unique_cards],
                  ] as const
                ).map(([id, label, n]) => (
                  <button
                    key={id}
                    type="button"
                    className={`recov-ar-applied-auto__chip${appliedAutoDrill === id ? ' is-active' : ''}`}
                    onClick={() => setAppliedAutoDrill(id)}
                  >
                    <span className="recov-ar-applied-auto__chip-n">{n}</span>
                    <span className="recov-ar-applied-auto__chip-l">{label}</span>
                    <span className="recov-ar-applied-auto__chip-s">Repair cards</span>
                  </button>
                ))}
              </div>
              <p className="recov-ar-inv-meta">
                Logged since {APPLIED_AUTO_TRACKING_SINCE_LABEL}. First successful apply per card and category only —
                repeats, no-op reconciles and manual DMS entry do not add counts. Invoice auto-apply before{' '}
                {APPLIED_AUTO_TRACKING_SINCE_LABEL} is not in the log. {APPLIED_AUTO_PROVENANCE_NOTE}
              </p>
              <section className="recov-ar-applied-auto-ops" aria-label="Applied Auto operations">
                <h4 className="recov-ar-applied-auto-ops__title">Applied Auto — Operations</h4>
                <p className="recov-ar-inv-meta">
                  Nine operational metrics per lane (DO / Advice).{' '}
                  <strong>First KPI</strong> uses verified <code>first_applied_at</code> (ledger/settlement or live
                  log since {appliedAutoOps?.tracking_since?.slice(0, 10) ?? '7 Dec 2026'}). Rows marked{' '}
                  <em>unverified_estimated</em> in DB are excluded from “newly applied”.{' '}
                  <strong>Evidence received</strong> (advice ₹): sum of effective MAIN per distinct{' '}
                  <em>advice</em> ingest key in the window — not raw event columns, and not DO-only ingest keys
                  (DBL-0246). Do not add this row to drill-down row sums (double-count).{' '}
                  <strong>Financial update</strong> is ledger MAIN (advice) or settlement DO. Cumulative KPIs above
                  unchanged. <strong>5h / 24h / 48h</strong> here is rolling mailbox/apply activity — independent of
                  the invoice <strong>Period</strong> filter (that controls the JC/VRN table below).{' '}
                  <strong>Unmatched (null key)</strong> rows are mailbox events with no engine match key — insurer,
                  claim and VRN come from the Dot row when present, not from a repair card.{' '}
                  <strong>Blocked</strong> is identity or contradictory evidence only — mail/card DO gaps are{' '}
                  <strong>Eligible — awaiting auto-reconcile</strong> (engine{' '}
                  <code>insurance_recon_auto_apply_do_reconcile_batch</code> / deferred drain). Detail bucket{' '}
                  <code>already_aligned</code>: mail DO matches card within ₹0.50 precision.
                </p>
                <div className="recov-ar-applied-auto-ops__hours">
                  {([5, 24, 48] as const).map((h) => (
                    <button
                      key={h}
                      type="button"
                      className={`recov-ar-applied-auto__chip${appliedAutoOpsHours === h ? ' is-active' : ''}`}
                      onClick={() => {
                        setAppliedAutoOpsHours(h)
                        setAppliedAutoOpsFocus(null)
                      }}
                    >
                      Last {h}h
                    </button>
                  ))}
                </div>
                {appliedAutoOpsErr ? (
                  <p className="recov-pagehead-hint">Operations load failed: {appliedAutoOpsErr}</p>
                ) : !appliedAutoOps ? (
                  <p className="recov-pagehead-hint">Loading operations…</p>
                ) : (
                  <>
                    <p className="recov-ar-inv-meta">
                      Ingest {appliedAutoOps.ingest.distinct_emails} emails · sync{' '}
                      {appliedAutoOps.verification.sync_revision} · deferred queue{' '}
                      {appliedAutoOps.verification.deferred_queue_pending} · POST_MISSING eligible{' '}
                      {appliedAutoOps.verification.post_missing_eligible} · DO_CAPTURE{' '}
                      {appliedAutoOps.verification.do_capture_missing}
                    </p>
                    <div className="brx-recov-preview-table-wrap recov-ar-table-wrap">
                      <table className="brx-recov-table brx-recov-preview-table recov-ar-table">
                        <thead>
                          <tr>
                            <th>Metric</th>
                            <th className="num">DO count</th>
                            <th className="num">DO ₹</th>
                            <th className="num">Advice count</th>
                            <th className="num">Advice ₹</th>
                          </tr>
                        </thead>
                        <tbody>
                          {APPLIED_AUTO_OPS_METRICS.map(({ id, label }) => {
                            const d = appliedAutoOps.do[id]
                            const a = appliedAutoOps.advice[id]
                            const focusKey = id
                            return (
                              <tr key={id}>
                                <td>
                                  <button
                                    type="button"
                                    className="recov-ar-linkish"
                                    onClick={() =>
                                      setAppliedAutoOpsFocus((f) => (f === focusKey ? null : focusKey))
                                    }
                                  >
                                    {label}
                                  </button>
                                </td>
                                <td className="num">{d.count}</td>
                                <td className="num">{inrOps(d.amount_inr, true)}</td>
                                <td className="num">{a.count}</td>
                                <td className="num">{inrOps(a.amount_inr, true)}</td>
                              </tr>
                            )
                          })}
                          <tr>
                            <td>Financial update (ledger / settlement)</td>
                            <td className="num">{appliedAutoOps.do.financial_update.count}</td>
                            <td className="num">{inrOps(appliedAutoOps.do.financial_update.amount_inr, true)}</td>
                            <td className="num">{appliedAutoOps.advice.financial_update.count}</td>
                            <td className="num">
                              {inrOps(appliedAutoOps.advice.financial_update.amount_inr, true)}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                    {appliedAutoOpsFocus && (
                      <div className="brx-recov-preview-table-wrap recov-ar-table-wrap">
                        <p className="recov-ar-inv-meta">
                          Drill-down for{' '}
                          <strong>
                            {APPLIED_AUTO_OPS_METRICS.find((m) => m.id === appliedAutoOpsFocus)?.label ??
                              appliedAutoOpsFocus}
                          </strong>{' '}
                          (last {appliedAutoOpsHours}h) · up to 150 rows
                          {appliedAutoOpsFocus === 'unmatched' ? (
                            <>
                              {' '}
                              · <em>Correspondence</em> rows (dealer/surveyor mail, ₹0) are not auto-apply targets;{' '}
                              <em>Unresolved financial</em> rows have ₹ but no engine match key — use Email Recon.
                            </>
                          ) : null}
                        </p>
                        <table className="brx-recov-table brx-recov-preview-table recov-ar-table">
                          <thead>
                            <tr>
                              <th
                                title="DO vs payment-advice auto-apply. Unmatched dealer/correspondence mail is labelled Correspondence — not insurer payment advice."
                              >
                                Lane
                              </th>
                              <th>JC No.</th>
                              <th>VRN</th>
                              <th>Insurer</th>
                              <th>Claim</th>
                              <th>Match key / card</th>
                              <th className="num">₹</th>
                              <th>Status</th>
                              <th>Email</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(() => {
                              const drill = appliedAutoOps.details.filter(
                                (row: AppliedAutoOpsDetailRow) => row.bucket === appliedAutoOpsFocus,
                              )
                              if (drill.length === 0) {
                                return (
                                  <tr>
                                    <td colSpan={9}>
                                      No detail lines returned for this metric in the last {appliedAutoOpsHours}h (counts
                                      above are still valid). Try a longer window or another metric.
                                    </td>
                                  </tr>
                                )
                              }
                              return drill.slice(0, 150).map((row: AppliedAutoOpsDetailRow, idx: number) => {
                                const reconQ = opsDetailMailboxSearch(row)
                                const gmail =
                                  row.gmail_references?.trim().startsWith('http') === true
                                    ? row.gmail_references.trim()
                                    : null
                                return (
                                  <tr
                                    key={`${row.bucket}-${row.lane}-${row.source_event_id ?? row.match_key ?? row.repair_card_id}-${idx}`}
                                  >
                                    <td title={row.lane !== opsLaneDisplayLabel(row) ? `Ops bucket: ${row.lane}` : undefined}>
                                      {opsLaneDisplayLabel(row)}
                                    </td>
                                    <td title={row.job_card_no ?? undefined}>
                                      {row.job_card_no ? shortJobCardNo(row.job_card_no) : '—'}
                                    </td>
                                    <td>{row.reg_number ?? '—'}</td>
                                    <td title={row.insurer ?? undefined}>{row.insurer ?? '—'}</td>
                                    <td>{row.claim_norm ?? '—'}</td>
                                    <td>
                                      {row.repair_card_id ? (
                                        <Link to={`/bodyshop-repair/board/car/${row.repair_card_id}`}>
                                          {row.match_key ?? `Card ${row.repair_card_id}`}
                                        </Link>
                                      ) : (
                                        (row.match_key ?? '—')
                                      )}
                                    </td>
                                    <td className="num">{inrOps(Number(row.amount_inr ?? 0), true)}</td>
                                    <td>
                                      {opsUnmatchedKindLabel(row) ? (
                                        <span title={row.status ?? undefined}>{opsUnmatchedKindLabel(row)}</span>
                                      ) : (
                                        (row.status ?? '—')
                                      )}
                                      {opsUnmatchedKindLabel(row) && row.status ? (
                                        <div className="recov-ar-inv-meta" title={row.status}>
                                          {row.status.split('/').slice(1, 2).join('/') || row.status}
                                        </div>
                                      ) : null}
                                    </td>
                                    <td>
                                      {gmail ? (
                                        <a href={gmail} target="_blank" rel="noreferrer">
                                          Gmail
                                        </a>
                                      ) : reconQ ? (
                                        <Link to={emailReconDeepLink(reconQ)}>
                                          {row.email_subject
                                            ? row.email_subject.length > 36
                                              ? `${row.email_subject.slice(0, 36)}…`
                                              : row.email_subject
                                            : 'Email Recon'}
                                        </Link>
                                      ) : (
                                        '—'
                                      )}
                                      {row.source_event_id ? (
                                        <div className="recov-ar-inv-meta" title={row.source_event_id}>
                                          evt {row.source_event_id.slice(0, 22)}
                                          {row.source_event_id.length > 22 ? '…' : ''}
                                        </div>
                                      ) : null}
                                    </td>
                                  </tr>
                                )
                              })
                            })()}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}
              </section>
              <div className="brx-recov-preview-table-wrap recov-ar-table-wrap">
                <table className="brx-recov-table brx-recov-preview-table recov-ar-table recov-ar-applied-auto__table">
                  <thead>
                    <tr>
                      <th>JC No.</th>
                      <th>VRN</th>
                      <th>Invoice</th>
                      <th>Insurer</th>
                      {appliedAutoDrill === 'unique' ? (
                        <>
                          <th>Claim No.</th>
                          <th className="num">First DO</th>
                          <th title="Operational DO email received (linked claim)">DO mail</th>
                          <th title="Engine auto-apply timestamp">DO apply</th>
                          <th className="num">First invoice</th>
                          <th>Inv. apply</th>
                          <th className="num" title={APPLIED_AUTO_ADVICE_AMOUNT_LABEL}>
                            Advice total
                          </th>
                          <th title="Operational payment advisory email received (linked claim)">
                            Advice mail
                          </th>
                          <th title="Engine auto-apply timestamp for logged advice total">Advice apply</th>
                          <th>Detail</th>
                        </>
                      ) : (
                        <>
                          <th>Category</th>
                          <th className="num">Amount</th>
                          <th>
                            {appliedAutoDrill === 'do'
                              ? 'DO mail'
                              : appliedAutoDrill === 'advice'
                                ? 'Advice mail'
                                : 'Inv. mail'}
                          </th>
                          <th>Apply</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {appliedAutoDrill === 'unique' ? (
                      <AppliedAutoUniqueTableRows rows={appliedAuto.rows} />
                    ) : (
                      <>
                        {appliedAuto.rows.length === 0 && (
                          <tr>
                            <td colSpan={8}>No automatic applies in this period and filter.</td>
                          </tr>
                        )}
                        {appliedAuto.rows.map((r) => (
                          <tr key={r.repair_card_id}>
                            <td title={r.job_card_no}>{r.job_card_short}</td>
                            <td>{r.reg_number ?? '—'}</td>
                            <td>{r.invoice_number ?? '—'}</td>
                            <td>{r.insurance_company ?? '—'}</td>
                            <td>
                              {appliedAutoDrill === 'do'
                                ? 'DO Applied'
                                : appliedAutoDrill === 'invoice'
                                  ? 'Invoice Applied'
                                  : 'Advice Applied'}
                            </td>
                            <td className="num">{inr(r.amount_inr, true)}</td>
                            <td>
                              {appliedAutoDrill === 'do'
                                ? r.do_first
                                  ? fmtAppliedAutoMailOrUnverified(r.do_first, fmtAppliedAutoMailboxReceived)
                                  : '—'
                                : appliedAutoDrill === 'advice'
                                  ? r.advice_first
                                    ? fmtAppliedAutoMailOrUnverified(r.advice_first, fmtAppliedAutoMailboxReceived)
                                    : '—'
                                  : '—'}
                            </td>
                            <td>
                              {appliedAutoDrill === 'invoice'
                                ? fmtApplyDateTime(r.invoice_first?.applied_at)
                                : appliedAutoDrill === 'do'
                                  ? fmtApplyDateTime(r.do_first?.applied_at)
                                  : fmtApplyDateTime(r.advice_first?.applied_at)}
                            </td>
                          </tr>
                        ))}
                      </>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {panels ? (
            <RecoveryFinancialPanels panels={panels} drill={drill} onDrill={pickDrill} />
          ) : null}
        </section>
      )}

      {dash && tab === 'insurance_recon' && ir && (
        <section className="recov-ar-panel">
          <p className="recov-ar-panel-title">Validated mailbox · {ir.validated_claim_rows} claims</p>
          <table className="recov-ar-matrix recov-ar-recon-table">
            <thead>
              <tr>
                <th />
                <th className="num">Posted ledger</th>
                <th className="num">Mailbox validated</th>
                <th className="num">Difference</th>
              </tr>
            </thead>
            <tbody>
              <ReconRow label="Main" posted={ir.ledger_posted.main} advice={ir.mailbox_validated.main} gap={ir.component_gap.main} />
              <ReconRow label="GST" posted={ir.ledger_posted.gst} advice={ir.mailbox_validated.gst} gap={ir.component_gap.gst} />
              <ReconRow label="TDS" posted={ir.ledger_posted.tds} advice={ir.mailbox_validated.tds} gap={ir.component_gap.tds} />
              <ReconRow label="Total" posted={ir.ledger_posted.total} advice={ir.mailbox_validated.total} gap={ir.component_gap.total} bold />
            </tbody>
          </table>
          <p className="recov-ar-inv-meta">Unverified mail {inr(dash.unverified_mail_balance)}</p>
          <p className="recov-ar-inv-meta">
            Full mailbox queue (including unmatched / NO_CARD claims) uses the validated totals above; the Recovery tab compares
            email evidence only for repair cards in the invoice population.
          </p>
        </section>
      )}

      {dash && tab === 'excess' && mx && (
        <section className="recov-ar-panel recov-ar-inv-row">
          <AmtButton label="Insurance excess" value={mx.excess.insurance} focus="ins_excess" active={drill} onPick={setDrill} tone="warn" />
          <AmtButton label="Customer excess" value={mx.excess.customer} focus="cust_excess" active={drill} onPick={setDrill} tone="warn" />
          <AmtButton label="Total excess" value={mx.excess.total} focus="excess_total" active={drill} onPick={setDrill} tone="warn" />
        </section>
      )}

      {tab === 'issues' && dataset ? (
        <BodyshopRecoveryPreviewIssuesPanel
          dataset={dataset}
          invoiceRows={periodView?.rows}
          listFilters={listFilters}
          loading={loading}
          onReload={load}
          isAdmin={isAdmin}
        />
      ) : null}

      {tab !== 'issues' ? (
      <>
      <div ref={caseTableRef} className="recov-ar-case-table-anchor">
        <h3 className="recov-ar-case-table-title">
          {tab === 'recovery' ? 'Case details' : 'Rows'}
        </h3>
        {tab === 'recovery' && drillSummary ? (
          <div className="recov-ar-drill-bar">
            <span className="recov-ar-drill-bar__label">
              Selected: <strong>{drillSummary.label}</strong>
            </span>
            <span className="recov-ar-drill-bar__meta">
              {drillSummary.count.toLocaleString('en-IN')} case{drillSummary.count === 1 ? '' : 's'}
            </span>
            <span className="recov-ar-drill-bar__meta">
              Table total:{' '}
              <strong>
                {drillSummary.amount != null ? inr(drillSummary.amount, true) : '—'}
              </strong>
            </span>
            <button type="button" className="btn btn--sm recov-ar-drill-bar__clear" onClick={() => pickDrill('all')}>
              Clear filter
            </button>
            <span className="recov-ar-drill-bar__meta recov-ar-drill-bar__scope">
              Open a repair card from the job card link in the table below. Scroll horizontally to
              see all columns.
            </span>
          </div>
        ) : null}
        {tab === 'recovery' && !drillSummary ? (
          <p className="recov-ar-table-meta">
            {caseRows.length} cases · click a KPI to filter and reconcile
          </p>
        ) : null}
        {tab !== 'recovery' ? (
          <p className="recov-ar-table-meta">{filtered.length} rows · click amounts to filter</p>
        ) : null}
      </div>
      <div className="brx-recov-preview-table-wrap recov-ar-table-wrap recov-ar-case-table-wrap">
        {tab === 'recovery' ? (
          <RecoveryCaseTable loading={loading} cases={filteredCases} drill={drill} showTotals={drill !== 'all'} advisoryMode={isAdvisoryActionDrill(drill) || drill === 'do_only_cleared'} />
        ) : (
          <table className="brx-recov-table brx-recov-preview-table recov-ar-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>JC / VRN</th>
                <th>Invoice</th>
                <th className="num">Invoice (DMS)</th>
                <th className="num">Payable</th>
                <th className="num">Received</th>
                <th className="num">Due</th>
                <th className="num">Excess</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {loading && filtered.length === 0 && <tr><td colSpan={9}>Loading…</td></tr>}
              {!loading && filtered.length === 0 && <tr><td colSpan={9}>No rows</td></tr>}
              {filtered.map((r) => (
                <ArRow key={r.row_key} row={r} />
              ))}
            </tbody>
          </table>
        )}
      </div>
      </>
      ) : null}
    </div>
  )
}

function PageHead({ title, fy, build }: { title: string; fy: string; build: string }) {
  return (
    <div>
      <h1 className="recov-ar-title">{title}</h1>
      <span className="recov-ar-fy">
        {fy} · preview build <code>{build}</code>
      </span>
    </div>
  )
}

function DrillAmt({
  label,
  value,
  focus,
  active,
  onPick,
  tone,
  pendingTitle,
}: {
  label: string
  value: number | null | undefined
  focus?: ArDrillFocus
  active: ArDrillFocus
  onPick: (f: ArDrillFocus) => void
  tone: 'email' | 'repair' | 'recv' | 'out' | 'adj' | 'warn' | 'neutral' | 'gap'
  pendingTitle?: string
}) {
  const pending = value == null || pendingTitle
  return (
    <button
      type="button"
      className={`recov-ar-amt recov-ar-amt--${tone}${focus && active === focus ? ' is-active' : ''}${pending ? ' recov-ar-amt--pending' : ''}`}
      disabled={!focus}
      title={pendingTitle}
      onClick={() => focus && onPick(active === focus ? 'all' : focus)}
      aria-pressed={focus ? active === focus : undefined}
    >
      <span className="recov-ar-amt__l">{label}</span>
      <span className="recov-ar-amt__v">{pending ? '—' : inr(value)}</span>
    </button>
  )
}

function RecoveryFinancialPanels({
  panels,
  drill,
  onDrill,
}: {
  panels: RecoveryPreviewFinancialPanels
  drill: ArDrillFocus
  onDrill: (f: ArDrillFocus) => void
}) {
  const g = panels.comparable_gap
  return (
    <div className="recov-ar-fin">
      <section className="recov-ar-cust-strip" aria-label="Customer Recovery">
        <h4 className="recov-ar-cust-strip__title">Customer Recovery</h4>
        <div className="recov-ar-cust-strip__row">
          <DrillAmt label="Payable" value={panels.customer.payable} focus="cust_payable" active={drill} onPick={onDrill} tone="neutral" />
          <DrillAmt label="Received" value={panels.customer.received} focus="cust_received" active={drill} onPick={onDrill} tone="recv" />
          <DrillAmt label="Adjusted" value={panels.customer.adjusted} focus="cust_adjusted" active={drill} onPick={onDrill} tone="adj" />
          <DrillAmt label="Due" value={panels.customer.due} focus="cust_outstanding" active={drill} onPick={onDrill} tone="out" />
          <DrillAmt label="Excess / Refundable" value={panels.customer.excess} focus="cust_excess" active={drill} onPick={onDrill} tone="warn" />
        </div>
        {panels.no_do_liability > 0 ? (
          <p className="recov-ar-no-do">
            <button
              type="button"
              className={`recov-ar-no-do__btn${drill === 'unresolved_liability' ? ' is-active' : ''}`}
              onClick={() => onDrill('unresolved_liability')}
            >
              No-DO Liability <strong>{inr(panels.no_do_liability)}</strong>
            </button>
          </p>
        ) : null}
      </section>
      <div className="recov-ar-fin-panels">
        <section className="recov-ar-fin-panel recov-ar-fin-panel--email" aria-label="Email Recon">
          <h3 className="recov-ar-fin-panel__title">Email Recon</h3>
          <p className="recov-ar-fin-panel__sub">
            Validated mailbox advice only — Repair Card columns are ledger postings (may exist without validated mail).
          </p>
          <div className="recov-ar-fin-panel__grid">
            <DrillAmt label="DO as per Email" value={panels.email.do_as_per_email} focus="email_do" active={drill} onPick={onDrill} tone="email" />
            <DrillAmt label="MAIN Advised" value={panels.email.main_advised} focus="email_main_advised" active={drill} onPick={onDrill} tone="email" />
            <DrillAmt label="GST Advised" value={panels.email.gst_advised} focus="email_gst_advised" active={drill} onPick={onDrill} tone="email" />
            <DrillAmt label="TDS Advised" value={panels.email.tds_advised} focus="email_tds_advised" active={drill} onPick={onDrill} tone="email" />
            <DrillAmt label="Total Advice" value={panels.email.total_advice} focus="email_total_advice" active={drill} onPick={onDrill} tone="email" />
            <DrillAmt label="Insurer Due as per Email" value={null} active={drill} onPick={onDrill} tone="email" pendingTitle={RECOVERY_PREVIEW_EMAIL_INSURER_DUE_PENDING} />
            <DrillAmt label="Excess Advice" value={null} active={drill} onPick={onDrill} tone="email" pendingTitle={RECOVERY_PREVIEW_EMAIL_EXCESS_PENDING} />
          </div>
          <button
            type="button"
            className={`recov-ar-fin-panel__foot-btn${drill === 'email_comparable' ? ' is-active' : ''}`}
            disabled={panels.email_linked_card_count === 0}
            title="Repair cards with validated mailbox evidence (financial-duplicate lines removed per claim)"
            onClick={() => onDrill('email_comparable')}
          >
            <strong>
              {panels.email_dedup_claim_count.toLocaleString('en-IN')} validated mailbox claim
              {panels.email_dedup_claim_count === 1 ? '' : 's'} on{' '}
              {panels.email_linked_card_count.toLocaleString('en-IN')} repair card
              {panels.email_linked_card_count === 1 ? '' : 's'}
            </strong>
            <span className="recov-ar-fin-panel__foot-sub">
              One claim per job card (not one claim across cards) · Click to list · Mail vs JC claim shown in table
            </span>
          </button>
        </section>
        <section className="recov-ar-fin-panel recov-ar-fin-panel--repair" aria-label="Repair Card">
          <h3 className="recov-ar-fin-panel__title">Repair Card</h3>
          <p className="recov-ar-fin-panel__sub">Actual billing and ledger records</p>
          <div className="recov-ar-fin-panel__grid">
            <DrillAmt label="DO as per Billing" value={panels.repair.do_as_per_billing} focus="ins_payable" active={drill} onPick={onDrill} tone="repair" />
            <DrillAmt label="MAIN Posted" value={panels.repair.main_posted} focus="rc_main_posted" active={drill} onPick={onDrill} tone="repair" />
            <DrillAmt label="GST Posted" value={panels.repair.gst_posted} focus="rc_gst_posted" active={drill} onPick={onDrill} tone="repair" />
            <DrillAmt label="TDS Posted" value={panels.repair.tds_posted} focus="rc_tds_posted" active={drill} onPick={onDrill} tone="repair" />
            <DrillAmt label="Total Insurer Posted" value={panels.repair.total_insurer_posted} focus="rc_total_insurer_posted" active={drill} onPick={onDrill} tone="repair" />
            <DrillAmt label="Insurer Due" value={panels.repair.insurer_due} focus="ins_outstanding" active={drill} onPick={onDrill} tone="out" />
            <DrillAmt label="Adjusted" value={panels.repair.adjusted} focus="ins_adjusted" active={drill} onPick={onDrill} tone="adj" />
            <DrillAmt label="Excess" value={panels.repair.excess} focus="ins_excess" active={drill} onPick={onDrill} tone="warn" />
          </div>
          <p className="recov-ar-fin-panel__foot">
            {panels.repair_card_count.toLocaleString('en-IN')} repair card{panels.repair_card_count === 1 ? '' : 's'} in invoice population
          </p>
        </section>
      </div>
      <section className="recov-ar-gap-strip" aria-label="Insurance Reconciliation Gap">
        <h4 className="recov-ar-gap-strip__title">Insurance Reconciliation Gap</h4>
        <p className="recov-ar-gap-strip__hint">Comparable deduplicated claims only (not panel-to-panel subtraction)</p>
        <div className="recov-ar-gap-strip__row">
          <DrillAmt label="DO Difference" value={null} active={drill} onPick={onDrill} tone="gap" pendingTitle={RECOVERY_PREVIEW_DO_GAP_PENDING} />
          <DrillAmt label="MAIN Gap" value={g.main} focus="gap_main" active={drill} onPick={onDrill} tone="gap" />
          <DrillAmt label="GST Gap" value={g.gst} focus="gap_gst" active={drill} onPick={onDrill} tone="gap" />
          <DrillAmt label="TDS Gap" value={g.tds} focus="gap_tds" active={drill} onPick={onDrill} tone="gap" />
          <DrillAmt label="Total Posting Gap" value={g.total} focus="gap_total_posting" active={drill} onPick={onDrill} tone="gap" />
        </div>
      </section>
    </div>
  )
}

function RecoveryCaseTable({
  loading,
  cases,
  drill,
  showTotals,
  advisoryMode,
}: {
  loading: boolean
  cases: RecoveryPreviewCaseRow[]
  drill: ArDrillFocus
  showTotals: boolean
  advisoryMode?: boolean
}) {
  const footTotal = showTotals ? sumRecoveryCaseDrillColumn(cases, drill) : null
  const colSpan = advisoryMode ? 22 : 16
  return (
    <table className="brx-recov-table brx-recov-preview-table recov-ar-table recov-ar-case-table">
      <thead>
        <tr>
          <th rowSpan={2} className="recov-ar-sticky recov-ar-sticky--date">Date</th>
          <th rowSpan={2} className="recov-ar-sticky recov-ar-sticky--jc">JC / VRN</th>
          {advisoryMode ? <th rowSpan={2}>Insurer</th> : null}
          <th rowSpan={2} className="recov-ar-sticky recov-ar-sticky--inv">Invoice</th>
          <th rowSpan={2} className="recov-ar-sticky recov-ar-sticky--inv-amt num">Invoice amt</th>
          <th colSpan={5} className="recov-ar-group-h recov-ar-group-h--email">Email Recon</th>
          {advisoryMode ? (
            <th colSpan={2} className="recov-ar-group-h recov-ar-group-h--email" title="Informational only — not payment advice">
              DO info (mail)
            </th>
          ) : null}
          <th colSpan={6} className="recov-ar-group-h recov-ar-group-h--repair">Repair Card</th>
          {advisoryMode ? (
            <>
              <th rowSpan={2}>DO email</th>
              <th rowSpan={2}>Ageing</th>
              <th rowSpan={2}>Advisory</th>
            </>
          ) : null}
          <th rowSpan={2}>Status</th>
        </tr>
        <tr>
          <th className="num recov-ar-group-h--email">DO</th>
          <th className="num recov-ar-group-h--email">MAIN</th>
          <th className="num recov-ar-group-h--email">GST</th>
          <th className="num recov-ar-group-h--email">TDS</th>
          <th className="num recov-ar-group-h--email">Advice</th>
          {advisoryMode ? (
            <>
              <th className="num recov-ar-group-h--email">GST</th>
              <th className="num recov-ar-group-h--email">TDS</th>
            </>
          ) : null}
          <th className="num recov-ar-group-h--repair">DO</th>
          <th className="num recov-ar-group-h--repair">MAIN</th>
          <th className="num recov-ar-group-h--repair">GST</th>
          <th className="num recov-ar-group-h--repair">TDS</th>
          <th className="num recov-ar-group-h--repair">Adj.</th>
          <th className="num recov-ar-group-h--repair">Ins. Due</th>
          <th className="num recov-ar-group-h--repair">Cust. Due</th>
        </tr>
      </thead>
      <tbody>
        {loading && cases.length === 0 && (
          <tr>
            <td colSpan={colSpan}>Loading…</td>
          </tr>
        )}
        {!loading && cases.length === 0 && (
          <tr>
            <td colSpan={colSpan}>No cases</td>
          </tr>
        )}
        {cases.map((c) => (
          <RecoveryCaseRow key={c.case_key} caseRow={c} advisoryMode={advisoryMode} />
        ))}
      </tbody>
      {showTotals && footTotal != null && cases.length > 0 ? (
        <tfoot>
          <tr className="recov-ar-case-foot">
            <td colSpan={advisoryMode ? 5 : 4} className="recov-ar-sticky recov-ar-sticky--date">
              Column total
            </td>
            <td colSpan={advisoryMode ? 14 : 11} className="num">
              <strong>{inr(footTotal, true)}</strong>
            </td>
            <td colSpan={advisoryMode ? 4 : 0} />
            <td />
          </tr>
        </tfoot>
      ) : null}
    </table>
  )
}

function numOrDash(v: number | null | undefined, detailed = true) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  if (Math.abs(v) < 0.005) return '—'
  return inr(v, detailed)
}

function gapClass(email: number | null | undefined, repair: number | null | undefined) {
  if (email == null || repair == null) return ''
  if (Math.abs(email - repair) > 0.01) return ' is-gap'
  return ''
}

function RecoveryCaseRow({
  caseRow: c,
  advisoryMode,
}: {
  caseRow: RecoveryPreviewCaseRow
  advisoryMode?: boolean
}) {
  const r = c.preview
  const fin = r.card_fin
  const em = c.email
  const adviceTotal =
    em.main_advised != null || em.gst_advised != null || em.tds_advised != null
      ? (em.main_advised ?? 0) + (em.gst_advised ?? 0) + (em.tds_advised ?? 0)
      : null
  const rcDo = fin?.insurance_payable ?? null
  const adv = c.advisory
  const advisoryDisplay = recoveryCaseAdvisoryStatusDisplay(adv, em)
  const status =
    adv?.advisory_status === 'advisory_not_received' ||
    adv?.advisory_status === 'advice_received_still_due' ||
    adv?.advisory_status === 'do_only_cleared' ||
    (adv?.has_validated_payment_advice && (fin?.insurance_due ?? 0) <= 0.01)
      ? advisoryDisplay.label
      : em.claim_mismatch
        ? 'Claim mismatch'
        : fin && fin.unresolved_liability > 0
          ? 'No DO'
          : em.mailbox_unlinked && (fin?.insurance_due ?? 0) > 0
            ? 'Unlinked mail'
          : !em.has_dedup_claim && (fin?.insurance_due ?? 0) > 0
            ? 'No mail'
            : em.has_dedup_claim &&
                (Math.abs(em.gap_main ?? 0) > 0.01 ||
                  Math.abs(em.gap_gst ?? 0) > 0.01 ||
                  Math.abs(em.gap_tds ?? 0) > 0.01)
              ? 'Posting gap'
              : em.has_validated_payment_advice
                ? 'Validated advice'
                : (fin?.total_outstanding ?? 0) > 0
                  ? 'Open'
                  : 'OK'

  return (
    <tr>
      <td className="recov-ar-sticky recov-ar-sticky--date">{fmtDate(r.invoice_date)}</td>
      <td className="recov-ar-sticky recov-ar-sticky--jc">
        {r.repair_card_id != null ? (
          <Link to={`/bodyshop-repair/board/car/${r.repair_card_id}`} className="brx-recov-preview-jc">
            {r.job_card_no}
          </Link>
        ) : (
          <span className="brx-recov-preview-jc">{r.job_card_no}</span>
        )}
        <div className="brx-recov-preview-sub">{r.reg_number ?? '—'}</div>
        {(em.has_dedup_claim || em.mailbox_unlinked) && (em.mail_claim_raw || em.card_claim_raw) ? (
          <div className="brx-recov-preview-sub" title="Mailbox claim vs claim on repair card">
            {em.mail_claim_raw ? `Mail ${em.mail_claim_raw}` : 'Mail —'}
            {em.card_claim_raw ? ` · JC ${em.card_claim_raw}` : ''}
          </div>
        ) : null}
        {em.mailbox_unlinked && em.unlinked_match_key ? (
          <div className="brx-recov-preview-sub brx-recov-preview-sub--warn" title="Mailbox ingested but claim not linked to this repair card in insurance_recon_claim_status">
            Mailbox on file — matcher link pending
          </div>
        ) : null}
        {adv?.excluded_advice_mail_present && !adv?.has_validated_payment_advice ? (
          <div
            className="brx-recov-preview-sub brx-recov-preview-sub--warn"
            title={
              adv.excluded_advice_email_subject ??
              'Insurer fund-transfer / deferred-GST mail is excluded — not validated MAIN/GST/TDS payment advice'
            }
          >
            Excluded payment mail (not counted as advice)
          </div>
        ) : null}
        {em.has_dedup_claim && em.do_as_per_email != null && !em.has_validated_payment_advice ? (
          <div className="brx-recov-preview-sub" title="DO liability mail counts; payment advice needs validated MAIN/GST/TDS">
            Email: DO only — no validated payment advice
          </div>
        ) : null}
      </td>
      {advisoryMode ? <td>{adv?.insurer_label ?? r.insurance_company ?? '—'}</td> : null}
      <td className="recov-ar-sticky recov-ar-sticky--inv">{r.invoice_number ?? '—'}</td>
      <td className="recov-ar-sticky recov-ar-sticky--inv-amt num">
        {numOrDash(caseRepairCardInvoiceAmount(r) || null)}
      </td>
      <td className={`num${gapClass(em.do_as_per_email, rcDo)}`}>{numOrDash(em.do_as_per_email)}</td>
      <td className={`num${gapClass(em.main_advised, r.main_posted)}`}>{numOrDash(em.main_advised)}</td>
      <td className={`num${gapClass(em.gst_advised, r.gst_posted)}`}>{numOrDash(em.gst_advised)}</td>
      <td className={`num${gapClass(em.tds_advised, r.tds_posted)}`}>{numOrDash(em.tds_advised)}</td>
      <td className="num">{numOrDash(adviceTotal)}</td>
      {advisoryMode ? (
        <>
          <td className="num recov-ar-do-info" title="Informational DO GST — not validated payment advice">
            {numOrDash(adv?.do_info_gst_inr)}
          </td>
          <td className="num recov-ar-do-info" title="Informational DO TDS — not validated payment advice">
            {numOrDash(adv?.do_info_tds_inr)}
          </td>
        </>
      ) : null}
      <td className="num">{numOrDash(rcDo)}</td>
      <td className="num">{numOrDash(r.main_posted)}</td>
      <td className="num">{numOrDash(r.gst_posted)}</td>
      <td className="num">{numOrDash(r.tds_posted)}</td>
      <td className="num">{numOrDash(fin?.insurance_adjusted)}</td>
      <td className="num">{numOrDash(fin?.insurance_due)}</td>
      <td className="num">{numOrDash(fin?.customer_due)}</td>
      {advisoryMode ? (
        <>
          <td>{fmtDate(adv?.do_mail_received_date_ist)}</td>
          <td>
            {adv ? advisoryAgeingBucketLabel(adv.advisory_ageing_bucket) : '—'}
            {adv?.advisory_ageing_days != null ? ` (${adv.advisory_ageing_days}d)` : ''}
          </td>
          <td>
            {adv?.has_validated_payment_advice ? 'Advice on file' : 'No validated advice'}
          </td>
        </>
      ) : null}
      <td
        title={
          advisoryDisplay.title ??
          (status === 'Posting gap'
            ? 'Mailbox-advised MAIN/GST/TDS differs from repair-card ledger posting.'
            : undefined)
        }
      >
        {status}
      </td>
    </tr>
  )
}

function ReconRow({
  label,
  posted,
  advice,
  gap,
  bold,
}: {
  label: string
  posted: number
  advice: number
  gap: number
  bold?: boolean
}) {
  return (
    <tr className={bold ? 'recov-ar-matrix--total' : undefined}>
      <td>{label}</td>
      <td className="num">{inr(posted, true)}</td>
      <td className="num">{inr(advice, true)}</td>
      <td className="num">{inr(gap, true)}</td>
    </tr>
  )
}

function ArRow({ row: r }: { row: InvoiceRecoveryPreviewRow }) {
  const fin = r.card_fin
  const payable = fin ? fin.insurance_payable + fin.customer_payable : null
  const received = fin ? fin.insurance_received + fin.customer_received : null
  const due = fin ? fin.total_outstanding : null
  const excess = fin ? fin.insurance_excess + fin.customer_excess : null
  const status =
    r.row_kind === 'dms_only'
      ? 'DMS only'
      : fin && fin.unresolved_liability > 0
        ? 'No DO'
        : fin && (fin.total_outstanding || 0) > 0
          ? 'Open'
          : r.settlement_primary
            ? 'Settled'
            : '—'

  return (
    <tr>
      <td>{fmtDate(r.invoice_date)}</td>
      <td>
        {r.repair_card_id != null ? (
          <Link to={`/bodyshop-repair/board/car/${r.repair_card_id}`} className="brx-recov-preview-jc">
            {r.job_card_no}
          </Link>
        ) : (
          <span className="brx-recov-preview-jc">{r.job_card_no}</span>
        )}
        <div className="brx-recov-preview-sub">{r.reg_number ?? '—'}</div>
      </td>
      <td>{r.invoice_number ?? r.dms_invoice_number ?? '—'}</td>
      <td className={`num${r.dms_match === 'differs' ? ' is-warn' : ''}`}>
        {inr(r.invoice_amount ?? r.dms_invoice_amount)}
      </td>
      <td className="num">{payable != null ? inr(payable) : '—'}</td>
      <td className="num">{received != null ? inr(received) : '—'}</td>
      <td className="num">{due != null ? inr(due) : '—'}</td>
      <td className="num">{excess != null && excess > 0 ? inr(excess) : '—'}</td>
      <td>{status}</td>
    </tr>
  )
}