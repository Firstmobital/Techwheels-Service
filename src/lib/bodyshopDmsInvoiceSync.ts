import { resolveBillingCaptureStatuses } from './bodyshopDoCapture'
import type { RepairCard } from './api/bodyshopRepair'
import {
  applyDmsInvoiceAndAlignPayer,
  flagBodyshopDmsInvoiceConflict,
  getBodyshopSettlement,
  mergeSettlementCard,
  type BodyshopSettlementHeader,
  type SettlementPayload,
  type SuggestedInvoice,
} from './api/bodyshopSettlement'
import { canAttachSuggestedDmsInvoice, compareInvoiceToDms } from './invoiceDmsMatch'

function normInv(value: string | null | undefined) {
  return String(value ?? '').trim().toUpperCase()
}

export function bodyshopInvoiceMatchesDms(
  header: BodyshopSettlementHeader | null,
  card: Pick<RepairCard, 'billed_amount'>,
  dms: SuggestedInvoice,
): boolean {
  if (!canAttachSuggestedDmsInvoice(dms)) return false
  const dmsNo = normInv(dms.invoice_number)
  const curNo = normInv(header?.invoice_number)
  if (dmsNo !== curNo) return false
  const curAmt = header?.invoice_amount ?? card.billed_amount
  return compareInvoiceToDms(curAmt, dms.total_invoice_amount).status === 'match'
}

function hasActiveSettlementLines(payload: SettlementPayload): boolean {
  return payload.lines.some((l) => !l.is_reversed && l.line_type !== 'reversal')
}

/** DO captured or any posted settlement line — never auto-overwrite invoice identity. */
export function bodyshopSettlementFinancialLock(
  payload: SettlementPayload,
  card: Pick<RepairCard, 'do_amount' | 'do_status'>,
): boolean {
  if (hasActiveSettlementLines(payload)) return true
  const doAmt = Number(payload.header?.do_amount ?? card.do_amount ?? 0)
  const doSt = String(payload.header?.do_status ?? card.do_status ?? '').trim().toLowerCase()
  return doAmt > 0 || doSt === 'received'
}

function invoiceIdentityEmpty(header: BodyshopSettlementHeader | null, card: Pick<RepairCard, 'billed_amount'>): boolean {
  const no = String(header?.invoice_number ?? '').trim()
  const amt = header?.invoice_amount ?? card.billed_amount
  return !no && (amt == null || !Number.isFinite(Number(amt)))
}

export type DmsInvoiceSyncResult = {
  applied: boolean
  conflictFlagged: boolean
  payload: SettlementPayload
  card: RepairCard
}

/** Fill empty billing from DMS when safe; flag needs_accounts_review on conflicts (matches DB reconcile). */
export async function trySyncBodyshopInvoiceFromDms(
  card: RepairCard,
  opts?: { existingPayload?: SettlementPayload },
): Promise<DmsInvoiceSyncResult> {
  const jc = String(card.job_card_no ?? '').trim()
  const payload = opts?.existingPayload ?? (await getBodyshopSettlement(card.id))
  const baseCard = mergeSettlementCard(card, payload)
  const base: DmsInvoiceSyncResult = {
    applied: false,
    conflictFlagged: false,
    payload,
    card: baseCard,
  }

  if (!jc) return base

  const inv = payload.suggested_invoice
  if (!canAttachSuggestedDmsInvoice(inv)) return base

  if (bodyshopInvoiceMatchesDms(payload.header, baseCard, inv)) return base

  const header = payload.header
  const lock = bodyshopSettlementFinancialLock(payload, baseCard)
  const invNo = String(header?.invoice_number ?? '').trim()
  const invAmt = header?.invoice_amount ?? baseCard.billed_amount
  const identityDrift =
    Boolean(invNo) && normInv(invNo) !== normInv(inv.invoice_number)
  const amountDrift =
    Boolean(invNo) &&
    invAmt != null &&
    compareInvoiceToDms(invAmt, inv.total_invoice_amount).status === 'differs'

  if (lock || identityDrift || amountDrift) {
    try {
      await flagBodyshopDmsInvoiceConflict(card.id)
      const refreshed = await getBodyshopSettlement(card.id)
      return {
        applied: false,
        conflictFlagged: true,
        payload: refreshed,
        card: mergeSettlementCard(card, refreshed),
      }
    } catch {
      return { ...base, conflictFlagged: true }
    }
  }

  if (!invoiceIdentityEmpty(header, baseCard)) return base

  const doAmtRaw = baseCard.do_amount ?? payload.header?.do_amount ?? null
  const doAmt = doAmtRaw == null ? null : Number(doAmtRaw)
  const statuses = resolveBillingCaptureStatuses({
    invoiceAmount: inv.total_invoice_amount,
    doAmount: Number.isFinite(doAmt as number) ? (doAmt as number) : null,
    partsEntryFallback: baseCard.parts_entry_status,
    doCaptureFallback: baseCard.do_status ?? payload.header?.do_status,
  })

  const { payload: nextPayload, card: nextCard } = await applyDmsInvoiceAndAlignPayer({
    card: baseCard,
    invoice: inv,
    partsEntryStatus: statuses.partsEntryStatus,
    doAmount: Number.isFinite(doAmt as number) ? (doAmt as number) : null,
    doStatus: statuses.doStatus,
  })

  return {
    applied: true,
    conflictFlagged: false,
    payload: nextPayload,
    card: nextCard,
  }
}