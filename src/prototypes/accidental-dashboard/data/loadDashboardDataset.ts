import { listRepairCards, listRepairCardsByIds, type RepairCard } from '../../../lib/api/bodyshopRepair'
import { listDoRecoveryRowsForRepairCardIds } from '../../../lib/api/bodyshopRecovery'
import type { AssignmentWorkRow } from '../../../lib/api/bodyshopDashboard360'
import { fetchDashboardAssignmentBundle } from '../../../lib/bodyshopTrackerStatusReport'
import type { fetchActiveAssignmentsForReport } from '../../../lib/bodyshopTrackerStatusReport'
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
import { supplementDashboardCardsFromAccidents } from './inflowDate'
import { passesDashboardCardFilters } from './trackerStageQueues'

export type DashboardLoadPhase = 'repair-cards' | 'assignments' | 'recovery' | 'extras' | 'done'

export type DashboardLoadProgress = {
  phase: DashboardLoadPhase
  detail: string
}

const BILLED_ID_CHUNK = 300
const SETTLEMENT_ID_CHUNK = 1000

function addDaysYmd(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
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

function attachRecoveryInvoices(ds: AccidentalDashboardDataset): void {
  for (const row of ds.recoveryRows) {
    const vid = `RC-${row.repair_card_id}`
    const visit = ds.visits.find((v) => v.visitId === vid)
    if (visit && row.invoice_number) visit.invoiceNumber = row.invoice_number
  }
}

/** Billed map for known cards only — avoids scanning the entire settlements table on every load. */
async function fetchBilledCardDatesForIds(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const unique = Array.from(new Set(ids.filter((id) => Number.isFinite(id) && id > 0)))
  if (unique.length === 0) return out

  for (let i = 0; i < unique.length; i += BILLED_ID_CHUNK) {
    const slice = unique.slice(i, i + BILLED_ID_CHUNK)
    const { data, error } = await supabase
      .from('bodyshop_settlements')
      .select('repair_card_id,invoice_number,invoice_date')
      .in('repair_card_id', slice)
      .not('invoice_number', 'is', null)
    if (error) throw new Error(error.message)
    for (const r of data ?? []) {
      const id = Number(r.repair_card_id)
      if (!Number.isFinite(id) || !String(r.invoice_number ?? '').trim()) continue
      const d = String(r.invoice_date ?? '').slice(0, 10)
      const prev = out.get(id)
      if (!prev || (d && d < prev)) out.set(id, d)
    }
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

type FetchCardsResult = {
  periodCards: RepairCard[]
  /** Active catalog reused for floor-ops supplement (no second listRepairCards). */
  activeCatalog: RepairCard[]
  billedDates: Map<number, string>
}

type FetchCardsHooks = {
  onActiveWarm?: (cards: RepairCard[]) => void | Promise<void>
}

/**
 * Tracker-aligned scope: period filters apply on received_at at the database.
 * Period = All: paint Live WIP from active cards first, then merge closed history.
 */
async function fetchCardsForDashboard(
  f: DashboardFilters,
  progress?: (detail: string) => void,
  hooks?: FetchCardsHooks,
): Promise<FetchCardsResult> {
  const { from, to } = effectiveDashboardDateRange(f.dateRange)
  const branch = f.branch !== 'all' ? f.branch : undefined

  if (isDashboardPeriodAll(f.dateRange)) {
    const activeRaw = await listRepairCards({ status: 'active', branch })
    const billedActive = await fetchBilledCardDatesForIds(activeRaw.map((c) => c.id))
    const active = applyBilledAsDelivered(activeRaw, billedActive)
    await hooks?.onActiveWarm?.(active)
    progress?.(`${active.length} active vehicles · loading closed jobs…`)
    const [deliveredRaw, cancelledRaw] = await Promise.all([
      listRepairCards({ status: 'delivered', branch }),
      listRepairCards({ status: 'cancelled', branch }),
    ])
    const merged = mergeRepairCardsById([activeRaw, deliveredRaw, cancelledRaw])
    const billed = await fetchBilledCardDatesForIds(merged.map((c) => c.id))
    const periodCards = applyBilledAsDelivered(merged, billed)
    return { periodCards, activeCatalog: activeRaw, billedDates: billed }
  }

  const { from: rangeFrom, to: rangeTo } = { from, to }
  const activeRawP = listRepairCards({ branch, status: 'active' })
  void activeRawP
    .then(async (activeRaw) => {
      await hooks?.onActiveWarm?.(activeRaw)
    })
    .catch(() => undefined)
  const periodRawP = listRepairCards({
    branch,
    from: rangeFrom || undefined,
    to: rangeTo || undefined,
  })
  const [periodRaw, activeRaw] = await Promise.all([periodRawP, activeRawP])
  const billed = await fetchBilledCardDatesForIds(
    mergeRepairCardsById([periodRaw, activeRaw]).map((c) => c.id),
  )
  return {
    periodCards: applyBilledAsDelivered(periodRaw, billed),
    activeCatalog: activeRaw,
    billedDates: billed,
  }
}

function floorOpsSupplementFromCatalog(
  f: DashboardFilters,
  periodCards: RepairCard[],
  activeCatalog: RepairCard[],
): RepairCard[] {
  if (isDashboardPeriodAll(f.dateRange)) return []
  const periodIds = new Set(periodCards.map((c) => c.id))
  const extra: RepairCard[] = []
  for (const card of activeCatalog) {
    if (periodIds.has(card.id)) continue
    if (!passesDashboardCardFilters(card, f)) continue
    if (!cardLikelyOnFloorOps(card)) continue
    extra.push(card)
  }
  return extra
}

/**
 * Footer billing/insurance: invoices in period + (optional) all open balances.
 */
async function fetchSettlementScopeRepairCardIds(
  periodCardIds: number[],
  f: DashboardFilters,
  includeOpenBalances: boolean,
): Promise<number[]> {
  const ids = new Set(periodCardIds)
  const { from, to } = effectiveDashboardDateRange(f.dateRange)

  const mergeIds = (rows: { repair_card_id?: unknown }[] | null) => {
    for (const row of rows ?? []) {
      const id = Number(row.repair_card_id)
      if (Number.isFinite(id) && id > 0) ids.add(id)
    }
  }

  if (from || to) {
    for (let offset = 0; ; offset += SETTLEMENT_ID_CHUNK) {
      let q = supabase.from('bodyshop_settlements').select('repair_card_id').not('invoice_date', 'is', null)
      if (from) q = q.gte('invoice_date', from)
      if (to) q = q.lte('invoice_date', to)
      const { data, error } = await q.range(offset, offset + SETTLEMENT_ID_CHUNK - 1)
      if (error) throw new Error(error.message)
      mergeIds(data)
      if (!data || data.length < SETTLEMENT_ID_CHUNK) break
    }
  }

  if (includeOpenBalances) {
    for (let offset = 0; ; offset += SETTLEMENT_ID_CHUNK) {
      const { data, error } = await supabase
        .from('bodyshop_settlements')
        .select('repair_card_id')
        .or('insurance_due_amount.gt.0,customer_remaining_amount.gt.0')
        .range(offset, offset + SETTLEMENT_ID_CHUNK - 1)
      if (error) throw new Error(error.message)
      mergeIds(data)
      if (!data || data.length < SETTLEMENT_ID_CHUNK) break
    }
  }

  return Array.from(ids)
}

async function fetchRecoveryRows(
  f: DashboardFilters,
  periodCards: RepairCard[],
  cardsById: Map<number, RepairCard>,
  billedDates: Map<number, string>,
  includeOpenBalances: boolean,
): Promise<{ recoveryRows: AccidentalDashboardDataset['recoveryRows']; settlementSupplementCards: RepairCard[] }> {
  const settlementScopeIds = await fetchSettlementScopeRepairCardIds(
    periodCards.map((c) => c.id),
    f,
    includeOpenBalances,
  )
  const supplementIds = settlementScopeIds.filter((id) => !cardsById.has(id))
  const settlementSupplementCards = supplementIds.length > 0
    ? applyBilledAsDelivered(await listRepairCardsByIds(supplementIds), billedDates)
    : []
  const settlementCardsById = new Map(cardsById)
  for (const card of settlementSupplementCards) settlementCardsById.set(card.id, card)

  const recoveryRows = await listDoRecoveryRowsForRepairCardIds(settlementScopeIds, settlementCardsById)
  return { recoveryRows, settlementSupplementCards }
}

async function buildMappedPartial(
  periodCards: RepairCard[],
  floorOpsSupplement: RepairCard[],
  assignmentMaps: Awaited<ReturnType<typeof fetchActiveAssignmentsForReport>>,
  floorOpsAssignmentMaps: Awaited<ReturnType<typeof fetchActiveAssignmentsForReport>>,
): Promise<Pick<AccidentalDashboardDataset, 'visits' | 'activities' | 'repairCards' | 'assignmentMaps' | 'floorOpsRepairCards' | 'floorOpsAssignmentMaps'>> {
  const floorOpsCards = floorOpsSupplement.length > 0 ? [...periodCards, ...floorOpsSupplement] : periodCards
  const mapped = mapRepairCardsToDataset(periodCards, assignmentMaps, {})
  let { visits, activities } = mapped
  if (floorOpsSupplement.length > 0) {
    const supplementMapped = mapRepairCardsToDataset(floorOpsSupplement, floorOpsAssignmentMaps, {})
    visits = [...visits, ...supplementMapped.visits]
    activities = [...activities, ...supplementMapped.activities]
  }
  return {
    visits,
    activities,
    repairCards: periodCards,
    assignmentMaps,
    floorOpsRepairCards: floorOpsCards,
    floorOpsAssignmentMaps,
  }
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
    const period = dashboard360Period(filters)
    const lookbackStart = `${addDaysYmd(period.from, -45)}T00:00:00+05:30`
    const assignmentBundlePromise = fetchDashboardAssignmentBundle(lookbackStart)
    const assignmentMapsPromise = assignmentBundlePromise.then((b) => b.assignmentMaps)
    const extrasPromise = assignmentBundlePromise.then(({ assignmentWork }) =>
      loadDashboard360Extras({
        from: period.extrasFrom,
        to: period.to,
        reportingDate: filters.reportingDate,
        prefetchedAssignmentWork: assignmentWork as AssignmentWorkRow[],
      }),
    )

    progress('repair-cards', 'Loading repair cards…')

    let { periodCards, activeCatalog, billedDates } = await fetchCardsForDashboard(
      filters,
      (detail) => progress('repair-cards', detail),
      {
        onActiveWarm: async (warmActive) => {
          if (opts.isCancelled?.()) return
          progress('assignments', `Live WIP (${warmActive.length} active)…`)
          const assignmentMaps = await assignmentMapsPromise
          if (opts.isCancelled?.()) return
          const mapped = await buildMappedPartial(warmActive, [], assignmentMaps, assignmentMaps)
          opts.onPartial?.({
            ...mapped,
            pendingByCard: {},
            recoveryRows: [],
            settlementBalancesLoaded: false,
            settlementSupplementCards: [],
            extras: emptyExtras(),
            loadedAt: new Date(),
          })
        },
      },
    )
    if (opts.isCancelled?.()) return emptyDataset()

    progress('repair-cards', 'Syncing accident intakes with tracker…')
    const accidentSupplement = await supplementDashboardCardsFromAccidents(filters, periodCards)
    periodCards = accidentSupplement.periodCards
    const receptionIntakeAtById = accidentSupplement.receptionIntakeAtById

    const floorOpsSupplement = floorOpsSupplementFromCatalog(filters, periodCards, activeCatalog)

    const cardsById = new Map(periodCards.map((c) => [c.id, c]))
    progress('assignments', `Syncing ${periodCards.length} vehicles…`)

    const assignmentMaps = await assignmentMapsPromise
    if (opts.isCancelled?.()) return emptyDataset()

    const mapped = await buildMappedPartial(periodCards, floorOpsSupplement, assignmentMaps, assignmentMaps)

    const partial: AccidentalDashboardDataset = {
      ...mapped,
      pendingByCard: {},
      recoveryRows: [],
      settlementBalancesLoaded: false,
      settlementSupplementCards: [],
      receptionIntakeAtById,
      extras: emptyExtras(),
      loadedAt: new Date(),
    }
    let latest = partial
    const publishPartial = (patch: Partial<AccidentalDashboardDataset>) => {
      latest = { ...latest, ...patch, loadedAt: new Date() }
      opts.onPartial?.(latest)
    }

    publishPartial({})
    progress('done', 'Dashboard live — loading billing & targets…')

    const liveFilters = dashboardLiveSnapshotFilters(filters)
    const periodIds = periodCards.map((c) => c.id)

    void extrasPromise
      .then((extras) => {
        if (opts.isCancelled?.()) return
        publishPartial({ extras })
      })
      .catch(() => undefined)

    void (async () => {
      try {
        progress('recovery', 'Loading billing (in-period vehicles)…')
        const periodOnlyRows = await listDoRecoveryRowsForRepairCardIds(periodIds, cardsById)
        if (opts.isCancelled?.()) return
        publishPartial({
          settlementSupplementCards: [],
          recoveryRows: periodOnlyRows,
          settlementBalancesLoaded: false,
        })
        attachRecoveryInvoices(latest)

        progress('recovery', 'Loading insurance & customer balances…')
        const full = await fetchRecoveryRows(liveFilters, periodCards, cardsById, billedDates, true)
        if (opts.isCancelled?.()) return
        publishPartial({
          settlementSupplementCards: full.settlementSupplementCards,
          recoveryRows: full.recoveryRows,
          settlementBalancesLoaded: true,
        })
        attachRecoveryInvoices(latest)
      } catch (e) {
        console.warn('Dashboard recovery load failed', e)
      }
    })()

    if (opts.isCancelled?.()) return partial
    return partial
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