import { listRepairCards, listRepairCardsByIds, type RepairCard } from '../../../lib/api/bodyshopRepair'
import { listDoRecoveryRowsForRepairCardIds } from '../../../lib/api/bodyshopRecovery'
import { fetchActiveAssignmentsForReport } from '../../../lib/bodyshopTrackerStatusReport'
import { supabase } from '../../../lib/supabase'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { emptyDataset } from './datasetTypes'
import {
  createDefaultDashboardFilters,
  dashboardLiveSnapshotFilters,
  effectiveDashboardDateRange,
  isDashboardPeriodAll,
} from './dashboardFilters'
import { mapRepairCardsToDataset } from './mapRepairCards'
import { dashboard360Period } from './dashboardFilters'
import { emptyExtras, loadDashboard360Extras } from '../../../lib/api/bodyshopDashboard360'
import { cardLikelyOnFloorOps } from './floorOpsMetrics'
import { passesDashboardCardFilters } from './trackerStageQueues'

export type DashboardLoadPhase = 'repair-cards' | 'assignments' | 'recovery' | 'extras' | 'done'

export type DashboardLoadProgress = {
  phase: DashboardLoadPhase
  detail: string
}

function attachRecoveryInvoices(ds: AccidentalDashboardDataset): void {
  for (const row of ds.recoveryRows) {
    const vid = `RC-${row.repair_card_id}`
    const visit = ds.visits.find((v) => v.visitId === vid)
    if (visit && row.invoice_number) visit.invoiceNumber = row.invoice_number
  }
}

/**
 * Business rule (dashboard only): a car with a bill number counts as delivered on its bill date.
 * Delivery is rarely marked in the app, so the invoice is the reliable delivery signal.
 */
async function fetchBilledCardDates(): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const chunk = 1000
  for (let offset = 0; ; offset += chunk) {
    const { data, error } = await supabase
      .from('bodyshop_settlements')
      .select('repair_card_id,invoice_number,invoice_date')
      .not('invoice_number', 'is', null)
      .order('repair_card_id')
      .range(offset, offset + chunk - 1)
    if (error) throw new Error(error.message)
    for (const r of data ?? []) {
      const id = Number(r.repair_card_id)
      if (!Number.isFinite(id) || !String(r.invoice_number ?? '').trim()) continue
      const d = String(r.invoice_date ?? '').slice(0, 10)
      const prev = out.get(id)
      if (!prev || (d && d < prev)) out.set(id, d)
    }
    if (!data || data.length < chunk) break
  }
  return out
}

function applyBilledAsDelivered(cards: RepairCard[], billed: Map<number, string>): RepairCard[] {
  return cards.map((c) => {
    if (c.overall_status === 'cancelled' || !billed.has(c.id)) return c
    const d = billed.get(c.id)
    const deliveredAt = c.delivered_at ?? (d ? `${d}T18:00:00+05:30` : c.updated_at)
    return { ...c, overall_status: 'delivered', delivered_at: deliveredAt }
  })
}

/** Full active/historical card set — toolbar filters apply client-side only (WIP/O/s stay on All). */
async function fetchCardsForDashboard(_f: DashboardFilters): Promise<RepairCard[]> {
  const [cards, billed] = await Promise.all([listRepairCards({}), fetchBilledCardDates().catch(() => new Map<number, string>())])
  return applyBilledAsDelivered(cards, billed)
}

/** Extra active cards for WIP – Floor Wise only (outside tracker period). */
async function fetchFloorOpsSupplement(f: DashboardFilters, periodCards: RepairCard[]): Promise<RepairCard[]> {
  if (isDashboardPeriodAll(f.dateRange)) return []
  const periodIds = new Set(periodCards.map((c) => c.id))
  const activeOnFloor = await listRepairCards({
    branch: f.branch !== 'all' ? f.branch : undefined,
    status: 'active',
  })
  const extra: RepairCard[] = []
  for (const card of activeOnFloor) {
    if (periodIds.has(card.id)) continue
    if (!passesDashboardCardFilters(card, f)) continue
    if (!cardLikelyOnFloorOps(card)) continue
    extra.push(card)
  }
  return extra
}

/**
 * Footer billing/insurance needs settlements beyond tracker receive-date scope:
 * invoices dated in the period, and any open insurance/customer balance.
 */
async function fetchSettlementScopeRepairCardIds(
  periodCardIds: number[],
  f: DashboardFilters,
): Promise<number[]> {
  const ids = new Set(periodCardIds)
  const { from, to } = effectiveDashboardDateRange(f.dateRange)
  const chunkSize = 1000

  const mergeIds = (rows: { repair_card_id?: unknown }[] | null) => {
    for (const row of rows ?? []) {
      const id = Number(row.repair_card_id)
      if (Number.isFinite(id) && id > 0) ids.add(id)
    }
  }

  if (from || to) {
    for (let offset = 0; ; offset += chunkSize) {
      let q = supabase.from('bodyshop_settlements').select('repair_card_id').not('invoice_date', 'is', null)
      if (from) q = q.gte('invoice_date', from)
      if (to) q = q.lte('invoice_date', to)
      const { data, error } = await q.range(offset, offset + chunkSize - 1)
      if (error) throw new Error(error.message)
      mergeIds(data)
      if (!data || data.length < chunkSize) break
    }
  }

  for (let offset = 0; ; offset += chunkSize) {
    const { data, error } = await supabase
      .from('bodyshop_settlements')
      .select('repair_card_id')
      .or('insurance_due_amount.gt.0,customer_remaining_amount.gt.0')
      .range(offset, offset + chunkSize - 1)
    if (error) throw new Error(error.message)
    mergeIds(data)
    if (!data || data.length < chunkSize) break
  }

  return Array.from(ids)
}

