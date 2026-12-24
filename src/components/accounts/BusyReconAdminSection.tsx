import { useCallback, useEffect, useMemo, useState } from 'react'
import DateRangeFilter, { type DateRange } from '../DateRangeFilter'
import { ACCOUNTS_VOUCHER_CUTOFF_DATE } from '../../lib/api/accounts'
import {
  adminCompleteBusyHistoricalReconciliation,
  adminSetBusyRegularExport,
  applyBusyReconciliationBatched,
  getBusyPaymentWorkflowStatus,
  listAllBusyReconciliation,
  listBusyReconciliation,
  type BusyPaymentModule,
  type BusyPaymentMode,
  type BusyPaymentWorkflowStatus,
  type BusyReconciliationRow,
  type BusyReconciliationStatus,
} from '../../lib/api/accountsBusyPaymentExport'
import type { AccountsPermissions } from '../../lib/api/accountsProcess'

const MODES: BusyPaymentMode[] = ['cash', 'upi', 'card']
const PAGE_SIZE = 500
const APPLY_CHUNK = 200

const STATUSES: { value: BusyReconciliationStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All review states' },
  { value: 'unreviewed', label: 'Not yet reviewed' },
  { value: 'verified_imported', label: 'Verified imported in BUSY' },
  { value: 'verified_missing', label: 'Verified missing from BUSY' },
]

type SelectionEntry = {
  source_module: BusyPaymentModule
  source_line_id: number
  amount: number
}

type Props = {
  perms: AccountsPermissions
  flash: (msg: string, ok?: boolean) => void
  branch: string
  refreshKey: number
  onCorrected: () => void
}

function rowKey(r: Pick<BusyReconciliationRow, 'source_module' | 'source_line_id'>) {
  return `${r.source_module}:${r.source_line_id}`
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount)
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

