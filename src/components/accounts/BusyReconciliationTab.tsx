import { useCallback, useEffect, useMemo, useState } from 'react'
import DateRangeFilter, { type DateRange } from '../DateRangeFilter'
import { ACCOUNTS_VOUCHER_CUTOFF_DATE } from '../../lib/api/accounts'
import {
  adminCompleteBusyHistoricalReconciliation,
  adminSetBusyRegularExport,
  applyBusyReconciliationBatched,
  getBusyPaymentDashboard,
  getBusyPaymentWorkflowStatus,
  getBusyReconciliationSummary,
  getConsolidatedBusyReconciliationSummary,
  listAllBusyReconciliation,
  listBusyReconciliation,
  type BusyPaymentModule,
  type BusyPaymentMode,
  type BusyPaymentWorkflowStatus,
  type BusyReconciliationRow,
  type BusyReconciliationStatus,
  type BusyReconciliationSummaryTotals,
} from '../../lib/api/accountsBusyPaymentExport'
import type { AccountsPermissions } from '../../lib/api/accountsProcess'

const MODES: BusyPaymentMode[] = ['cash', 'upi', 'card']
const STATUSES: { value: BusyReconciliationStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All review states' },
  { value: 'unreviewed', label: 'Not yet reviewed' },
  { value: 'verified_imported', label: 'Verified imported in BUSY' },
  { value: 'verified_missing', label: 'Verified missing from BUSY' },
]

const PAGE_SIZE = 500
const APPLY_CHUNK = 200

type SelectionEntry = {
  source_module: BusyPaymentModule
  source_line_id: number
  amount: number
}

type Props = {
  perms: AccountsPermissions
  flash: (msg: string, ok?: boolean) => void
}

function rowKey(r: Pick<BusyReconciliationRow, 'source_module' | 'source_line_id'>) {
  return `${r.source_module}:${r.source_line_id}`
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

function formatDisplayDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  if (!y || !m || !d) return iso
  return `${d}/${m}/${y}`
}

function statusLabel(status: BusyReconciliationStatus | string): string {
  return status.replace(/_/g, ' ')
}

