import { useCallback, useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import {
  buildBodyshopBusyPaymentExportRows,
  buildMechanicalBusyPaymentExportRows,
  BUSY_PAYMENT_EXPORT_HEADERS,
  isBusyPaymentExportBlocked,
  uniqueDmsInvoiceDateByJc,
  mechanicalExportJcNumbers,
  mechanicalExportRegNumbers,
  mechanicalExportInvoiceNumbers,
  type BodyshopPaymentModeFilter,
  type MechanicalPaymentModeFilter,
} from '../../lib/api/accounts'
import { exportBodyshopCases, exportMechanicalCases, type BodyshopFilter, type MechanicalFilter } from '../../lib/api/accountsDesk'
import {
  classifyBusyExportPreview,
  createBusyPaymentExportBatch,
  fetchAllBusyVoucherFlags,
  getBusyPaymentWorkflowStatus,
  type BusyExportLineInput,
  type BusyExportScope,
  type BusyPaymentMode,
  type BusyPaymentModule,
  stableBusyExportIdempotencyKey,
} from '../../lib/api/accountsBusyPaymentExport'
import {
  buildBusyPartyNameByInvoice,
  buildBusyPartyNameByJobCard,
  buildBusyPartyNameByVehicleRegistration,
  dedupeBusyLabourRows,
  fetchBusyLabourRowsByInvoiceNumbers,
  fetchBusyLabourRowsByJobCardNumbers,
  fetchBusyLabourRowsByVehicleRegistrationNumbers,
} from '../../lib/busy'
import Portal from './Portal'

type Props = {
  open: boolean
  onClose: () => void
  module: BusyPaymentModule
  paymentMode: BusyPaymentMode
  mechFilter: MechanicalFilter
  bsFilter: BodyshopFilter
  branchFilter: string
  flash: (msg: string, ok?: boolean) => void
}

function periodBounds(range: { from: string; to: string }) {
  const from = range.from || range.to || '2026-09-02'
  const to = range.to || range.from || from
  return { from, to }
}

export default function BusyExportPreviewModal(props: Props) {
  const { open, onClose, module, paymentMode, mechFilter, bsFilter, branchFilter, flash } = props
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [workflow, setWorkflow] = useState<Awaited<ReturnType<typeof getBusyPaymentWorkflowStatus>> | null>(null)
  const [preview, setPreview] = useState<ReturnType<typeof classifyBusyExportPreview> | null>(null)
  const [error, setError] = useState<string | null>(null)

  const period = useMemo(() => {
    const r = module === 'mechanical' ? mechFilter.range : bsFilter.range
    return periodBounds(r)
  }, [module, mechFilter.range, bsFilter.range])

  const loadPreview = useCallback(async () => {
    if (!open) return
    setLoading(true)
    setError(null)
    try {
      const wf = await getBusyPaymentWorkflowStatus()
      setWorkflow(wf)
      const modeFilter = paymentMode as MechanicalPaymentModeFilter
      const isMech = module === 'mechanical'
      const regularAllowed = wf.regular_export_allowed
      const exportScope: BusyExportScope = regularAllowed ? 'regular' : 'desk'
      const wideRange = regularAllowed
        ? { from: wf.cutoff, to: period.to }
        : period

      const mechExport = isMech ? await exportMechanicalCases(mechFilter) : null
      const bsExport = isMech ? null : await exportBodyshopCases(bsFilter, false)
      const exportCases = mechExport
        ? mechExport.cases
        : (bsExport?.cases ?? []).map((row) => ({
            invoice_number: row.invoice_number,
            jc_number: row.job_card_no,
            reg_number: row.reg_number,
          }))
      const [labourByInvoice, labourByJc, labourByVrn] = await Promise.all([
        fetchBusyLabourRowsByInvoiceNumbers(mechanicalExportInvoiceNumbers(exportCases)),
        fetchBusyLabourRowsByJobCardNumbers(mechanicalExportJcNumbers(exportCases)),
        fetchBusyLabourRowsByVehicleRegistrationNumbers(mechanicalExportRegNumbers(exportCases)),
      ])
      const labour = dedupeBusyLabourRows([...labourByInvoice, ...labourByJc, ...labourByVrn])
      const { partyNameByInvoice, invoiceDateByInvoice } = buildBusyPartyNameByInvoice(labour)
      const { partyNameByJc } = buildBusyPartyNameByJobCard(labour)
      const { partyNameByVrn } = buildBusyPartyNameByVehicleRegistration(labour)
      const dmsByJc = uniqueDmsInvoiceDateByJc(labour)

      const result = isMech
        ? buildMechanicalBusyPaymentExportRows({
            cases: mechExport?.cases ?? [],
            lines: mechExport?.lines ?? [],
            paymentModeFilter: modeFilter,
            range: wideRange,
            restrictLinesToRange: regularAllowed,
            restrictByBusyExportDate: regularAllowed,
            busyPartyNameByInvoice: partyNameByInvoice,
            busyPartyNameByJc: partyNameByJc,
            busyPartyNameByVrn: partyNameByVrn,
            dmsInvoiceDateByInvoice: invoiceDateByInvoice,
            dmsInvoiceDateByJc: dmsByJc,
          })
        : buildBodyshopBusyPaymentExportRows({
            cases: bsExport?.cases ?? [],
            lines: bsExport?.lines ?? [],
            range: regularAllowed ? wideRange : period,
            paymentModeFilter: modeFilter as BodyshopPaymentModeFilter,
            busyPartyNameByInvoice: partyNameByInvoice,
            busyPartyNameByJc: partyNameByJc,
            busyPartyNameByVrn: partyNameByVrn,
            dmsInvoiceDateByInvoice: invoiceDateByInvoice,
            dmsInvoiceDateByJc: dmsByJc,
          })

      if (isBusyPaymentExportBlocked(result)) {
        setError(`Export blocked: ${result.missingEligibleVoucherCount} eligible receipt(s) lack persisted voucher numbers.`)
        setPreview(null)
        return
      }

      const zipped: BusyExportLineInput[] = result.rows.map((row, i) => {
        const key = result.lineKeys[i]
        if (!key) throw new Error('Export row missing payment line identity')
        return {
          source_module: key.source_module,
          source_line_id: key.source_line_id,
          row_snapshot: row,
          export_date_ymd: key.export_date_ymd,
        }
      })

      const flagRows = await fetchAllBusyVoucherFlags({
        module,
        mode: paymentMode,
        from: regularAllowed ? wf.cutoff : period.from,
        to: period.to,
        branch: branchFilter || null,
      })
      const importedKeys = new Set<string>()
      const unconfirmedKeys = new Set<string>()
      for (const row of flagRows) {
        const k = `${row.source_module}:${row.source_line_id}`
        if (row.imported || row.reconciliation_status === 'verified_imported' || row.needs_busy_correction) {
          importedKeys.add(k)
        }
        if (row.exported_unconfirmed) unconfirmedKeys.add(k)
      }

      const classified = classifyBusyExportPreview({
        lines: zipped,
        periodFrom: period.from,
        periodTo: period.to,
        cutoff: wf.cutoff,
        importedKeys,
        unconfirmedKeys,
        regularExportAllowed: regularAllowed,
        deskOnly: exportScope === 'desk',
      })
      setPreview(classified)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Preview failed')
      setPreview(null)
    } finally {
      setLoading(false)
    }
  }, [open, module, paymentMode, mechFilter, bsFilter, branchFilter, period])

  useEffect(() => {
    void loadPreview()
  }, [loadPreview])

  async function confirmDownload() {
    if (!preview || preview.eligible.length === 0) return
    setExporting(true)
    try {
      const wf = workflow ?? await getBusyPaymentWorkflowStatus()
      const exportScope: BusyExportScope = wf.regular_export_allowed ? 'regular' : 'desk'
      const idem = stableBusyExportIdempotencyKey({
        module,
        mode: paymentMode,
        periodFrom: period.from,
        periodTo: period.to,
        scope: exportScope,
        lineIds: preview.eligible.map((l) => ({
          source_module: l.source_module,
          source_line_id: l.source_line_id,
        })),
      })
      await createBusyPaymentExportBatch({
        module,
        mode: paymentMode,
        periodFrom: period.from,
        periodTo: period.to,
        branch: branchFilter || null,
        exportScope,
        lines: preview.eligible,
        idempotencyKey: idem,
      })
      const sheet = XLSX.utils.json_to_sheet(
        preview.eligible.map((l) => l.row_snapshot),
        { header: [...BUSY_PAYMENT_EXPORT_HEADERS] },
      )
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, sheet, 'Payments')
      XLSX.writeFile(wb, module === 'mechanical' ? 'accounts-mechanical-busy-payments.xlsx' : 'accounts-bodyshop-busy-payments.xlsx')
      flash(`Export batch recorded (${preview.totalCount} vouchers). Download started; import is not confirmed until you confirm in BUSY Export History.`, true)
      onClose()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Export batch failed — file not downloaded', false)
    } finally {
      setExporting(false)
    }
  }

  if (!open) return null

  return (
    <Portal>
      <div className="acct-modal-backdrop" role="dialog" aria-modal="true">
        <div className="acct-modal" style={{ maxWidth: 720, width: '96vw' }}>
          <h2 style={{ marginTop: 0 }}>BUSY payment export preview</h2>
          <p className="cft__label">
            {module === 'mechanical' ? 'Mechanical' : 'Bodyshop'} · {paymentMode.toUpperCase()} · Period {period.from} – {period.to}
            {branchFilter ? ` · Branch ${branchFilter}` : ''}
          </p>
          {workflow && !workflow.regular_export_allowed && (
            <div className="brx-settle-banner" style={{ marginBottom: 12 }}>
              Regular pending-export recovery is off. This export uses the current desk period only and still records a batch.
              Complete historical reconciliation and have an administrator enable regular export to include backlog automatically.
            </div>
          )}
          {loading && <p>Loading preview…</p>}
          {error && <div className="brx-settle-banner is-error">{error}</div>}
          {preview && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
                <div className="brx-settle-banner">
                  <strong>Previous pending</strong>
                  <div>{preview.backlogCount} · ₹{preview.backlogAmount.toFixed(2)}</div>
                </div>
                <div className="brx-settle-banner">
                  <strong>Selected period</strong>
                  <div>{preview.periodCount} · ₹{preview.periodAmount.toFixed(2)}</div>
                </div>
                <div className="brx-settle-banner">
                  <strong>Re-export warning</strong>
                  <div>{preview.reexportCount} previously exported, unconfirmed</div>
                </div>
                <div className="brx-settle-banner">
                  <strong>Total to export</strong>
                  <div>{preview.totalCount} · ₹{preview.totalAmount.toFixed(2)}</div>
                </div>
              </div>
              {preview.reexportCount > 0 && (
                <div className="brx-settle-banner is-error" style={{ marginBottom: 12 }}>
                  Some vouchers were already sent in an earlier export but not confirmed. They may already exist in BUSY.
                </div>
              )}
              <div style={{ maxHeight: 200, overflow: 'auto', border: '1px solid var(--border)', marginBottom: 12 }}>
                <table className="acct-table" style={{ fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Voucher</th>
                      <th>Amount</th>
                      <th>Re-export?</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.eligible.slice(0, 200).map((line) => (
                      <tr key={`${line.source_module}-${line.source_line_id}`}>
                        <td>{line.export_date_ymd}</td>
                        <td>{line.row_snapshot.voucher_no}</td>
                        <td>{line.row_snapshot['Amount DR']}</td>
                        <td>{line.previously_exported_unconfirmed ? 'Yes' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.eligible.length > 200 && (
                <p className="cft__label">Showing first 200 of {preview.eligible.length} vouchers.</p>
              )}
            </>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose} disabled={exporting}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={exporting || loading || !preview || preview.totalCount === 0}
              onClick={() => void confirmDownload()}
            >
              {exporting ? 'Recording…' : 'Download Excel & record batch'}
            </button>
          </div>
        </div>
      </div>
    </Portal>
  )
}