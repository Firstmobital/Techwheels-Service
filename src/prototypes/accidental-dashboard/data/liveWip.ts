import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import { isBillingStage15DoneForQueues, isBillingStage16Done } from '../../../lib/bodyshopBillingStage'
import type { Visit } from '../types'

/**
 * Live WIP (all panels + KPI): filtered active cards whose **billing is not complete**
 * (tracker `isBillingStage15DoneForQueues`). No “on floor only” gate.
 */
export function isBillingIncompleteLiveWipCard(
  card: Pick<
    RepairCard,
    | 'overall_status'
    | 'parts_entry_status'
    | 'billed_amount'
    | 'pre_billing_stages_waived_at'
    | 'do_status'
    | 'do_amount'
  >,
): boolean {
  const status = String(card.overall_status ?? 'active').trim().toLowerCase()
  if (status === 'delivered' || status === 'cancelled' || status === 'closed') return false
  if (isBillingStage16Done(card)) return false
  if (isBillingStage15DoneForQueues(card)) return false
  return true
}

export function isLiveWipVisit(v: Visit): boolean {
  return v.liveWip
}