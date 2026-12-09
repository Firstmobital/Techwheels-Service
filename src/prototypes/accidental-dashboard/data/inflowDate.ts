import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import { listRepairCardsByReceptionEntryIds } from '../../../lib/api/bodyshopRepair'
import { getReceptionEntriesByIds, listAccidentReceptionEntriesByDateRange } from '../../../lib/api/reception'
import { istYmd, todayIstYmd } from './timeUtils'
import { effectiveDashboardDateRange } from './dashboardFilters'
import type { DashboardFilters } from '../types'

/** Accident intake day — matches Bodyshop Repair when reception is linked (DMS invoice date can be older). */
export function inflowYmdForCard(
  card: Pick<RepairCard, 'received_at' | 'created_at' | 'reception_entry_id'>,
  receptionIntakeAtById?: Record<number, string>,
): string {
  const rid = Number(card.reception_entry_id)
  if (Number.isFinite(rid) && rid > 0) {
    const intake = receptionIntakeAtById?.[rid]
    if (intake) return istYmd(intake)
  }
  return istYmd(card.received_at ?? card.created_at)
}

export function cardInDashboardInflowRange(
  card: Pick<RepairCard, 'received_at' | 'created_at' | 'reception_entry_id'>,
  from: string | undefined,
  to: string | undefined,
  receptionIntakeAtById?: Record<number, string>,
): boolean {
  const fromDate = String(from ?? '').trim()
  const toDate = String(to ?? '').trim()
  if (!fromDate && !toDate) return true
  const ymd = inflowYmdForCard(card, receptionIntakeAtById)
  if (!ymd) return false
  if (fromDate && ymd < fromDate) return false
  if (toDate && ymd > toDate) return false
  return true
}

function mergeRepairCardsById(lists: RepairCard[][]): RepairCard[] {
  const byId = new Map<number, RepairCard>()
  for (const list of lists) {
    for (const card of list) {
      if (Number.isFinite(card.id)) byId.set(card.id, card)
    }
  }
  return [...byId.values()]
}

/** Pull cards visible on the tracker via accident reception in period but stale DMS received_at. */
export async function supplementDashboardCardsFromAccidents(
  f: DashboardFilters,
  periodCards: RepairCard[],
): Promise<{ periodCards: RepairCard[]; receptionIntakeAtById: Record<number, string> }> {
  const receptionIntakeAtById: Record<number, string> = {}
  const { from, to } = effectiveDashboardDateRange(f.dateRange)
  const rangeFrom = from || '2000-01-01'
  const rangeTo = to || todayIstYmd()

  if (from || to) {
    const accidentRes = await listAccidentReceptionEntriesByDateRange(
      { from: rangeFrom, to: rangeTo },
      { allTimeWhenEmpty: false },
    )
    for (const row of accidentRes.data ?? []) {
      const id = Number(row.id)
      if (Number.isFinite(id) && id > 0 && row.created_at) {
        receptionIntakeAtById[id] = String(row.created_at)
      }
    }

    const knownReception = new Set(
      periodCards.map((c) => Number(c.reception_entry_id)).filter((id) => Number.isFinite(id) && id > 0),
    )
    const missingReceptionIds = Object.keys(receptionIntakeAtById)
      .map(Number)
      .filter((id) => !knownReception.has(id))

    if (missingReceptionIds.length > 0) {
      const extra = await listRepairCardsByReceptionEntryIds(missingReceptionIds)
      periodCards = mergeRepairCardsById([periodCards, extra])
    }
  }

  const needIds = Array.from(
    new Set(
      periodCards
        .map((c) => Number(c.reception_entry_id))
        .filter((id) => Number.isFinite(id) && id > 0 && !receptionIntakeAtById[id]),
    ),
  )
  if (needIds.length > 0) {
    const filled = await fetchReceptionCreatedAtByIds(needIds)
    Object.assign(receptionIntakeAtById, filled)
  }

  return { periodCards, receptionIntakeAtById }
}

async function fetchReceptionCreatedAtByIds(ids: number[]): Promise<Record<number, string>> {
  const out: Record<number, string> = {}
  const chunk = 200
  for (let i = 0; i < ids.length; i += chunk) {
    const slice = ids.slice(i, i + chunk)
    const res = await getReceptionEntriesByIds(slice)
    if (res.error) throw new Error(res.error)
    for (const row of res.data ?? []) {
      const id = Number(row.id)
      if (Number.isFinite(id) && id > 0 && row.created_at) out[id] = String(row.created_at)
    }
  }
  return out
}