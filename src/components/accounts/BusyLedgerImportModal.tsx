import { useRef, useState } from 'react'
import Portal from './Portal'
import { parseBusyAccountLedgerWorkbook, sha256Hex } from '../../lib/busy/accountLedgerParse'
import {
  applyBusyLedgerImport,
  previewBusyLedgerImport,
  type BusyLedgerImportPreview,
  type BusyPaymentMode,
} from '../../lib/api/accountsBusyPaymentExport'

type Props = {
  open: boolean
  onClose: () => void
  mode: BusyPaymentMode
  flash: (msg: string, ok?: boolean) => void
  onApplied: () => void
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount)
}

export default function BusyLedgerImportModal({ open, onClose, mode, flash, onApplied }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<BusyLedgerImportPreview | null>(null)
  const [phrase, setPhrase] = useState('')
  const [fileLabel, setFileLabel] = useState('')

  if (!open) return null

  async function runApply(importId: number, exactCount: number, phraseValue: string) {
    const res = await applyBusyLedgerImport(importId, phraseValue.trim() || undefined)
    flash(`Reconciled ${res.applied_count} voucher(s) (${exactCount} exact match${exactCount === 1 ? '' : 'es'} in ledger).`, true)
    setPreview(null)
    setPhrase('')
    setFileLabel('')
    onApplied()
    onClose()
  }

  async function onPickFile(file: File) {
    setBusy(true)
    setPreview(null)
    setPhrase('')
    setFileLabel(file.name)
    try {
      const buffer = await file.arrayBuffer()
      const parsed = parseBusyAccountLedgerWorkbook(buffer, mode)
      const hash = await sha256Hex(buffer)
      const result = await previewBusyLedgerImport({
        mode,
        fileSha256: hash,
        fileName: file.name,
        ledgerAccountLabel: parsed.accountLabel,
        rows: parsed.rows,
      })

      if (result.exact_count === 0) {
        setPreview(result)
        flash('No new exact matches to reconcile. Review exceptions if needed.', false)
        return
      }

      if (result.exact_count < 50) {
        await runApply(result.import_id, result.exact_count, '')
        return
      }

      setPreview(result)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not read ledger', false)
    } finally {
      setBusy(false)
    }
  }

  async function submitLargeBatch() {
    if (!preview?.import_id) return
    if (phrase.trim().toUpperCase() !== 'CONFIRM LEDGER') {
      flash('Type CONFIRM LEDGER to reconcile this ledger (50+ exact matches).', false)
      return
    }
    setBusy(true)
    try {
      await runApply(preview.import_id, preview.exact_count, phrase)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Reconcile failed', false)
    } finally {
      setBusy(false)
    }
  }

  function close() {
    if (busy) return
    setPreview(null)
    setPhrase('')
    setFileLabel('')
    onClose()
  }

  const needsPhrase = preview != null && preview.exact_count >= 50

  return (
    <Portal>
      <div
        className="modal-back"
        role="presentation"
        onClick={close}
      >
        <div
          className="modal modal--md busy-ledger-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="busy-ledger-import-title"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="modal__head">
            <h3 id="busy-ledger-import-title">Import BUSY ledger</h3>
            <button type="button" className="modal__x" onClick={close} aria-label="Close" disabled={busy}>
              ×
            </button>
          </div>
          <div className="modal__body">
            <p className="cft__label">
              Upload the account ledger Excel from BUSY for <strong>{mode.toUpperCase()}</strong>. Exact matches
              reconcile automatically.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls"
              className="busy-ledger-modal__file-input"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void onPickFile(f)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {busy ? 'Processing ledger…' : 'Choose ledger Excel file'}
            </button>
            {fileLabel && <p className="cft__label">File: {fileLabel}</p>}
            {preview && (
              <div className="busy-ledger-modal__summary">
                <ul>
                  <li>
                    <strong>Exact matches:</strong> {preview.exact_count.toLocaleString('en-IN')} ·{' '}
                    {formatInr(preview.exact_amount)}
                  </li>
                  <li><strong>Mismatches:</strong> {preview.mismatch_count.toLocaleString('en-IN')}</li>
                  <li><strong>Unmatched in ledger:</strong> {preview.unmatched_count.toLocaleString('en-IN')}</li>
                  <li>
                    <strong>Skipped (already reconciled / duplicate):</strong>{' '}
                    {preview.skipped_count.toLocaleString('en-IN')}
                  </li>
                </ul>
                {needsPhrase && (
                  <>
                    <p className="cft__label">Large ledger: type CONFIRM LEDGER to finish reconciliation.</p>
                    <input
                      className="inp"
                      placeholder="CONFIRM LEDGER"
                      value={phrase}
                      onChange={(e) => setPhrase(e.target.value)}
                      aria-label="Bulk ledger confirmation phrase"
                    />
                  </>
                )}
              </div>
            )}
          </div>
          <div className="modal__foot">
            {needsPhrase ? (
              <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void submitLargeBatch()}>
                Reconcile ledger
              </button>
            ) : null}
            <button type="button" className="btn" onClick={close} disabled={busy}>
              Close
            </button>
          </div>
        </div>
      </div>
    </Portal>
  )
}