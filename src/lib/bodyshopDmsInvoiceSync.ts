import { resolveBillingCaptureStatuses } from './bodyshopDoCapture'
import type { RepairCard } from './api/bodyshopRepair'
import {
  applyDmsInvoiceAndAlignPayer,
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

/** Attach or refresh settlement + billed amount from the live DMS row for this card's job card no. */
export async function trySyncBodyshopInvoiceFromDms(
  card: RepairCard,
  opts?: {
    existingPayload?: SettlementPayload
    /** When true, skip if settlement lines exist (unless invoice no clearly belongs to another DMS jc). */
    allowWhenPostedLines?: boolean
  },
): Promise<{ applied: boolean; payload: SettlementPayload; card: RepairCard }> {
  const jc = String(card.job_card_no ?? '').trim()
  const payload = opts?.existingPayload ?? (await getBodyshopSettlement(card.id))
  const baseCard = mergeSettlementCard(card, payload)

  if (!jc) {
    return { applied: false, payload, card: baseCard }
  }

  const inv = payload.suggested_invoice
  if (!canAttachSuggestedDmsInvoice(inv)) {
    return { applied: false, payload, card: baseCard }
  }

  if (bodyshopInvoiceMatchesDms(payload.header, baseCard, inv)) {
    return { applied: false, payload, card: baseCard }
  }

  const invoiceNoDrift =
    Boolean(payload.header?.invoice_number?.trim()) &&
    Boolean(inv.invoice_number?.trim()) &&
    normInv(payload.header?.invoice_number) !== normInv(inv.invoice_number)

  if (hasActiveSettlementLines(payload) && !opts?.allowWhenPostedLines && !invoiceNoDrift) {
    return { applied: false, payload, card: baseCard }
  }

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

  return { applied: true, payload: nextPayload, card: nextCard }
}