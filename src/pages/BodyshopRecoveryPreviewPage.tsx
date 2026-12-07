import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import DateRangeFilter, { type DateRange, indianFinancialYearRange } from '../components/DateRangeFilter'
import {
  applyRecoveryPreviewPeriod,
  defaultRecoveryPreviewPeriod,
  loadBodyshopRecoveryPreviewDataset,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
} from '../lib/bodyshopRecoveryPreview'
import {
  buildRecoveryPreviewArDashboard,
  currentIndianFyStartYear,
  indianFyLabel,
  indianFyMonthRange,
  matchesListFilters,
  periodFromDateRange,
  rowMatchesArDrill,
  type ArDrillFocus,
  type PreviewTab,
  type RecoveryPreviewListFilters,
} from '../lib/bodyshopRecoveryPreviewAr'
import {
  APPLIED_AUTO_KPI_TOOLTIP,
  APPLIED_AUTO_TRACKING_SINCE_LABEL,
  buildAppliedAutoDashboard,
  type AppliedAutoDrillFocus,
} from '../lib/bodyshopRecoveryPreviewAppliedAuto'
import { fetchIsAdmin } from '../lib/api/bodyshopSettlement'

declare const __APP_BUILD_SHA__: string

const ALL = 'all'
const FY_MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar']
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

  const [dateRange, setDateRange] = useState<DateRange>(() => {
    const p = defaultRecoveryPreviewPeriod()
    return { from: p.invoice_date_from, to: p.invoice_date_to }
  })
  const [branch, setBranch] = useState(ALL)
  const [insurer, setInsurer] = useState(ALL)
  const [sa, setSa] = useState(ALL)
  const [search, setSearch] = useState('')
  const [showHistorical, setShowHistorical] = useState(false)
  const [tab, setTab] = useState<PreviewTab>('recovery')
  const [drill, setDrill] = useState<ArDrillFocus>('outstanding_total')
  const [customPeriod, setCustomPeriod] = useState(false)
  const [appliedAutoOpen, setAppliedAutoOpen] = useState(false)
  const [appliedAutoDrill, setAppliedAutoDrill] = useState<AppliedAutoDrillFocus>('unique')

  const fyStart = useMemo(() => currentIndianFyStartYear(), [])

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
    () => ({ branch, insurer, sa, search, showHistorical }),
    [branch, insurer, sa, search, showHistorical],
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
    })
  }, [periodView, dataset, period, listFilters, appliedAutoDrill])

  const filterOptions = useMemo(() => {
    const rows = periodView?.rows.filter((r) => r.in_period) ?? []
    const branches = new Set<string>()
    const insurers = new Set<string>()
    const sas = new Set<string>()
    for (const r of rows) {
      if (r.branch) branches.add(r.branch)
      if (r.insurance_company) insurers.add(r.insurance_company)
      if (r.sa_name) sas.add(r.sa_name)
    }
    return { branches: [...branches].sort(), insurers: [...insurers].sort(), sas: [...sas].sort() }
  }, [periodView])

  const filtered = useMemo(() => {
    return (periodView?.rows ?? []).filter((r) => {
      if (!r.in_period) return false
      if (!matchesListFilters(r, listFilters)) return false
      return rowMatchesArDrill(r, drill, tab)
    })
  }, [periodView, listFilters, drill, tab])

  function pickMonth(index: number) {
    setDateRange(indianFyMonthRange(fyStart, index))
    setCustomPeriod(false)
  }

  function selectTab(next: PreviewTab) {
    setTab(next)
    if (next === 'recovery') setDrill('outstanding_total')
    else if (next === 'invoice_recon') setDrill('invoice_difference')
    else if (next === 'insurance_recon') setDrill('ins_received')
    else setDrill('excess_total')
  }

  if (!adminChecked) {
    return <div className="page acct-page recov-ar-page"><p className="recov-pagehead-hint">Checking access…</p></div>
  }
  if (!isAdmin) return <Navigate to="/bodyshop-recovery" replace />

  const inv = dash?.invoicing
  const mx = dash?.matrix
  const ir = dash?.insurance_recon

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
        <span className="cft__label">FY</span>
        <button type="button" className="btn btn--sm" onClick={() => setDateRange(indianFinancialYearRange('current'))}>
          {indianFyLabel(fyStart)}
        </button>
        <MonthStrip fyStart={fyStart} dateRange={dateRange} onPick={pickMonth} />
        <button type="button" className="btn btn--sm" onClick={() => setCustomPeriod((v) => !v)}>
          Custom
        </button>
        {customPeriod ? (
          <DateRangeFilter range={dateRange} onChange={setDateRange} label="" stackCustomDates />
        ) : null}
        <span className="cft__label">Branch</span>
        <select className="cft__sel" value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value={ALL}>All</option>
          {filterOptions.branches.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <span className="cft__label">Insurer</span>
        <select className="cft__sel" value={insurer} onChange={(e) => setInsurer(e.target.value)}>
          <option value={ALL}>All</option>
          {filterOptions.insurers.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <span className="cft__label">SA</span>
        <select className="cft__sel acct-sa-filter__sel" value={sa} onChange={(e) => setSa(e.target.value)}>
          <option value={ALL}>All</option>
          {filterOptions.sas.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <input className="inp recov-ar-search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="brx-recov-preview-chk">
          <input type="checkbox" checked={showHistorical} onChange={(e) => setShowHistorical(e.target.checked)} />
          Pre-ledger DMS
        </label>
      </div>

      <nav className="recov-ar-tabs" aria-label="Recovery views">
        {(
          [
            ['recovery', 'Recovery'],
            ['invoice_recon', 'Invoice Recon'],
            ['insurance_recon', 'Insurance Recon'],
            ['excess', 'Excess / Refunds'],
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
          <div className="recov-ar-inv-row recov-ar-inv-row--four">
            <AmtButton label="DMS Invoice" value={inv?.dms_invoice} focus="dms_invoice" active={drill} onPick={setDrill} tone="inv" />
            <AmtButton label="Repair Card Invoice" value={inv?.repair_card_invoice} focus="rc_invoice" active={drill} onPick={setDrill} tone="inv" />
            <AmtButton label="Invoice Difference" value={inv?.invoice_difference} focus="invoice_difference" active={drill} onPick={setDrill} tone="warn" />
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
                {APPLIED_AUTO_TRACKING_SINCE_LABEL} is not in the log. Amounts and dates below are the{' '}
                <strong>first recorded</strong> automatic apply.
              </p>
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
                          <th className="num">First DO</th>
                          <th>DO date</th>
                          <th className="num">First invoice</th>
                          <th>Inv. date</th>
                          <th className="num">First advice</th>
                          <th>Advice date</th>
                        </>
                      ) : (
                        <>
                          <th>Category</th>
                          <th className="num">First amount</th>
                          <th>First recorded</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {appliedAuto.rows.length === 0 && (
                      <tr>
                        <td colSpan={appliedAutoDrill === 'unique' ? 11 : 8}>
                          No automatic applies in this period and filter.
                        </td>
                      </tr>
                    )}
                    {appliedAuto.rows.map((r) => (
                      <tr key={r.repair_card_id}>
                        <td title={r.job_card_no}>{r.job_card_short}</td>
                        <td>{r.reg_number ?? '—'}</td>
                        <td>{r.invoice_number ?? '—'}</td>
                        <td>{r.insurance_company ?? '—'}</td>
                        {appliedAutoDrill === 'unique' ? (
                          <>
                            <td className="num">{inr(r.do_first?.amount_inr, true)}</td>
                            <td>{fmtDate(r.do_first?.applied_at)}</td>
                            <td className="num">{inr(r.invoice_first?.amount_inr, true)}</td>
                            <td>{fmtDate(r.invoice_first?.applied_at)}</td>
                            <td className="num">{inr(r.advice_first?.amount_inr, true)}</td>
                            <td>{fmtDate(r.advice_first?.applied_at)}</td>
                          </>
                        ) : (
                          <>
                            <td>
                              {appliedAutoDrill === 'do'
                                ? 'DO Applied'
                                : appliedAutoDrill === 'invoice'
                                  ? 'Invoice Applied'
                                  : 'Advice Applied'}
                            </td>
                            <td className="num">{inr(r.amount_inr, true)}</td>
                            <td>{fmtDate(r.applied_at)}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <p className="recov-ar-inv-meta">
            {inv?.dms_invoice_count ?? 0} DMS · {inv?.repair_card_invoice_count ?? 0} cards
            {inv && inv.unresolved_liability > 0 ? ` · No-DO liability ${inr(inv.unresolved_liability)}` : ''}
          </p>
          {mx ? <FinancialMatrix matrix={mx} drill={drill} onDrill={setDrill} /> : null}
          {dash.recovery_progress_pct != null && (
            <p className="recov-ar-progress">
              Recovery progress <strong>{dash.recovery_progress_pct.toFixed(1)}%</strong>
            </p>
          )}
        </section>
      )}

      {dash && tab === 'invoice_recon' && inv && (
        <section className="recov-ar-panel">
          <div className="recov-ar-inv-row">
            <AmtButton label="DMS" value={inv.dms_invoice} focus="dms_invoice" active={drill} onPick={setDrill} tone="inv" />
            <AmtButton label="Repair Card" value={inv.repair_card_invoice} focus="rc_invoice" active={drill} onPick={setDrill} tone="inv" />
            <AmtButton label="Difference" value={inv.invoice_difference} focus="invoice_difference" active={drill} onPick={setDrill} tone="warn" />
          </div>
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
        </section>
      )}

      {dash && tab === 'excess' && mx && (
        <section className="recov-ar-panel recov-ar-inv-row">
          <AmtButton label="Insurance excess" value={mx.excess.insurance} focus="ins_excess" active={drill} onPick={setDrill} tone="warn" />
          <AmtButton label="Customer excess" value={mx.excess.customer} focus="cust_excess" active={drill} onPick={setDrill} tone="warn" />
          <AmtButton label="Total excess" value={mx.excess.total} focus="excess_total" active={drill} onPick={setDrill} tone="warn" />
        </section>
      )}

      <p className="recov-ar-table-meta">{filtered.length} rows · click amounts to filter</p>
      <div className="brx-recov-preview-table-wrap recov-ar-table-wrap">
        <table className="brx-recov-table brx-recov-preview-table recov-ar-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>JC / VRN</th>
              <th>Invoice</th>
              <th className="num">DMS</th>
              <th className="num">RC</th>
              <th className="num">Payable</th>
              <th className="num">Received</th>
              <th className="num">Due</th>
              <th className="num">Excess</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {loading && filtered.length === 0 && <tr><td colSpan={10}>Loading…</td></tr>}
            {!loading && filtered.length === 0 && <tr><td colSpan={10}>No rows</td></tr>}
            {filtered.map((r) => (
              <ArRow key={r.row_key} row={r} />
            ))}
          </tbody>
        </table>
      </div>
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

function MonthStrip({
  fyStart,
  dateRange,
  onPick,
}: {
  fyStart: number
  dateRange: DateRange
  onPick: (i: number) => void
}) {
  return (
    <div className="recov-ar-months">
      {FY_MONTHS.map((label, i) => {
        const r = indianFyMonthRange(fyStart, i)
        const active = r.from === dateRange.from && r.to === dateRange.to
        return (
          <button key={label} type="button" className={`recov-ar-month${active ? ' is-active' : ''}`} onClick={() => onPick(i)}>
            {label}
          </button>
        )
      })}
    </div>
  )
}

type MatrixBundle = NonNullable<ReturnType<typeof buildRecoveryPreviewArDashboard>>['matrix']

function FinancialMatrix({
  matrix,
  drill,
  onDrill,
}: {
  matrix: MatrixBundle
  drill: ArDrillFocus
  onDrill: (f: ArDrillFocus) => void
}) {
  const rows: Array<{
    label: string
    col: MatrixBundle['payable']
    insF: ArDrillFocus
    custF: ArDrillFocus
    totF: ArDrillFocus
    tone: 'recv' | 'out' | 'adj' | 'warn' | 'neutral'
  }> = [
    { label: 'Payable', col: matrix.payable, insF: 'ins_payable', custF: 'cust_payable', totF: 'payable_total', tone: 'neutral' },
    { label: 'Received', col: matrix.received, insF: 'ins_received', custF: 'cust_received', totF: 'received_total', tone: 'recv' },
    { label: 'Adjusted', col: matrix.adjusted, insF: 'ins_adjusted', custF: 'cust_adjusted', totF: 'adjusted_total', tone: 'adj' },
    { label: 'Outstanding', col: matrix.outstanding, insF: 'ins_outstanding', custF: 'cust_outstanding', totF: 'outstanding_total', tone: 'out' },
    { label: 'Excess / refundable', col: matrix.excess, insF: 'ins_excess', custF: 'cust_excess', totF: 'excess_total', tone: 'warn' },
  ]

  return (
    <table className="recov-ar-matrix">
      <thead>
        <tr>
          <th>Particulars</th>
          <th className="num">Insurance</th>
          <th className="num">Customer</th>
          <th className="num">Total</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label} className={`recov-ar-matrix--${row.tone}`}>
            <td>{row.label}</td>
            <td className="num">
              <MatrixCell value={row.col.insurance} focus={row.insF} active={drill} onDrill={onDrill} />
            </td>
            <td className="num">
              <MatrixCell value={row.col.customer} focus={row.custF} active={drill} onDrill={onDrill} />
            </td>
            <td className="num">
              <MatrixCell value={row.col.total} focus={row.totF} active={drill} onDrill={onDrill} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function MatrixCell({
  value,
  focus,
  active,
  onDrill,
}: {
  value: number
  focus: ArDrillFocus
  active: ArDrillFocus
  onDrill: (f: ArDrillFocus) => void
}) {
  return (
    <button type="button" className={`recov-ar-matrix-btn${active === focus ? ' is-active' : ''}`} onClick={() => onDrill(active === focus ? 'all' : focus)}>
      {inr(value)}
    </button>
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
          <Link to={`/bodyshop-repair?card=${r.repair_card_id}`} className="brx-recov-preview-jc">
            {r.job_card_no}
          </Link>
        ) : (
          <span className="brx-recov-preview-jc">{r.job_card_no}</span>
        )}
        <div className="brx-recov-preview-sub">{r.reg_number ?? '—'}</div>
      </td>
      <td>{r.invoice_number ?? '—'}</td>
      <td className={`num${r.dms_match === 'differs' ? ' is-warn' : ''}`}>{inr(r.dms_invoice_amount)}</td>
      <td className="num">{r.repair_card_primary ? inr(r.repair_card_invoice_amount) : '—'}</td>
      <td className="num">{payable != null ? inr(payable) : '—'}</td>
      <td className="num">{received != null ? inr(received) : '—'}</td>
      <td className="num">{due != null ? inr(due) : '—'}</td>
      <td className="num">{excess != null && excess > 0 ? inr(excess) : '—'}</td>
      <td>{status}</td>
    </tr>
  )
}