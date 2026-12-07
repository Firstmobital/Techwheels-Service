import type { RepairCard } from './api/bodyshopRepair'
import {
  getBodyshopSettlement,
  mergeSettlementCard,
  reconcileBodyshopInvoiceFromDmsForCard,
  type SettlementPayload,
} from './api/bodyshopSettlement'

export type DmsInvoiceSyncResult = {
  applied: boolean
  conflictFlagged: boolean
  payload: SettlementPayload
  card: RepairCard
}

/** DB-authoritative DMS invoice sync (fill / replace cancelled / revise amount; flag conflicts). */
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

  const result = await reconcileBodyshopInvoiceFromDmsForCard(card.id)
  const refreshed = await getBodyshopSettlement(card.id)
  const merged = mergeSettlementCard(card, refreshed)
  const mutated =
  result.applied + result.replaced + result.revised_amount > 0
  return {
    applied: mutated,
    conflictFlagged: result.flagged > 0,
    payload: refreshed,
    card: merged,
  }
}

export {
  bodyshopInvoiceMatchesDms,
  bodyshopSettlementFinancialLock,
} from './bodyshopDmsInvoiceSyncRules'