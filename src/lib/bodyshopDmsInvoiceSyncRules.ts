import type { RepairCard } from './api/bodyshopRepair'
import {
  canAttachSuggestedDmsInvoice,
  compareInvoiceToDms,
  type AttachableSuggestedDmsInvoice,
} from './invoiceDmsMatch'
import type { BodyshopSettlementHeader, SettlementPayload } from './api/bodyshopSettlement'

function normInv(value: string | null | undefined) {
  return String(value ?? '').trim().toUpperCase()
}

export function bodyshopInvoiceMatchesDms(
  header: BodyshopSettlementHeader | null,
  card: Pick<RepairCard, 'billed_amount'>,
  dms: AttachableSuggestedDmsInvoice,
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

/** DO captured or any posted settlement line — never auto-overwrite invoice identity (mirrors DB lock). */
export function bodyshopSettlementFinancialLock(
  payload: SettlementPayload,
  card: Pick<RepairCard, 'do_amount' | 'do_status'>,
): boolean {
  if (hasActiveSettlementLines(payload)) return true
  const doAmt = Number(payload.header?.do_amount ?? card.do_amount ?? 0)
  const doSt = String(payload.header?.do_status ?? card.do_status ?? '').trim().toLowerCase()
  return doAmt > 0 || doSt === 'received'
}