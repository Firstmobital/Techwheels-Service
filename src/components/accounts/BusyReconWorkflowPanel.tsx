import { useCallback, useEffect, useState } from 'react'
import DateRangeFilter, { type DateRange } from '../DateRangeFilter'
import { ACCOUNTS_VOUCHER_CUTOFF_DATE } from '../../lib/api/accounts'
import { preparePendingBusyPaymentExport, recordAndDownloadPendingBusyExport } from '../../lib/api/busyPendingPaymentExport'
import {
  getConsolidatedBusyReconciliationSummary,
  type BusyPaymentMode,
  type BusyReconciliationSummaryTotals,
} from '../../lib/api/accountsBusyPaymentExport'
import type { BodyshopFilter, MechanicalFilter } from '../../lib/api/accountsDesk'
import type { AccountsPermissions } from '../../lib/api/accountsProcess'
import BusyLedgerImportModal from './BusyLedgerImportModal'

const MODES: BusyPaymentMode[] = ['cash', 'upi', 'card']

type Props = {
  perms: AccountsPermissions
  flash: (msg: string, ok?: boolean) => void
  mechFilter: MechanicalFilter
  bsFilter: BodyshopFilter
  branch: string
  onRefresh: () => void
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount)
}

export default function BusyReconWorkflowPanel(props: Props) {
  const { perms, flash, mechFilter, bsFilter, branch, onRefresh } = props
  const [mode, setMode] = useState<BusyPaymentMode>('cash')
  const [range, setRange] = useState<DateRange>(() => ({
    from: new Date().toISOString().slice(0, 10),
    to: new Date().toISOString().slice(0, 10),
  }))
  const [exporting, setExporting] = useState(false)
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const [orgSummary, setOrgSummary] = useState<BusyReconciliationSummaryTotals | null>(null)

  const bounds = {
    from: range.from || ACCOUNTS_VOUCHER_CUTOFF_DATE,
    to: range.to || range.from || new Date().toISOString().slice(0, 10),
  }

  const loadMeta = useCallback(async () => {
    try {
      const org = await getConsolidatedBusyReconciliationSummary({
        from: ACCOUNTS_VOUCHER_CUTOFF_DATE,
        to: new Date().toISOString().slice(0, 10),
        branch: branch || null,
      })
      setOrgSummary(org)
    } catch {
      /* non-blocking */
    }
  }, [branch])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  async function exportPending() {
    if (!perms.modify) return
    setExporting(true)
    try {
      const prep = await preparePendingBusyPaymentExport({
        mode,
        from: bounds.from,
        to: bounds.to,
        branch: branch || null,
        mechFilter,
        bsFilter,
      })
      if (prep.lines.length === 0) {
        flash('No pending vouchers for this mode and date range.', false)
        return
      }
      await recordAndDownloadPendingBusyExport({
        mode,
        from: bounds.from,
        to: bounds.to,
        branch: branch || null,
        lines: prep.lines,
      })
      flash(`Downloaded ${prep.lines.length} pending voucher(s) for BUSY import.`, true)
      onRefresh()
      await loadMeta()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Export failed', false)
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="busy-recon-workflow" aria-label="BUSY reconciliation">
      <h2 className="busy-recon__title">BUSY reconciliation</h2>
      <p className="cft__label busy-recon__lead">
        Export vouchers not yet matched to BUSY, post them in BUSY, then upload the account ledger to reconcile automatically.
      </p>

      {orgSummary && (
        <div className="busy-recon__kpi-grid" aria-label="Consolidated reconciliation">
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

      <div className="busy-recon-workflow__controls">
        <div className="busy-recon-workflow__modes">
          {MODES.map((m) => (
            <button key={m} type="button" className={`btn ${mode === m ? 'btn--primary' : ''}`} onClick={() => setMode(m)}>
              {m.toUpperCase()}
            </button>
          ))}
        </div>
        <DateRangeFilter range={range} onChange={setRange} label="Date:" />
        <div className="busy-recon-workflow__cta">
          <button
            type="button"
            className="btn btn--primary busy-recon-workflow__cta-main"
            disabled={!perms.modify || exporting}
            onClick={() => void exportPending()}
          >
            {exporting ? 'Preparing…' : 'Export Pending to BUSY'}
          </button>
          <button
            type="button"
            className="btn btn--primary busy-recon-workflow__cta-main"
            disabled={!perms.modify}
            onClick={() => setLedgerOpen(true)}
          >
            Import BUSY Ledger
          </button>
        </div>
      </div>

      <BusyLedgerImportModal
        open={ledgerOpen}
        onClose={() => setLedgerOpen(false)}
        mode={mode}
        flash={flash}
        onApplied={() => {
          onRefresh()
          void loadMeta()
        }}
      />
    </section>
  )
}