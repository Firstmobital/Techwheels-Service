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

  async function onPickFile(file: File) {
    setBusy(true)
    setPreview(null)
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
      setPreview(result)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not read ledger', false)
    } finally {
      setBusy(false)
    }
  }

  async function confirmApply() {
    if (!preview?.import_id) return
    if (preview.exact_count >= 50 && phrase.trim().toUpperCase() !== 'CONFIRM LEDGER') {
      flash(`Confirm ${preview.exact_count} exact matches with phrase CONFIRM LEDGER`, false)
      return
    }
    if (!window.confirm(`Authenticate ${preview.exact_count} exact voucher match(es) (${formatInr(preview.exact_amount)}) as verified imported in BUSY?`)) {
      return
    }
    setBusy(true)
    try {
      const res = await applyBusyLedgerImport(preview.import_id, phrase.trim() || undefined)
      flash(`Ledger reconcile applied to ${res.applied_count} voucher(s).`, true)
      setPreview(null)
      setPhrase('')
      onApplied()
      onClose()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Apply failed', false)
    } finally {
      setBusy(false)
    }
  }

  function close() {
    setPreview(null)
    setPhrase('')
    onClose()
  }

  return (
    <Portal>
      <div className="acct-modal-backdrop" role="dialog" aria-modal="true">
        <div className="acct-modal busy-ledger-modal" style={{ maxWidth: 640, width: '96vw' }}>
          <h2 style={{ marginTop: 0 }}>Import BUSY account ledger</h2>
          <p className="cft__label">
            Upload the ledger Excel exported from BUSY for <strong>{mode.toUpperCase()}</strong> (Cash at Sitapura, PhonePe Wallet, or SBI Card Swipe). Only RApp/JApp receipt lines are matched.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls"
            className="busy-ledger-modal__file"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void onPickFile(f)
              e.target.value = ''
            }}
          />
          {fileLabel && <p className="cft__label">File: {fileLabel}</p>}
          {busy && !preview && <p>Analysing ledger…</p>}
          {preview && (
            <div className="busy-ledger-modal__summary">
              <h3>Import summary</h3>
              <ul>
                <li><strong>Exact matches:</strong> {preview.exact_count.toLocaleString('en-IN')} · {formatInr(preview.exact_amount)}</li>
                <li><strong>Mismatches:</strong> {preview.mismatch_count.toLocaleString('en-IN')} (review under Exceptions)</li>
                <li><strong>Unmatched in ledger:</strong> {preview.unmatched_count.toLocaleString('en-IN')}</li>
                <li><strong>Skipped (duplicate / already confirmed):</strong> {preview.skipped_count.toLocaleString('en-IN')}</li>
              </ul>
              {preview.exact_count >= 50 && (
                <input
                  className="inp"
                  placeholder="Type CONFIRM LEDGER"
                  value={phrase}
                  onChange={(e) => setPhrase(e.target.value)}
                  aria-label="Bulk ledger confirmation phrase"
                />
              )}
              <div className="busy-ledger-modal__actions">
                <button type="button" className="btn btn--primary" disabled={busy || preview.exact_count === 0} onClick={() => void confirmApply()}>
                  Authenticate exact matches
                </button>
                <button type="button" className="btn" onClick={close} disabled={busy}>Cancel</button>
              </div>
            </div>
          )}
          {!preview && (
            <div className="busy-ledger-modal__actions">
              <button type="button" className="btn" onClick={close}>Close</button>
            </div>
          )}
        </div>
      </div>
    </Portal>
  )
}