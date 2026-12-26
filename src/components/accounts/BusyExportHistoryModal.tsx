import { useCallback, useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { BUSY_PAYMENT_EXPORT_HEADERS } from '../../lib/api/accounts'
import {
  confirmBusyPaymentImport,
  getBusyPaymentExportBatch,
  listBusyPaymentExportBatches,
  undoBusyPaymentImportConfirmation,
  type BusyExportBatch,
  type BusyExportBatchLine,
  type BusyPaymentModule,
  type BusyPaymentMode,
} from '../../lib/api/accountsBusyPaymentExport'
import Portal from './Portal'

type Props = {
  open: boolean
  onClose: () => void
  module?: BusyPaymentModule
  mode: BusyPaymentMode
  canModify: boolean
  canAdmin: boolean
  flash: (msg: string, ok?: boolean) => void
}

function lineKey(l: Pick<BusyExportBatchLine, 'source_module' | 'source_line_id'>) {
  return `${l.source_module}:${l.source_line_id}`
}

export default function BusyExportHistoryModal({
  open,
  onClose,
  module,
  mode,
  canModify,
  canAdmin,
  flash,
}: Props) {
  const [batches, setBatches] = useState<BusyExportBatch[]>([])
  const [loading, setLoading] = useState(false)
  const [detail, setDetail] = useState<{ batch: BusyExportBatch; lines: BusyExportBatchLine[] } | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [undoLine, setUndoLine] = useState<BusyExportBatchLine | null>(null)
  const [undoReason, setUndoReason] = useState('')

  const load = useCallback(async () => {
    if (!open) return
    setLoading(true)
    try {
      const rows = await listBusyPaymentExportBatches({ module: module ?? undefined, mode, limit: 50 })
      setBatches(rows)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load export history', false)
    } finally {
      setLoading(false)
    }
  }, [open, module, mode])

  useEffect(() => {
    void load()
  }, [load])

  const pendingLines = useMemo(
    () => (detail?.lines ?? []).filter((l) => !l.confirmed_at),
    [detail],
  )

  const selectedLines = useMemo(() => {
    if (!detail) return []
    return detail.lines.filter((l) => selected.has(lineKey(l)))
  }, [detail, selected])

  const selectedAmount = useMemo(
    () => selectedLines.reduce((s, l) => s + Number(l.row_snapshot['Amount DR'] ?? 0), 0),
    [selectedLines],
  )

  async function openBatch(id: number) {
    try {
      const d = await getBusyPaymentExportBatch(id)
      setDetail(d)
      setSelected(new Set())
      setUndoLine(null)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load batch', false)
    }
  }

  function redownloadFrozen() {
    if (!detail) return
    const rows = [...detail.lines].sort((a, b) => a.sort_order - b.sort_order).map((l) => l.row_snapshot)
    const sheet = XLSX.utils.json_to_sheet(rows, { header: [...BUSY_PAYMENT_EXPORT_HEADERS] })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Payments')
    XLSX.writeFile(wb, `${detail.batch.batch_code}-redownload.xlsx`)
    flash('Re-downloaded frozen batch workbook (not a new export).', true)
  }

  function toggleAllPending(checked: boolean) {
    if (!detail) return
    if (!checked) {
      setSelected(new Set())
      return
    }
    setSelected(new Set(pendingLines.map(lineKey)))
  }

  function toggleLine(l: BusyExportBatchLine) {
    const k = lineKey(l)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  }

  async function confirmSelected(partial: boolean) {
    if (!detail || !canModify) return
  const targets = partial ? selectedLines : pendingLines
    if (targets.length === 0) {
      flash('No vouchers selected to confirm.', false)
      return
    }
    const msg = partial
      ? `Confirm ${targets.length} selected voucher(s) (₹${targets.reduce((s, l) => s + Number(l.row_snapshot['Amount DR'] ?? 0), 0).toFixed(2)}) as imported into BUSY?`
      : `Confirm all ${targets.length} pending voucher(s) in this batch as imported into BUSY?`
    if (!window.confirm(msg)) return
    setConfirming(true)
    try {
      const res = await confirmBusyPaymentImport(
        detail.batch.id,
        partial
          ? targets.map((l) => ({ source_module: l.source_module, source_line_id: l.source_line_id }))
          : undefined,
      )
      flash(`Confirmed ${res.confirmed_count ?? 0} voucher(s). Remaining lines stay pending.`, true)
      await openBatch(detail.batch.id)
      await load()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Confirm failed', false)
    } finally {
      setConfirming(false)
    }
  }

  async function submitUndo() {
    if (!undoLine || !canAdmin) return
    if (!undoReason.trim()) {
      flash('Correction reason is required.', false)
      return
    }
    if (!window.confirm(`Undo import confirmation for voucher ${undoLine.row_snapshot.voucher_no}?`)) return
    setConfirming(true)
    try {
      const res = await undoBusyPaymentImportConfirmation(
        undoLine.source_module,
        undoLine.source_line_id,
        undoReason.trim(),
      )
      const batches = (res.open_batches ?? []).map((b) => b.batch_code).join(', ') || 'none'
      flash(`Import confirmation undone. Affected batches: ${batches}`, true)
      setUndoLine(null)
      setUndoReason('')
      if (detail) await openBatch(detail.batch.id)
      await load()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Undo failed (admin only)', false)
    } finally {
      setConfirming(false)
    }
  }

  if (!open) return null

  return (
    <Portal>
      <div className="acct-modal-backdrop" role="dialog" aria-modal="true">
        <div className="acct-modal" style={{ maxWidth: 920, width: '96vw' }}>
          <h2 style={{ marginTop: 0 }}>BUSY export history</h2>
          <p className="cft__label">{module} · {mode.toUpperCase()}</p>
          {loading && <p>Loading…</p>}
          {!detail && (
            <table className="acct-table" style={{ fontSize: 13 }}>
              <thead>
                <tr>
                  <th>Batch</th>
                  <th>When</th>
                  <th>Scope</th>
                  <th>Count</th>
                  <th>Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td>{b.batch_code}</td>
                    <td>{new Date(b.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                    <td>{b.export_scope}</td>
                    <td>{b.voucher_count}</td>
                    <td>{b.total_amount}</td>
                    <td>
                      <button type="button" className="btn" onClick={() => void openBatch(b.id)}>View</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {detail && (
            <>
              <button type="button" className="btn" style={{ marginBottom: 8 }} onClick={() => setDetail(null)}>← Back</button>
              <div className="brx-settle-banner" style={{ marginBottom: 8 }}>
                <strong>{detail.batch.batch_code}</strong> · {detail.batch.voucher_count} vouchers · ₹{detail.batch.total_amount}
                {' · '}
                {detail.batch.export_scope === 'regular' ? 'Regular export' : 'Desk-period export'}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                <button type="button" className="btn" onClick={redownloadFrozen}>Re-download original batch</button>
                {canModify && pendingLines.length > 0 && (
                  <>
                    <button type="button" className="btn btn--primary" disabled={confirming} onClick={() => void confirmSelected(false)}>
                      Confirm all pending ({pendingLines.length})
                    </button>
                    <button type="button" className="btn btn--primary" disabled={confirming || selectedLines.length === 0} onClick={() => void confirmSelected(true)}>
                      Confirm selected ({selectedLines.length} · ₹{selectedAmount.toFixed(2)})
                    </button>
                  </>
                )}
              </div>
              <div style={{ maxHeight: 360, overflow: 'auto', marginBottom: 8 }}>
                <table className="acct-table" style={{ fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th>
                        <input
                          type="checkbox"
                          checked={pendingLines.length > 0 && pendingLines.every((l) => selected.has(lineKey(l)))}
                          onChange={(e) => toggleAllPending(e.target.checked)}
                          disabled={!canModify}
                          aria-label="Select all pending"
                        />
                      </th>
                      <th>Date</th>
                      <th>Voucher</th>
                      <th>Amount</th>
                      <th>Status</th>
                      <th>Re-export?</th>
                      {canAdmin && <th>Admin</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {[...detail.lines].sort((a, b) => a.sort_order - b.sort_order).map((l) => (
                      <tr key={lineKey(l)}>
                        <td>
                          {!l.confirmed_at && canModify && (
                            <input type="checkbox" checked={selected.has(lineKey(l))} onChange={() => toggleLine(l)} />
                          )}
                        </td>
                        <td>{String(l.row_snapshot['Invoice date'] ?? '').slice(0, 10)}</td>
                        <td>{l.row_snapshot.voucher_no}</td>
                        <td>{l.row_snapshot['Amount DR']}</td>
                        <td>{l.confirmed_at ? 'Confirmed' : 'Pending'}</td>
                        <td>{l.previously_exported ? 'Yes' : ''}</td>
                        {canAdmin && (
                          <td>
                            {l.confirmed_at && (
                              <button type="button" className="btn" onClick={() => { setUndoLine(l); setUndoReason('') }}>
                                Undo import
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {undoLine && canAdmin && (
                <div className="brx-settle-banner" style={{ marginBottom: 8 }}>
                  <p><strong>Undo import:</strong> {undoLine.row_snapshot.voucher_no} · batch {detail.batch.batch_code}</p>
                  <input
                    className="inp"
                    style={{ width: '100%', marginBottom: 8 }}
                    placeholder="Mandatory correction reason"
                    value={undoReason}
                    onChange={(e) => setUndoReason(e.target.value)}
                  />
                  <button type="button" className="btn btn--primary" disabled={confirming} onClick={() => void submitUndo()}>
                    Submit undo (admin)
                  </button>
                </div>
              )}
            </>
          )}
          <div style={{ marginTop: 12, textAlign: 'right' }}>
            <button type="button" className="btn" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </Portal>
  )
}