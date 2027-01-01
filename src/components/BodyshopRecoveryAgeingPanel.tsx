import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import * as XLSX from 'xlsx'
import type { DoRecoveryRow } from '../lib/api/bodyshopRecovery'
import { postedDoComponentAmounts } from '../lib/api/bodyshopSettlement'
import type { BodyshopInsurerIdentityRow } from '../lib/bodyshopInsurerIdentity'
import {
  BODYSHOP_INSURER_FILTER_ALL,
  BODYSHOP_INSURER_FILTER_UNRESOLVED,
  businessInsurerFilterToken,
  identityReportingLabel,
  listActiveInsuranceCompanies,
} from '../lib/bodyshopInsurerIdentity'
import { BodyshopRecoveryBulkEmailDialog } from './BodyshopRecoveryBulkEmailDialog'
import { BodyshopRecoveryEmailDialog } from './BodyshopRecoveryEmailDialog'
import { RecoveryReplyList } from './BodyshopRecoveryReplies'
import {
  listRecoveryEmailSummaries,
  listRecoveryReplies,
  replyIsOpen,
  type RecoveryReply,
  type RecoveryEmailSummary,
} from '../lib/api/bodyshopRecoveryEmail'
import {
  RECOVERY_AGEING_BUCKET_DEFS,
  aggregateRecoveryAgeingByCustomer,
  aggregateRecoveryAgeingByInsurer,
  bucketLabel,
  buildRecoveryAgeingCaseRows,
  fetchSupplementaryCustomerRecoveryRows,
  filterRecoveryAgeingCases,
  isTodayIst,
  loadRecoveryAgeingEnrichment,
  recoveryAgeingCasesForDrill,
  sortRecoveryAgeingSummary,
  sumBucketAmounts,
  todayIstYmd,
  uniqueBranches,
  type RecoveryAgeingBucket,
  type RecoveryAgeingCaseRow,
  type RecoveryAgeingEnrichment,
  type RecoveryAgeingParty,
  type RecoveryAgeingSortKey,
} from '../lib/bodyshopRecoveryAgeing'