async function fetchRecoveryRows(
  f: DashboardFilters,
  periodCards: RepairCard[],
  cardsById: Map<number, RepairCard>,
): Promise<{ recoveryRows: AccidentalDashboardDataset['recoveryRows']; settlementSupplementCards: RepairCard[] }> {
  const settlementScopeIds = await fetchSettlementScopeRepairCardIds(
    periodCards.map((c) => c.id),
    f,
  )
  const supplementIds = settlementScopeIds.filter((id) => !cardsById.has(id))
  const settlementSupplementCards = supplementIds.length > 0
    ? applyBilledAsDelivered(await listRepairCardsByIds(supplementIds), await fetchBilledCardDates().catch(() => new Map<number, string>()))
    : []
  const settlementCardsById = new Map(cardsById)
  for (const card of settlementSupplementCards) settlementCardsById.set(card.id, card)

  const recoveryRows = await listDoRecoveryRowsForRepairCardIds(settlementScopeIds, settlementCardsById)
  return { recoveryRows, settlementSupplementCards }
}

export type ProgressiveLoadOptions = {
  filters?: DashboardFilters
  onProgress?: (progress: DashboardLoadProgress) => void
  onPartial?: (dataset: AccidentalDashboardDataset) => void
  isCancelled?: () => boolean
}

export async function loadAccidentalDashboardDataset(opts: ProgressiveLoadOptions = {}): Promise<AccidentalDashboardDataset> {
  const filters = opts.filters ?? createDefaultDashboardFilters()
  const progress = (phase: DashboardLoadPhase, detail: string) => {
    if (opts.isCancelled?.()) return
    opts.onProgress?.({ phase, detail })
  }

  try {
    progress('repair-cards', 'Loading repair cards…')
    const periodCards = await fetchCardsForDashboard(filters)
    if (opts.isCancelled?.()) return emptyDataset()

    const floorOpsSupplement = await fetchFloorOpsSupplement(filters, periodCards)
    const floorOpsCards = floorOpsSupplement.length > 0 ? [...periodCards, ...floorOpsSupplement] : periodCards

    const cardsById = new Map(periodCards.map((c) => [c.id, c]))
    progress('assignments', `Syncing floor data for ${periodCards.length} cards…`)

    const assignmentMapsPromise = fetchActiveAssignmentsForReport(periodCards)
    const floorOpsAssignmentsPromise =
      floorOpsSupplement.length > 0
        ? fetchActiveAssignmentsForReport(floorOpsCards)
        : assignmentMapsPromise

    const [assignmentMaps, floorOpsAssignmentMaps] = await Promise.all([
      assignmentMapsPromise,
      floorOpsAssignmentsPromise,
    ])
    if (opts.isCancelled?.()) return emptyDataset()

    const mapped = mapRepairCardsToDataset(periodCards, assignmentMaps, {})
    let { visits, activities } = mapped
    if (floorOpsSupplement.length > 0) {
      const supplementMapped = mapRepairCardsToDataset(floorOpsSupplement, floorOpsAssignmentMaps, {})
      visits = [...visits, ...supplementMapped.visits]
      activities = [...activities, ...supplementMapped.activities]
    }

    const partial: AccidentalDashboardDataset = {
      visits,
      activities,
      repairCards: periodCards,
      assignmentMaps,
      floorOpsRepairCards: floorOpsCards,
      floorOpsAssignmentMaps,
      pendingByCard: {},
      recoveryRows: [],
      settlementBalancesLoaded: false,
      settlementSupplementCards: [],
      extras: emptyExtras(),
      loadedAt: new Date(),
    }
    opts.onPartial?.(partial)

    const period = dashboard360Period(filters)
    const extrasPromise = loadDashboard360Extras({ from: period.extrasFrom, to: period.to, reportingDate: filters.reportingDate })

    progress('recovery', 'Loading billing & insurance balances…')

    const fetched = await fetchRecoveryRows(dashboardLiveSnapshotFilters(filters), periodCards, cardsById)
    const { recoveryRows, settlementSupplementCards } = fetched
    if (opts.isCancelled?.()) return emptyDataset()

    progress('recovery', `${recoveryRows.length} settlement rows in scope`)

    progress('extras', 'Loading parts, attendance & targets…')
    const extras = await extrasPromise
    if (opts.isCancelled?.()) return emptyDataset()

    const done: AccidentalDashboardDataset = {
      ...partial,
      extras,
      settlementSupplementCards,
      recoveryRows,
      settlementBalancesLoaded: true,
      loadedAt: new Date(),
    }
    attachRecoveryInvoices(done)

    progress('done', 'Dashboard live')
    opts.onPartial?.(done)
    return done
  } catch (e) {
    console.error('Accidental dashboard load failed', e)
    throw e
  }
}

export async function safeLoadAccidentalDashboardDataset(opts?: ProgressiveLoadOptions): Promise<AccidentalDashboardDataset> {
  try {
    return await loadAccidentalDashboardDataset(opts)
  } catch {
    return emptyDataset()
  }
}