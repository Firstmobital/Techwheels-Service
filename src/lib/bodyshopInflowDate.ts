import type { RepairCard } from './api/bodyshopRepair'
import { asiaKolkataDateFromTimestamp } from './api/accounts'

/** Calendar date in Asia/Kolkata for an ISO timestamp or `YYYY-MM-DD`. */
export function bodyshopIstYmd(iso: string | null | undefined): string {
  if (!iso) return ''
  const s = String(iso).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  return asiaKolkataDateFromTimestamp(s) ?? ''
}

/** Tracker period filter — `received_at` (fallback `created_at`) in IST. */
export function repairCardPeriodInflowYmd(card: Pick<RepairCard, 'received_at' | 'created_at'>): string {
  return bodyshopIstYmd(card.received_at ?? card.created_at)
}

/** Shop intake day when accident reception is linked; else same as period inflow date. */
export function shopIntakeYmd(
  card: Pick<RepairCard, 'received_at' | 'created_at' | 'reception_entry_id'>,
  receptionIntakeAtById?: Record<number, string>,
): string {
  const rid = Number(card.reception_entry_id)
  if (Number.isFinite(rid) && rid > 0) {
    const intake = receptionIntakeAtById?.[rid]
    if (intake) return bodyshopIstYmd(intake)
  }
  return repairCardPeriodInflowYmd(card)
}

export function cardInReceivedDateRangeIst(
  card: Pick<RepairCard, 'received_at' | 'created_at'>,
  from?: string,
  to?: string,
): boolean {
  const fromDate = String(from ?? '').trim()
  const toDate = String(to ?? '').trim()
  if (!fromDate && !toDate) return true
  const received = repairCardPeriodInflowYmd(card)
  if (!received) return false
  if (fromDate && received < fromDate) return false
  if (toDate && received > toDate) return false
  return true
}