function inr(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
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

type DrillState = {
  party: RecoveryAgeingParty
  summaryKey: string
  summaryLabel: string
  bucket: RecoveryAgeingBucket | 'total'
} | null

type Props = {
  recoveryRows: DoRecoveryRow[]
  insurerIdentity: Map<number, BodyshopInsurerIdentityRow>
  loadingRecovery: boolean
  onPostPayment: (row: DoRecoveryRow) => void
  /** Requires bodyshop_recovery or accounts modify (not view-only). */
  canSendRecoveryEmail: boolean
}

export function BodyshopRecoveryAgeingPanel({
  recoveryRows,
  insurerIdentity,
  loadingRecovery,
  onPostPayment,
  canSendRecoveryEmail,
}: Props) {
  const [party, setParty] = useState<RecoveryAgeingParty>('customer')
  const [branch, setBranch] = useState('all')
  const [asOnDate, setAsOnDate] = useState(todayIstYmd())
  const [insurer, setInsurer] = useState(BODYSHOP_INSURER_FILTER_ALL)
  const [search, setSearch] = useState('')
  const [bucketFilter, setBucketFilter] = useState<RecoveryAgeingBucket | 'all'>('all')
  const [sortKey, setSortKey] = useState<RecoveryAgeingSortKey>('total')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [enrichment, setEnrichment] = useState<RecoveryAgeingEnrichment | null>(null)
  const [extraRows, setExtraRows] = useState<DoRecoveryRow[]>([])
  const [enrichLoading, setEnrichLoading] = useState(false)
  const [enrichError, setEnrichError] = useState<string | null>(null)
  const [insurerOptions, setInsurerOptions] = useState<{ id: number; label: string }[]>([])
  const [drill, setDrill] = useState<DrillState>(null)
  const [exporting, setExporting] = useState<'summary' | 'detail' | null>(null)
  const [emailCard, setEmailCard] = useState<{ id: number; jobCardNo: string } | null>(null)
  const [caseReplies, setCaseReplies] = useState<RecoveryReply[]>([])
  const [allReplies, setAllReplies] = useState<RecoveryReply[]>([])
  const [mailDialog, setMailDialog] = useState<{ tab: 'send' | 'replies'; only?: { label: string; cardIds: number[] } } | null>(null)
  const [emailSummaries, setEmailSummaries] = useState<Map<number, RecoveryEmailSummary>>(new Map())

  const mergedRecoveryRows = useMemo(() => {
    const byId = new Map<number, DoRecoveryRow>()
    for (const r of recoveryRows) byId.set(r.repair_card_id, r)
    for (const r of extraRows) {
      if (!byId.has(r.repair_card_id)) byId.set(r.repair_card_id, r)
    }
    return [...byId.values()]
  }, [recoveryRows, extraRows])

  useEffect(() => {
    let live = true
    void listActiveInsuranceCompanies()
      .then((list) => {
        if (!live) return
        setInsurerOptions(list.map((o) => ({ id: o.id, label: o.display_name })))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    let live = true
    setEnrichLoading(true)
    setEnrichError(null)
    void (async () => {
      try {
        const supp = await fetchSupplementaryCustomerRecoveryRows()
        if (!live) return
        setExtraRows(supp)
        const byId = new Map<number, DoRecoveryRow>()
        for (const r of recoveryRows) byId.set(r.repair_card_id, r)
        for (const r of supp) {
          if (!byId.has(r.repair_card_id)) byId.set(r.repair_card_id, r)
        }
        const enrich = await loadRecoveryAgeingEnrichment([...byId.keys()])
        if (!live) return
        setEnrichment(enrich)
      } catch (e) {
        if (!live) return
        setEnrichError(e instanceof Error ? e.message : 'Could not load ageing data')
      } finally {
        if (live) setEnrichLoading(false)
      }
    })()
    return () => {
      live = false
    }
  }, [recoveryRows])

  const filters = useMemo(
    () => ({ branch, asOnDate, insurer, search, bucket: bucketFilter }),
    [branch, asOnDate, insurer, search, bucketFilter],
  )

  const { cases, historicalLimited } = useMemo(() => {
    if (!enrichment) return { cases: [] as RecoveryAgeingCaseRow[], historicalLimited: false }
    return buildRecoveryAgeingCaseRows(mergedRecoveryRows, enrichment, insurerIdentity, asOnDate)
  }, [mergedRecoveryRows, enrichment, insurerIdentity, asOnDate])

  const partyFilteredCases = useMemo(
    () => filterRecoveryAgeingCases(cases, party, filters, insurerIdentity),
    [cases, party, filters, insurerIdentity],
  )

  const summaryRows = useMemo(() => {
    const agg =
      party === 'customer'
        ? aggregateRecoveryAgeingByCustomer(partyFilteredCases)
        : aggregateRecoveryAgeingByInsurer(partyFilteredCases)
    return sortRecoveryAgeingSummary(agg, sortKey, sortDir)
  }, [partyFilteredCases, party, sortKey, sortDir])

  // The age is chosen in the dialog, so the bucket filter does not count here.
  const bulkCardIds = useMemo(
    () =>
      filterRecoveryAgeingCases(cases, 'insurance', { ...filters, bucket: 'all' }, insurerIdentity)
        .filter((c) => c.insurance_outstanding > 0)
        .map((c) => c.repair_card_id),
    [cases, filters, insurerIdentity],
  )

  const bucketTotals = useMemo(() => sumBucketAmounts(summaryRows), [summaryRows])
  const jcCount = useMemo(
    () => partyFilteredCases.filter((c) => (party === 'customer' ? c.customer_outstanding : c.insurance_outstanding) > 0).length,
    [partyFilteredCases, party],
  )
  const branches = useMemo(() => uniqueBranches(cases), [cases])

  const insurerFilterOptions = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>()
    for (const c of cases) {
      if (!(c.insurance_outstanding > 0) && party === 'insurance') continue
      const ident = insurerIdentity.get(c.repair_card_id)
      const key = businessInsurerFilterToken(ident?.business_company_id)
      const label = identityReportingLabel(ident) !== '—' ? identityReportingLabel(ident) : c.insurer_label
      const cur = map.get(key) ?? { key, label, count: 0 }
      cur.count += 1
      map.set(key, cur)
    }
    for (const o of insurerOptions) {
      const key = `business:${o.id}`
      if (!map.has(key)) map.set(key, { key, label: o.label, count: 0 })
    }
    return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, 'en'))
  }, [cases, insurerIdentity, insurerOptions, party])

  const drillCases = useMemo(() => {
    if (!drill) return []
    return recoveryAgeingCasesForDrill(partyFilteredCases, drill.party, drill.summaryKey, drill.bucket)
  }, [drill, partyFilteredCases])

  useEffect(() => {
    if (!canSendRecoveryEmail || !drill || party !== 'insurance' || drillCases.length === 0) return
    const ids = drillCases.map((c) => c.repair_card_id)
    let live = true
    void listRecoveryEmailSummaries(ids)
      .then((m) => {
        if (live) setEmailSummaries(m)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [drill, drillCases, party, canSendRecoveryEmail])

  const loadCaseReplies = useCallback(() => {
    if (!canSendRecoveryEmail || !drill || party !== 'insurance' || drillCases.length === 0) return
    listRecoveryReplies(drillCases.map((c) => c.repair_card_id)).then(setCaseReplies).catch(() => {})
  }, [canSendRecoveryEmail, drill, party, drillCases])
  useEffect(loadCaseReplies, [loadCaseReplies])

  // For the counts on the list; read again when the mail window or a company's cases are closed.
  useEffect(() => {
    if (!canSendRecoveryEmail || party !== 'insurance' || mailDialog || drill) return
    let live = true
    listRecoveryReplies()
      .then((x) => live && setAllReplies(x))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [canSendRecoveryEmail, party, mailDialog, drill])
  const showReplies = Boolean(canSendRecoveryEmail) && party === 'insurance'
  const repliesByCompany = useMemo(() => {
    const out = new Map<string, { cardIds: number[]; all: number; open: number }>()
    if (!showReplies) return out
    for (const row of summaryRows) {
      const cardIds = recoveryAgeingCasesForDrill(partyFilteredCases, 'insurance', row.key, 'total').map((c) => c.repair_card_id)
      const ids = new Set(cardIds)
      const own = allReplies.filter((x) => ids.has(x.repair_card_id))
      out.set(row.key, { cardIds, all: own.length, open: own.filter(replyIsOpen).length })
    }
    return out
  }, [showReplies, summaryRows, partyFilteredCases, allReplies])
  const openReplies = allReplies.filter(replyIsOpen).length

  function toggleSort(key: RecoveryAgeingSortKey) {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else {
      setSortKey(key)
      setSortDir(key === 'label' ? 'asc' : 'desc')
    }
  }

  function drillDetailRows(rows: RecoveryAgeingCaseRow[]) {
    return rows.map((c) => {
      const meta = enrichment?.settlements.get(c.repair_card_id)
      const lines = enrichment?.linesByCard.get(c.repair_card_id) ?? []
      const posted = postedDoComponentAmounts(
        lines.filter(
          (l) => !l.is_reversed && l.party === 'insurance' && l.line_type === 'do_component',
        ) as Parameters<typeof postedDoComponentAmounts>[0],
      )
      let waiver = 0
      let custPosted = 0
      for (const l of lines) {
        if (l.is_reversed) continue
        if (l.party === 'insurance' && l.line_type === 'waiver') waiver += Number(l.amount) || 0
        if (l.party === 'customer' && l.line_type === 'receipt' && l.component === 'CUSTOMER') {
          custPosted += Number(l.amount) || 0
        }
      }
      const out = party === 'customer' ? c.customer_outstanding : c.insurance_outstanding
      const recovery = mergedRecoveryRows.find((r) => r.repair_card_id === c.repair_card_id)
      const recv =
        party === 'customer'
          ? custPosted
          : (posted.basicAmount ?? 0) + (posted.gstAmount ?? 0) + (posted.tdsAmount ?? 0) ||
            Number(recovery?.do_released_amount ?? 0)
      const adj =
        party === 'customer'
          ? Number(meta?.customer_discount_amount ?? 0)
          : waiver
      return {
        'JC Number': c.job_card_no,
        VRN: c.reg_number ?? '',
        Customer: c.customer_name ?? '',
        Mobile: c.customer_phone ?? '',
        Branch: c.branch ?? '',
        'Insurance Company': c.insurer_label,
        'Policy Number': c.insurance_policy_no ?? '',
        'Claim Number': c.claim_intimation_no ?? '',
        'Invoice Number': c.invoice_number ?? '',
        'Invoice Date': c.invoice_date ?? '',
        'Invoice Amount': c.invoice_amount ?? '',
        'DO Amount': c.do_amount ?? '',
        'Amount Received': recv,
        'Discount / Write-off': adj,
        'Outstanding Amount': out,
        'Ageing Days': c.ageing_days ?? '',
      }
    })
  }

  function exportSummary() {
    setExporting('summary')
    try {
      const sheetRows = summaryRows.map((r) => {
        const row: Record<string, string | number> = {
          [party === 'customer' ? 'Customer Name' : 'Insurance Company Name']: r.label,
          ...(party === 'customer' ? { 'Mobile Number': r.mobile ?? '' } : {}),
          'Outstanding JC Count': r.jc_count,
        }
        for (const def of RECOVERY_AGEING_BUCKET_DEFS) {
          row[def.label] = r.buckets[def.key]
        }
        row['Total Outstanding'] = r.buckets.total
        row['As On Date'] = asOnDate
        return row
      })
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetRows), 'Ageing Summary')
      XLSX.writeFile(wb, `bodyshop-recovery-ageing-summary-${asOnDate}.xlsx`)
    } finally {
      setExporting(null)
    }
  }

  function exportDetail() {
    setExporting('detail')
    try {
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(drillDetailRows(partyFilteredCases)),
        'Outstanding Detail',
      )
      XLSX.writeFile(wb, `bodyshop-recovery-outstanding-detail-${asOnDate}.xlsx`)
    } finally {
      setExporting(null)
    }
  }

  const loading = loadingRecovery || enrichLoading
  const showHistoricalNote = historicalLimited && !isTodayIst(asOnDate)

  return (
    <div className="brx-recov-ageing">
      <div className="brx-recov-ageing__subtabs">
        <button
          type="button"
          className={`btn ${party === 'customer' ? 'btn--primary' : ''}`}
          onClick={() => {
            setParty('customer')
            setDrill(null)
          }}
        >
          Customer Outstanding
        </button>
        <button
          type="button"
          className={`btn ${party === 'insurance' ? 'btn--primary' : ''}`}
          onClick={() => {
            setParty('insurance')
            setDrill(null)
          }}
        >
          Insurance Company Outstanding
        </button>
        {showReplies ? (
          <div className="brx-recov-bulk__open">
            <button type="button" className="btn" onClick={() => setMailDialog({ tab: 'replies' })}>
              Mail replies ({allReplies.length}){openReplies ? ` · ${openReplies} to check` : ''}
            </button>
            <button type="button" className="btn" disabled={loadingRecovery || enrichLoading || !enrichment} onClick={() => setMailDialog({ tab: 'send' })}>
              Email insurance companies
            </button>
          </div>
        ) : null}
      </div>

      {showHistoricalNote ? (
        <div className="brx-settle-banner" style={{ marginBottom: 12 }}>
          Historical as-on {fmtDate(asOnDate)}: outstanding is recomputed from payment lines posted on or before that
          date, using current invoice and DO headers. Discount approvals and line reversals after that date may not
          match ledger history exactly.
        </div>
      ) : null}
      {enrichError ? <div className="brx-settle-banner is-error">{enrichError}</div> : null}

      <div className="brx-recov-ageing__kpis">
        <div className="brx-recov-kpi is-static">
          <span className="brx-recov-kpi__l">Total outstanding</span>
          <span className="brx-recov-kpi__v">{inr(bucketTotals.total)}</span>
          <span className="brx-recov-kpi__s">
            {jcCount} open JC · as on {fmtDate(asOnDate)}
          </span>
        </div>
        {RECOVERY_AGEING_BUCKET_DEFS.map((def) => (
          <button
            key={def.key}
            type="button"
            className={`brx-recov-kpi ${bucketFilter === def.key ? 'is-active' : ''} ${def.warn === 'red' ? 'brx-recov-kpi--warn-red' : def.warn === 'orange' ? 'brx-recov-kpi--warn-orange' : ''}`}
            onClick={() => setBucketFilter((b) => (b === def.key ? 'all' : def.key))}
          >
            <span className="brx-recov-kpi__l">{def.label}</span>
            <span className="brx-recov-kpi__v">{inr(bucketTotals[def.key])}</span>
          </button>
        ))}
      </div>

      <div className="brx-recov-filters brx-recov-ageing__filters">
        <select className="sel" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
          <option value="all">All branches</option>
          {branches.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
        <label className="brx-recov-ageing__date">
          As on
          <input
            className="inp"
            type="date"
            value={asOnDate}
            max={todayIstYmd()}
            onChange={(e) => setAsOnDate(e.target.value || todayIstYmd())}
          />
        </label>
        <select className="sel" value={insurer} onChange={(e) => setInsurer(e.target.value)} aria-label="Insurance company">
          <option value={BODYSHOP_INSURER_FILTER_ALL}>All insurance companies</option>
          <option value={BODYSHOP_INSURER_FILTER_UNRESOLVED}>Unresolved / review</option>
          {insurerFilterOptions.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
              {o.count ? ` (${o.count})` : ''}
            </option>
          ))}
        </select>
        <select
          className="sel"
          value={bucketFilter}
          onChange={(e) => setBucketFilter(e.target.value as RecoveryAgeingBucket | 'all')}
          aria-label="Ageing bucket"
        >
          <option value="all">All ageing buckets</option>
          {RECOVERY_AGEING_BUCKET_DEFS.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label}
            </option>
          ))}
        </select>
        <input
          className="inp"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Customer / mobile / VRN / JC"
          aria-label="Search"
        />
        <button type="button" className="btn btn--sm" disabled={!summaryRows.length || exporting != null} onClick={exportSummary}>
          {exporting === 'summary' ? 'Exporting…' : 'Export Ageing Summary'}
        </button>
        <button type="button" className="btn btn--sm" disabled={!partyFilteredCases.length || exporting != null} onClick={exportDetail}>
          {exporting === 'detail' ? 'Exporting…' : 'Export Detailed Outstanding'}
        </button>
      </div>

      <div className="brx-panel acct-table-panel brx-recov-ageing__table-panel">
        {loading && summaryRows.length === 0 ? (
          <div className="brx-settle-status">Loading outstanding & ageing…</div>
        ) : summaryRows.length === 0 ? (
          <div className="brx-settle-status">No open {party === 'customer' ? 'customer' : 'insurance'} outstanding for these filters.</div>
        ) : (
          <div className="acct-table-scroll brx-recov-ageing__scroll">
            <table className="brx-settle-table brx-recov-ageing__table">
              <thead>
                <tr>
                  <th className="brx-recov-ageing__sticky-col">
                    <button type="button" className="brx-recov-ageing__sort" onClick={() => toggleSort('label')}>
                      {party === 'customer' ? 'Customer Name' : 'Insurance Company'}
                    </button>
                  </th>
                  {party === 'customer' ? <th>Mobile</th> : null}
                  <th>
                    <button type="button" className="brx-recov-ageing__sort" onClick={() => toggleSort('jc_count')}>
                      JC Count
                    </button>
                  </th>
                  {showReplies ? <th>Mail Replies</th> : null}
                  {RECOVERY_AGEING_BUCKET_DEFS.map((def) => (
                    <th key={def.key}>
                      <button type="button" className="brx-recov-ageing__sort" onClick={() => toggleSort(def.key)}>
                        {def.label}
                      </button>
                    </th>
                  ))}
                  <th>
                    <button type="button" className="brx-recov-ageing__sort" onClick={() => toggleSort('total')}>
                      Total Outstanding
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {summaryRows.map((r) => (
                  <tr key={r.key}>
                    <td className="brx-recov-ageing__sticky-col">{r.label}</td>
                    {party === 'customer' ? <td>{r.mobile || '—'}</td> : null}
                    <td>{r.jc_count}</td>
                    {showReplies ? (
                      <td>
                        {repliesByCompany.get(r.key)?.all ? (
                          <button
                            type="button"
                            className="brx-recov-ageing__link"
                            onClick={() => setMailDialog({ tab: 'replies', only: { label: r.label, cardIds: repliesByCompany.get(r.key)!.cardIds } })}
                          >
                            {repliesByCompany.get(r.key)!.all}
                            {repliesByCompany.get(r.key)!.open ? ` · ${repliesByCompany.get(r.key)!.open} to check` : ''}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    ) : null}
                    {RECOVERY_AGEING_BUCKET_DEFS.map((def) => {
                      const amt = r.buckets[def.key]
                      const warn =
                        def.warn === 'red' ? 'brx-recov-ageing__amt--red' : def.warn === 'orange' ? 'brx-recov-ageing__amt--orange' : ''
                      return (
                        <td key={def.key} className={amt > 0 ? warn : undefined}>
                          {amt > 0 ? (
                            <button
                              type="button"
                              className="brx-recov-ageing__link"
                              onClick={() =>
                                setDrill({
                                  party,
                                  summaryKey: r.key,
                                  summaryLabel: r.label,
                                  bucket: def.key,
                                })
                              }
                            >
                              {inr(amt)}
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                      )
                    })}
                    <td>
                      {r.buckets.total > 0 ? (
                        <button
                          type="button"
                          className="brx-recov-ageing__link"
                          onClick={() =>
                            setDrill({
                              party,
                              summaryKey: r.key,
                              summaryLabel: r.label,
                              bucket: 'total',
                            })
                          }
                        >
                          {inr(r.buckets.total)}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="brx-recov-ageing__grand">
                  <td className="brx-recov-ageing__sticky-col">
                    <strong>Grand total</strong>
                  </td>
                  {party === 'customer' ? <td /> : null}
                  <td>
                    <strong>{jcCount}</strong>
                  </td>
                  {showReplies ? <td /> : null}
                  {RECOVERY_AGEING_BUCKET_DEFS.map((def) => (
                    <td key={def.key}>
                      <strong>{inr(bucketTotals[def.key])}</strong>
                    </td>
                  ))}
                  <td>
                    <strong>{inr(bucketTotals.total)}</strong>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {drill ? (
        <div className="modal-back" role="presentation" onClick={() => setDrill(null)}>
          <div className="modal modal--xl" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal__head">
              <h3>
                {drill.summaryLabel} · {drill.bucket === 'total' ? 'Total' : bucketLabel(drill.bucket)}
              </h3>
              <button type="button" className="modal__x" onClick={() => setDrill(null)} aria-label="Close">
                ×
              </button>
            </div>
            <div className="modal__body">
              <div className="acct-table-scroll">
                <table className="brx-settle-table brx-recov-ageing__drill-table">
                  <thead>
                    <tr>
                      <th>JC Number</th>
                      <th>VRN</th>
                      <th>Customer</th>
                      <th>Mobile</th>
                      <th>Branch</th>
                      <th>Insurance Co.</th>
                      <th>Policy Number</th>
                      <th>Claim Number</th>
                      <th>Invoice No.</th>
                      <th>Invoice Date</th>
                      <th>Invoice Amt.</th>
                      <th>DO Amt.</th>
                      <th>Received</th>
                      <th>Discount / W/O</th>
                      <th>Outstanding</th>
                      <th>Ageing</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {drillCases.map((c) => {
                      const out = party === 'customer' ? c.customer_outstanding : c.insurance_outstanding
                      const recoveryRow = mergedRecoveryRows.find((r) => r.repair_card_id === c.repair_card_id)
                      const meta = enrichment?.settlements.get(c.repair_card_id)
                      const lines = enrichment?.linesByCard.get(c.repair_card_id) ?? []
                      const posted = postedDoComponentAmounts(
                        lines.filter(
                          (l) => !l.is_reversed && l.party === 'insurance' && l.line_type === 'do_component',
                        ) as Parameters<typeof postedDoComponentAmounts>[0],
                      )
                      let waiver = 0
                      let custPosted = 0
                      for (const l of lines) {
                        if (l.is_reversed) continue
                        if (l.party === 'insurance' && l.line_type === 'waiver') waiver += Number(l.amount) || 0
                        if (l.party === 'customer' && l.line_type === 'receipt' && l.component === 'CUSTOMER') {
                          custPosted += Number(l.amount) || 0
                        }
                      }
                      const recv =
                        party === 'customer'
                          ? custPosted
                          : (posted.basicAmount ?? 0) + (posted.gstAmount ?? 0) + (posted.tdsAmount ?? 0) ||
                            Number(recoveryRow?.do_released_amount ?? 0)
                      const adj =
                        party === 'customer'
                          ? Number(meta?.customer_discount_amount ?? 0)
                          : waiver
                      const mails = party === 'insurance' ? caseReplies.filter((r) => r.repair_card_id === c.repair_card_id) : []
                      return (
                        <Fragment key={c.repair_card_id}>
                        <tr>
                          <td>
                            <Link to={`/bodyshop-repair/board/car/${c.repair_card_id}`}>{c.job_card_no}</Link>
                          </td>
                          <td>{c.reg_number || '—'}</td>
                          <td>{c.customer_name || '—'}</td>
                          <td>{c.customer_phone || '—'}</td>
                          <td>{c.branch || '—'}</td>
                          <td>{c.insurer_label}</td>
                          <td>{c.insurance_policy_no || '—'}</td>
                          <td>{c.claim_intimation_no || '—'}</td>
                          <td>{c.invoice_number || '—'}</td>
                          <td>{fmtDate(c.invoice_date)}</td>
                          <td>{inr(c.invoice_amount)}</td>
                          <td>{inr(c.do_amount)}</td>
                          <td>{inr(recv)}</td>
                          <td>{inr(adj)}</td>
                          <td>{inr(out)}</td>
                          <td>{c.ageing_days == null ? '—' : `${c.ageing_days}d`}</td>
                          <td className="brx-recov-ageing__actions">
                            {recoveryRow && party === 'insurance' ? (
                              <>
                                {canSendRecoveryEmail ? (
                                  <div className="brx-recov-ageing__email-act">
                                    <button
                                      type="button"
                                      className="btn btn--sm"
                                      onClick={() =>
                                        setEmailCard({ id: c.repair_card_id, jobCardNo: c.job_card_no })
                                      }
                                    >
                                      {(() => {
                                        const n = emailSummaries.get(c.repair_card_id)?.sent_count ?? 0
                                        return n > 0 ? `Email (${n})` : 'Email'
                                      })()}
                                    </button>
                                    {emailSummaries.get(c.repair_card_id)?.last_sent_at ? (
                                      <span className="brx-recov-ageing__email-last">
                                        Last{' '}
                                        {fmtDate(
                                          emailSummaries.get(c.repair_card_id)!.last_sent_at!.slice(0, 10),
                                        )}
                                      </span>
                                    ) : null}
                                  </div>
                                ) : null}
                                <button
                                  type="button"
                                  className="btn btn--sm btn--primary"
                                  onClick={() => onPostPayment(recoveryRow)}
                                >
                                  Post payment
                                </button>
                              </>
                            ) : (
                              <Link className="btn btn--sm" to={`/bodyshop-repair/board/car/${c.repair_card_id}`}>
                                Open case
                              </Link>
                            )}
                          </td>
                        </tr>
                        {mails.length ? (
                          <tr>
                            <td colSpan={17} className="brx-recov-reply__cell">
                              <RecoveryReplyList rows={mails} onChanged={loadCaseReplies} />
                            </td>
                          </tr>
                        ) : null}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal__foot">
              <button type="button" className="btn" onClick={() => setDrill(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {mailDialog ? (
        <BodyshopRecoveryBulkEmailDialog
          startTab={mailDialog.tab}
          only={mailDialog.only}
          cardIds={bulkCardIds}
          filtered={branch !== 'all' || insurer !== BODYSHOP_INSURER_FILTER_ALL || search.trim() !== ''}
          onClose={() => setMailDialog(null)}
        />
      ) : null}

      {emailCard ? (
        <BodyshopRecoveryEmailDialog
          cardId={emailCard.id}
          jobCardNo={emailCard.jobCardNo}
          onClose={() => setEmailCard(null)}
          onSent={() => {
            void listRecoveryEmailSummaries(drillCases.map((x) => x.repair_card_id)).then(setEmailSummaries)
          }}
        />
      ) : null}
    </div>
  )
}