export default function BusyReconAdminSection({ perms, flash, branch, refreshKey, onCorrected }: Props) {
  if (!perms.admin) return null

  const [workflow, setWorkflow] = useState<BusyPaymentWorkflowStatus | null>(null)
  const [module, setModule] = useState<BusyPaymentModule>('mechanical')
  const [mode, setMode] = useState<BusyPaymentMode>('cash')
  const [range, setRange] = useState<DateRange>(() => ({
    from: ACCOUNTS_VOUCHER_CUTOFF_DATE,
    to: new Date().toISOString().slice(0, 10),
  }))
  const [localBranch, setLocalBranch] = useState(branch)
  const [status, setStatus] = useState<BusyReconciliationStatus | 'all'>('unreviewed')
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<BusyReconciliationRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [selection, setSelection] = useState<Map<string, SelectionEntry>>(new Map())
  const [phrase, setPhrase] = useState('')
  const [loading, setLoading] = useState(false)
  const [selectingAll, setSelectingAll] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)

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
      branch: localBranch || null,
      status: status === 'all' ? null : status,
      voucherSearch: search || undefined,
    }),
    [module, mode, bounds.from, bounds.to, localBranch, status, search],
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

  const loadWorkflow = useCallback(async () => {
    try {
      setWorkflow(await getBusyPaymentWorkflowStatus())
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load workflow status', false)
    }
  }, [flash])

  const loadPage = useCallback(async () => {
    setLoading(true)
    try {
      const list = await listBusyReconciliation({
        ...listFilters,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        includeTotal: page === 0,
      })
      setRows(list.rows)
      setTotal(list.total)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load vouchers', false)
    } finally {
      setLoading(false)
    }
  }, [listFilters, page, flash])

  useEffect(() => {
    setLocalBranch(branch)
  }, [branch])

  useEffect(() => {
    if (panelOpen) void loadWorkflow()
  }, [loadWorkflow, refreshKey, panelOpen])

  useEffect(() => {
    setPage(0)
    setSelection(new Map())
  }, [module, mode, bounds.from, bounds.to, localBranch, status, search])

  useEffect(() => {
    if (panelOpen) void loadPage()
  }, [loadPage, refreshKey, panelOpen])

  async function adminCompleteHistorical() {
    if (!window.confirm('Mark historical reconciliation complete? Desk export + ledger import are unchanged.')) return
    try {
      await adminCompleteBusyHistoricalReconciliation()
      flash('Historical reconciliation marked complete.', true)
      await loadWorkflow()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed', false)
    }
  }

  async function adminSetRegular(enabled: boolean) {
    const msg = enabled
      ? 'Enable regular pending-export workflow (backlog recovery on export)?'
      : 'Disable regular pending-export workflow?'
    if (!window.confirm(msg)) return
    try {
      await adminSetBusyRegularExport(enabled)
      flash(enabled ? 'Regular export workflow enabled.' : 'Regular export workflow disabled.', true)
      await loadWorkflow()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed', false)
    }
  }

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
      flash(`Selected ${all.length} voucher(s) matching filters.`, true)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to select filtered vouchers', false)
    } finally {
      setSelectingAll(false)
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
      const updated = await applyBusyReconciliationBatched(items, newStatus, phrase.trim() || undefined, APPLY_CHUNK)
      flash(`Updated ${updated} voucher(s).`, true)
      setSelection(new Map())
      await loadPage()
      onCorrected()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Update failed', false)
    }
  }

  function togglePageMaster() {
    if (pageAllSelected) {
      setSelection((prev) => {
        const next = new Map(prev)
        for (const r of rows) next.delete(rowKey(r))
        return next
      })
    } else {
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
  }

  return (
    <details
      className="busy-recon-admin"
      onToggle={(e) => setPanelOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>Admin — workflow gates &amp; manual reconciliation</summary>
      <p className="cft__label busy-recon-admin__lead">
        Historical completion and regular-export activation apply to the legacy backlog export path, not the desk
        Export Pending / Import BUSY ledger flow. Manual status updates remain audited and require{' '}
        <code>CONFIRM HISTORICAL</code> for bulk (≥50).
      </p>

      {workflow && (
        <div className="busy-recon-admin__status">
          <span>
            Historical reconciliation complete:{' '}
            <strong>{workflow.historical_reconciliation_completed_at ? 'Yes' : 'No'}</strong>
          </span>
          <span>
            Regular export enabled: <strong>{workflow.regular_export_enabled ? 'Yes' : 'No'}</strong>
          </span>
          <span>
            Regular export allowed: <strong>{workflow.regular_export_allowed ? 'Yes' : 'No'}</strong>
          </span>
        </div>
      )}

      <div className="busy-recon__admin-row">
        <button type="button" className="btn" onClick={() => void adminCompleteHistorical()}>
          Mark historical reconciliation complete
        </button>
        {workflow && !workflow.regular_export_enabled && (
          <button type="button" className="btn btn--primary" onClick={() => void adminSetRegular(true)}>
            Activate regular pending-export workflow
          </button>
        )}
        {workflow?.regular_export_enabled && (
          <button type="button" className="btn" onClick={() => void adminSetRegular(false)}>
            Disable regular pending-export workflow
          </button>
        )}
      </div>

      <div className="acct-filter-strip busy-recon__filters">
        <select className="cft__sel" value={module} onChange={(e) => setModule(e.target.value as BusyPaymentModule)}>
          <option value="mechanical">Mechanical</option>
          <option value="bodyshop">Bodyshop</option>
        </select>
        {MODES.map((m) => (
          <button key={m} type="button" className={`btn ${mode === m ? 'btn--primary' : ''}`} onClick={() => setMode(m)}>
            {m.toUpperCase()}
          </button>
        ))}
        <DateRangeFilter range={range} onChange={setRange} label="Dates:" includeAll />
        <input
          className="inp"
          placeholder="Branch (optional)"
          value={localBranch}
          onChange={(e) => setLocalBranch(e.target.value)}
        />
        <select className="cft__sel" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          {STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <input className="inp" placeholder="Voucher search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className="btn" onClick={() => void loadPage()} disabled={loading || selectingAll}>
          Refresh grid
        </button>
      </div>

      <div className="busy-recon__selection-bar">
        <SelectionSummary count={selectedTotals.count} amount={selectedTotals.amount} total={total} />
        <div className="busy-recon__selection-actions">
          <button
            type="button"
            className="btn"
            onClick={() => void selectAllFiltered()}
            disabled={loading || selectingAll || total === 0}
          >
            {selectingAll ? 'Selecting…' : 'Select all filtered'}
          </button>
          <button type="button" className="btn" onClick={() => setSelection(new Map())} disabled={selection.size === 0}>
            Clear selection
          </button>
        </div>
      </div>

      <div className="busy-recon__bulk-row">
        <button
          type="button"
          className="btn"
          disabled={!perms.modify || selection.size === 0}
          onClick={() => void applyStatus('verified_imported')}
        >
          Mark selected · verified imported
        </button>
        <button
          type="button"
          className="btn"
          disabled={!perms.modify || selection.size === 0}
          onClick={() => void applyStatus('verified_missing')}
        >
          Mark selected · verified missing
        </button>
        <button
          type="button"
          className="btn"
          disabled={!perms.modify || selection.size === 0}
          onClick={() => void applyStatus('unreviewed')}
        >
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
          Page {page + 1} / {Math.max(1, Math.ceil(total / PAGE_SIZE))} · Showing {rows.length} of{' '}
          {total.toLocaleString('en-IN')}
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

      <div className="busy-recon__table-wrap busy-recon-admin__table-wrap">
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
              <th>Status</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const k = rowKey(r)
              return (
                <tr
                  key={k}
                  className={[
                    r.needs_busy_correction ? 'busy-recon-table__row--warn' : '',
                    selection.has(k) ? 'busy-recon-table__row--selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined}
                >
                  <td className="busy-recon-table__check">
                    <input type="checkbox" checked={selection.has(k)} onChange={() => toggleRow(r)} aria-label={`Select ${r.voucher_no}`} />
                  </td>
                  <td>{formatDisplayDate(r.export_date)}</td>
                  <td className="busy-recon-table__voucher">{r.voucher_no}</td>
                  <td className="busy-recon-table__num">{formatInr(Number(r.amount))}</td>
                  <td>{r.job_card ?? '—'}</td>
                  <td>{statusLabel(r.reconciliation_status)}</td>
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
    </details>
  )
}

function SelectionSummary({ count, amount, total }: { count: number; amount: number; total: number }) {
  return (
    <div className="busy-recon__selection-primary">
      <strong>Selection:</strong> {count.toLocaleString('en-IN')} voucher(s) · {formatInr(amount)}
      <span className="busy-recon__selection-hint"> · Filtered population {total.toLocaleString('en-IN')}</span>
    </div>
  )
}