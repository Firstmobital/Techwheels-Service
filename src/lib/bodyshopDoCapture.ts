/**
 * Billing auto-status helpers (stage 15 invoice / stage 16 DO capture).
 * Authoritative write path: upsert_bodyshop_settlement_header (DB).
 */

/** Stage 15: invoice amount present and ≥ 0 → parts_entry_status = billed. */
export function partsEntryStatusForInvoiceAmount(
  invoiceAmount: number | null | undefined,
  fallbackStatus: string | null | undefined = 'pending',
): 'pending' | 'entered' | 'billed' {
  const n = invoiceAmount == null ? NaN : Number(invoiceAmount)
  if (Number.isFinite(n) && n >= 0) return 'billed'
  const v = String(fallbackStatus ?? 'pending').trim().toLowerCase()
  if (v === 'entered' || v === 'billed' || v === 'pending') return v
  return 'pending'
}

export function syncPartsEntryStatusFromAmountInput(
  amountText: string,
  currentStatus: string,
): 'pending' | 'entered' | 'billed' {
  const trimmed = amountText.trim()
  if (trimmed === '') return partsEntryStatusForInvoiceAmount(null, currentStatus)
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return partsEntryStatusForInvoiceAmount(null, currentStatus)
  return partsEntryStatusForInvoiceAmount(n, currentStatus)
}

/** Stage 16: DO amount ≥ 0 → do_status = received. */
export function doCaptureStatusForAmount(
  doAmount: number | null | undefined,
  fallbackStatus: string | null | undefined = 'pending',
): string {
  const n = doAmount == null ? NaN : Number(doAmount)
  if (Number.isFinite(n) && n >= 0) return 'received'
  const v = String(fallbackStatus ?? 'pending').trim().toLowerCase()
  return v || 'pending'
}

export function syncDoCaptureStatusFromAmountInput(
  amountText: string,
  currentStatus: string,
): string {
  const trimmed = amountText.trim()
  if (trimmed === '') return currentStatus
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return currentStatus
  return doCaptureStatusForAmount(n, currentStatus)
}

/** Values sent on Billing save / DMS attach (UI does not expose status dropdowns). */
export function resolveBillingCaptureStatuses(input: {
  invoiceAmount: number | null
  doAmount: number | null
  partsEntryFallback?: string | null
  doCaptureFallback?: string | null
}): { partsEntryStatus: 'pending' | 'entered' | 'billed'; doStatus: string } {
  return {
    partsEntryStatus: partsEntryStatusForInvoiceAmount(
      input.invoiceAmount,
      input.partsEntryFallback,
    ),
    doStatus: doCaptureStatusForAmount(input.doAmount, input.doCaptureFallback),
  }
}