export default function BusyReconciliationTab({ perms, flash }: Props) {
  const [module, setModule] = useState<BusyPaymentModule>('mechanical')
  const [mode, setMode] = useState<BusyPaymentMode>('cash')
  const [range, setRange] = useState<DateRange>(() => ({
    from: ACCOUNTS_VOUCHER_CUTOFF_DATE,
    to: new Date().toISOString().slice(0, 10),
  }))
  const [branch, setBranch] = useState('')
  const [status, setStatus] = useState<BusyReconciliationStatus | 'all'>('unreviewed')
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<BusyReconciliationRow[]>([])
  const [total, setTotal] = useState(0)
  const [selection, setSelection] = useState<Map<string, SelectionEntry>>(new Map())
  const [workflow, setWorkflow] = useState<BusyPaymentWorkflowStatus | null>(null)
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null)
  const [phrase, setPhrase] = useState('')
  const [loading, setLoading] = useState(false)
  const [selectingAll, setSelectingAll] = useState(false)
  const [page, setPage] = useState(0)
  const [filterSummary, setFilterSummary] = useState<BusyReconciliationSummaryTotals | null>(null)
  const [orgSummary, setOrgSummary] = useState<BusyReconciliationSummaryTotals | null>(null)

  const bounds = useMemo(() => {
    const from = range.from || ACCOUNTS_VOUCHER_CUTOFF_DATE
    const to = range.to || new Date().toISOString().slice(0, 10)
    return { from, to }
  }, [range])

  const listFilters = useMemo(
    () => ({
      module,
      mode,
      from: bounds.from,
      to: bounds.to,
      branch: branch || null,
      status: status === 'all' ? null : status,
      voucherSearch: search || undefined,
    }),
    [module, mode, bounds.from, bounds.to, branch, status, search],
  )

  const selectedTotals = useMemo(() => {
    let amount = 0
    for (const e of selection.values()) amount += Number(e.amount)
    return { count: selection.size, amount }
  }, [selection])

  const pageAllSelected = useMemo(
    () => rows.length > 0 && rows.every((r) => selection.has(rowKey(r))),
    [rows, selection],
  )

  const pageSomeSelected = useMemo(
    () => rows.some((r) => selection.has(rowKey(r))) && !pageAllSelected,
    [rows, selection, pageAllSelected],
  )

  const loadPage = useCallback(async () => {
    setLoading(true)
    try {
      const list = await listBusyReconciliation({
        ...listFilters,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      })
      setRows(list.rows)
      setTotal(list.total)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load reconciliation', false)
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flash is not stable from AccountsPage
  }, [listFilters, page])

  const loadMeta = useCallback(async () => {
    try {
      const [wf, dash, fSum, oSum] = await Promise.all([
        getBusyPaymentWorkflowStatus(),
        getBusyPaymentDashboard(module, branch || null),
        getBusyReconciliationSummary({
          module,
          mode,
          from: bounds.from,
          to: bounds.to,
          branch: branch || null,
        }),
        getConsolidatedBusyReconciliationSummary({
          from: bounds.from,
          to: bounds.to,
          branch: branch || null,
        }),
      ])
      setWorkflow(wf)
      setDashboard(dash)
      setFilterSummary({
        total_count: Number(fSum.total_count ?? 0),
        total_amount: Number(fSum.total_amount ?? 0),
        unreviewed_count: Number(fSum.unreviewed_count ?? 0),
        verified_imported_count: Number(fSum.verified_imported_count ?? 0),
        verified_missing_count: Number(fSum.verified_missing_count ?? 0),
      })
      setOrgSummary(oSum)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load reconciliation summary', false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [module, mode, bounds.from, bounds.to, branch])

  const refresh = useCallback(async () => {
    await Promise.all([loadMeta(), loadPage()])
  }, [loadMeta, loadPage])

  useEffect(() => {
    setPage(0)
    setSelection(new Map())
  }, [module, mode, bounds.from, bounds.to, branch, status, search])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  useEffect(() => {
    void loadPage()
  }, [loadPage])

  function toggleRow(r: BusyReconciliationRow) {
    const k = rowKey(r)
    setSelection((prev) => {
      const next = new Map(prev)
      if (next.has(k)) next.delete(k)
      else {
        next.set(k, {
          source_module: r.source_module,
          source_line_id: r.source_line_id,
          amount: Number(r.amount),
        })
      }
      return next
    })
  }

  function selectAllOnPage() {
    setSelection((prev) => {
      const next = new Map(prev)
      for (const r of rows) {
        next.set(rowKey(r), {
          source_module: r.source_module,
          source_line_id: r.source_line_id,
          amount: Number(r.amount),
        })
      }
      return next
    })
  }

  async function selectAllFiltered() {
    if (total === 0) {
      flash('No vouchers match the current filters.', false)
      return
    }
    setSelectingAll(true)
    try {
      const all = await listAllBusyReconciliation(listFilters, PAGE_SIZE)
      setSelection((prev) => {
        const next = new Map(prev)
        for (const r of all) {
          next.set(rowKey(r), {
            source_module: r.source_module,
            source_line_id: r.source_line_id,
            amount: Number(r.amount),
          })
        }
        return next
      })
      flash(`Selected ${all.length} voucher(s) matching filters (all pages).`, true)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to select filtered vouchers', false)
    } finally {
      setSelectingAll(false)
    }
  }

  function clearSelection() {
    setSelection(new Map())
  }

  function togglePageMaster() {
    if (pageAllSelected) {
      setSelection((prev) => {
        const next = new Map(prev)
        for (const r of rows) next.delete(rowKey(r))
        return next
      })
    } else {
      selectAllOnPage()
    }
  }

  async function applyStatus(newStatus: BusyReconciliationStatus) {
    const items = Array.from(selection.values()).map((e) => ({
      source_module: e.source_module,
      source_line_id: e.source_line_id,
    }))
    if (items.length === 0) {
      flash('Select at least one voucher', false)
      return
    }
    const amt = selectedTotals.amount
    if (items.length >= 50) {
      if (phrase.trim().toUpperCase() !== 'CONFIRM HISTORICAL') {
        flash(`Bulk apply of ${items.length} vouchers (${formatInr(amt)}) requires typing CONFIRM HISTORICAL`, false)
        return
      }
    }
    if (!window.confirm(`Update ${items.length} selected voucher(s) (${formatInr(amt)}) to “${statusLabel(newStatus)}”?`)) {
      return
    }
    try {
      const updated = await applyBusyReconciliationBatched(
        items,
        newStatus,
        phrase.trim() || undefined,
        APPLY_CHUNK,
      )
      flash(`Updated ${updated} voucher(s).`, true)
      setSelection(new Map())
      await refresh()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Update failed', false)
    }
  }

  async function adminCompleteHistorical() {
    if (!perms.admin) return
    if (!window.confirm('Mark historical reconciliation complete? Regular export still requires a separate activation.')) return
    try {
      setWorkflow(await adminCompleteBusyHistoricalReconciliation())
      flash('Historical reconciliation marked complete.', true)
      await loadMeta()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed', false)
    }
  }

  async function adminEnableRegular() {
    if (!perms.admin) return
    if (!window.confirm('Enable regular pending-export workflow (backlog recovery on export)?')) return
    try {
      setWorkflow(await adminSetBusyRegularExport(true))
      flash('Regular BUSY export workflow enabled.', true)
      await loadMeta()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed', false)
    }
  }

  const filterAmount = filterSummary?.total_amount ?? 0
  const filterCount = filterSummary?.total_count ?? total

  return (
    <div className="busy-recon">
      <h2 className="busy-recon__title">BUSY historical reconciliation</h2>
      <p className="cft__label busy-recon__lead">
        From {formatDisplayDate(ACCOUNTS_VOUCHER_CUTOFF_DATE)}. Verify against BUSY ledgers; regular pending-export stays off until
        historical work is complete and an admin enables it.
      </p>

      {orgSummary && (
        <div className="busy-recon__kpi-grid" aria-label="Consolidated summary all modes">
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">All modes · total</span>
            <span className="busy-recon__kpi-value">{orgSummary.total_count.toLocaleString('en-IN')}</span>
            <span className="busy-recon__kpi-sub">{formatInr(orgSummary.total_amount)}</span>
          </div>
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">Not reviewed</span>
            <span className="busy-recon__kpi-value">{orgSummary.unreviewed_count.toLocaleString('en-IN')}</span>
          </div>
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">Verified imported</span>
            <span className="busy-recon__kpi-value">{orgSummary.verified_imported_count.toLocaleString('en-IN')}</span>
          </div>
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">Verified missing</span>
            <span className="busy-recon__kpi-value">{orgSummary.verified_missing_count.toLocaleString('en-IN')}</span>
          </div>
        </div>
      )}

      {workflow && (
        <div className="brx-settle-banner busy-recon__banner">
          Historical complete: {workflow.historical_reconciliation_completed_at ? 'Yes' : 'No'}
          {' · '}
          Regular pending-export: {workflow.regular_export_allowed ? 'Active' : 'Inactive'}
          {' · '}
          Org-wide unreviewed eligible: {(workflow.unreviewed_eligible_count ?? 0).toLocaleString('en-IN')}
        </div>
      )}

      <div className="acct-filter-strip busy-recon__filters">
        <select className="cft__sel" value={module} onChange={(e) => setModule(e.target.value as BusyPaymentModule)}>
          <option value="mechanical">Mechanical</option>
          <option value="bodyshop">Bodyshop</option>
        </select>
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            className={`btn ${mode === m ? 'btn--primary' : ''}`}
            onClick={() => setMode(m)}
          >
            {m.toUpperCase()}
          </button>
        ))}
        <DateRangeFilter range={range} onChange={setRange} label="Dates:" includeAll />
        <input className="inp" placeholder="Branch (optional)" value={branch} onChange={(e) => setBranch(e.target.value)} />
        <select className="cft__sel" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          {STATUSES.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>
        <input className="inp" placeholder="Voucher search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className="btn" onClick={() => void refresh()} disabled={loading || selectingAll}>
          Refresh
        </button>
      </div>

      {filterSummary && (
        <p className="busy-recon__filter-population">
          <strong>Current filter</strong> ({module} · {mode.toUpperCase()}):{' '}
          {filterCount.toLocaleString('en-IN')} vouchers · {formatInr(filterAmount)}
          {' · '}Not reviewed {filterSummary.unreviewed_count.toLocaleString('en-IN')}
          {' · '}Imported {filterSummary.verified_imported_count.toLocaleString('en-IN')}
          {' · '}Missing {filterSummary.verified_missing_count.toLocaleString('en-IN')}
          {dashboard && (
            <>
              {' · '}Never exported {String(dashboard.never_exported_count)}
              {' · '}Unconfirmed export {String(dashboard.exported_unconfirmed_count)}
            </>
          )}
        </p>
      )}

      <div className="busy-recon__selection-bar">
        <div className="busy-recon__selection-primary">
          <strong>Your selection:</strong>{' '}
          {selectedTotals.count.toLocaleString('en-IN')} voucher(s) · {formatInr(selectedTotals.amount)}
        </div>
        <p className="busy-recon__selection-hint cft__label">
          Selection is independent of the grid page. Filtered population: {total.toLocaleString('en-IN')} row(s) shown across{' '}
          {Math.max(1, Math.ceil(total / PAGE_SIZE))} page(s).
        </p>
        <div className="busy-recon__selection-actions">
          <button type="button" className="btn" onClick={selectAllOnPage} disabled={rows.length === 0 || loading}>
            Select All
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void selectAllFiltered()}
            disabled={loading || selectingAll || total === 0}
          >
            {selectingAll ? 'Selecting…' : 'Select All Filtered Records'}
          </button>
          <button type="button" className="btn" onClick={clearSelection} disabled={selection.size === 0}>
            Clear Selection
          </button>
        </div>
      </div>

      {perms.admin && (
        <div className="busy-recon__admin-row">
          <button type="button" className="btn" onClick={() => void adminCompleteHistorical()}>
            Mark historical reconciliation complete
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void adminEnableRegular()}>
            Activate regular pending-export workflow
          </button>
        </div>
      )}

      <div className="busy-recon__bulk-row">
        <button type="button" className="btn" disabled={!perms.modify || selection.size === 0} onClick={() => void applyStatus('verified_imported')}>
          Mark selected · verified imported
        </button>
        <button type="button" className="btn" disabled={!perms.modify || selection.size === 0} onClick={() => void applyStatus('verified_missing')}>
          Mark selected · verified missing
        </button>
        <button type="button" className="btn" disabled={!perms.modify || selection.size === 0} onClick={() => void applyStatus('unreviewed')}>
          Reset selected · not reviewed
        </button>
        <input
          className="inp busy-recon__phrase"
          placeholder="Type CONFIRM HISTORICAL (≥50 selected)"
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          aria-label="Bulk confirmation phrase"
        />
      </div>

      <div className="busy-recon__pager">
        <button type="button" className="btn" disabled={page === 0 || loading} onClick={() => setPage((p) => Math.max(0, p - 1))}>
          ‹ Prev
        </button>
        <span className="cft__label">
          Page {page + 1} / {Math.max(1, Math.ceil(total / PAGE_SIZE))}
          {' · '}
          Showing {rows.length} of {total.toLocaleString('en-IN')}
        </span>
        <button
          type="button"
          className="btn"
          disabled={(page + 1) * PAGE_SIZE >= total || loading}
          onClick={() => setPage((p) => p + 1)}
        >
          Next ›
        </button>
      </div>

      {loading && <p className="busy-recon__loading">Loading…</p>}

      <div className="busy-recon__table-wrap">
        <table className="busy-recon-table">
          <thead>
            <tr>
              <th className="busy-recon-table__check">
                <input
                  type="checkbox"
                  aria-label="Select all on this page"
                  checked={pageAllSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = pageSomeSelected
                  }}
                  onChange={togglePageMaster}
                  disabled={rows.length === 0}
                />
              </th>
              <th>Export date</th>
              <th>Voucher</th>
              <th className="busy-recon-table__num">Amount</th>
              <th>Job card</th>
              <th>Customer / reg</th>
              <th>Invoice</th>
              <th>Status</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const k = rowKey(r)
              const selected = selection.has(k)
              return (
                <tr
                  key={k}
                  className={[
                    r.needs_busy_correction ? 'busy-recon-table__row--warn' : '',
                    selected ? 'busy-recon-table__row--selected' : '',
                  ].filter(Boolean).join(' ') || undefined}
                >
                  <td className="busy-recon-table__check">
                    <input type="checkbox" checked={selected} onChange={() => toggleRow(r)} aria-label={`Select ${r.voucher_no}`} />
                  </td>
                  <td>{formatDisplayDate(r.export_date)}</td>
                  <td className="busy-recon-table__voucher">{r.voucher_no}</td>
                  <td className="busy-recon-table__num">{formatInr(Number(r.amount))}</td>
                  <td>{r.job_card ?? '—'}</td>
                  <td>
                    <span className="busy-recon-table__customer">{r.customer_name ?? '—'}</span>
                    {r.reg_number ? <span className="busy-recon-table__reg"> {r.reg_number}</span> : null}
                  </td>
                  <td>{r.invoice_number ?? '—'}</td>
                  <td>
                    <span className={`busy-recon-table__status busy-recon-table__status--${r.reconciliation_status}`}>
                      {statusLabel(r.reconciliation_status)}
                    </span>
                  </td>
                  <td>
                    {r.needs_busy_correction ? 'BUSY correction' : ''}
                    {r.exported_unconfirmed ? (r.needs_busy_correction ? ' · ' : '') + 'Export unconfirmed' : ''}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}