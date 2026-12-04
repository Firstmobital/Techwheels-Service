import { listRepairCards, listRepairCardsByIds, type RepairCard } from '../../../lib/api/bodyshopRepair'
import { listBodyshopDoRecovery, listDoRecoveryRowsForRepairCardIds } from '../../../lib/api/bodyshopRecovery'
import { fetchActiveAssignmentsForReport } from '../../../lib/bodyshopTrackerStatusReport'
import { supabase } from '../../../lib/supabase'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { emptyDataset } from './datasetTypes'
import {
  createDefaultDashboardFilters,
  effectiveDashboardDateRange,
  isDashboardPeriodAll,
} from './dashboardFilters'
import { mapRepairCardsToDataset } from './mapRepairCards'
import { cardLikelyOnFloorOps } from './floorOpsMetrics'
import { passesDashboardCardFilters } from './trackerStageQueues'
import { recoveryRowPassesFilters } from './visitQuery'

export type DashboardLoadPhase = 'repair-cards' | 'assignments' | 'recovery' | 'done'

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

/** Same `listRepairCards` scope as Bodyshop Repair toolbar (period + branch + status). */
async function fetchCardsForDashboard(f: DashboardFilters): Promise<RepairCard[]> {
  const { from, to } = effectiveDashboardDateRange(f.dateRange)
  return listRepairCards({
    from: from || undefined,
    to: to || undefined,
    branch: f.branch !== 'all' ? f.branch : undefined,
    status: f.status !== 'all' ? f.status : undefined,
  })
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
  partial: AccidentalDashboardDataset,
  periodCards: RepairCard[],
  cardsById: Map<number, RepairCard>,
): Promise<{ recoveryRows: AccidentalDashboardDataset['recoveryRows']; settlementSupplementCards: RepairCard[] }> {
  if (isDashboardPeriodAll(f.dateRange)) {
    const allRows = await listBodyshopDoRecovery()
    const recoveryRows = allRows.filter((r) => recoveryRowPassesFilters(r, f, partial))
    return { recoveryRows, settlementSupplementCards: [] }
  }

  const settlementScopeIds = await fetchSettlementScopeRepairCardIds(
    periodCards.map((c) => c.id),
    f,
  )
  const supplementIds = settlementScopeIds.filter((id) => !cardsById.has(id))
  const settlementSupplementCards = supplementIds.length > 0 ? await listRepairCardsByIds(supplementIds) : []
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

    const recoveryWarmPromise = isDashboardPeriodAll(filters.dateRange)
      ? listBodyshopDoRecovery()
      : Promise.resolve(null)

    const [assignmentMaps, floorOpsAssignmentMaps, recoveryWarm] = await Promise.all([
      assignmentMapsPromise,
      floorOpsAssignmentsPromise,
      recoveryWarmPromise,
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
      loadedAt: new Date(),
    }
    opts.onPartial?.(partial)

    progress('recovery', 'Loading billing & insurance balances…')

    let recoveryRows: AccidentalDashboardDataset['recoveryRows']
    let settlementSupplementCards: RepairCard[]
    if (recoveryWarm) {
      recoveryRows = recoveryWarm.filter((r) => recoveryRowPassesFilters(r, filters, partial))
      settlementSupplementCards = []
    } else {
      const fetched = await fetchRecoveryRows(filters, partial, periodCards, cardsById)
      recoveryRows = fetched.recoveryRows
      settlementSupplementCards = fetched.settlementSupplementCards
    }
    if (opts.isCancelled?.()) return emptyDataset()

    progress('recovery', `${recoveryRows.length} settlement rows in scope`)

    const done: AccidentalDashboardDataset = {
      ...partial,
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