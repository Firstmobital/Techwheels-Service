import { listRepairCards, type RepairCard } from '../../../lib/api/bodyshopRepair'
import { listDoRecoveryRowsForRepairCardIds } from '../../../lib/api/bodyshopRecovery'
import { fetchActiveAssignmentsForReport } from '../../../lib/bodyshopTrackerStatusReport'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { emptyDataset } from './datasetTypes'
import { createDefaultDashboardFilters, effectiveDashboardDateRange } from './dashboardFilters'
import { mapRepairCardsToDataset } from './mapRepairCards'
import { cardLikelyOnFloorOps } from './floorOpsMetrics'
import { passesDashboardCardFilters } from './trackerStageQueues'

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

    const [assignmentMaps, floorOpsAssignmentMaps, recoveryRows] = await Promise.all([
      assignmentMapsPromise,
      floorOpsAssignmentsPromise,
      listDoRecoveryRowsForRepairCardIds(periodCards.map((c) => c.id), cardsById),
    ])
    if (opts.isCancelled?.()) return emptyDataset()

    progress('recovery', `${recoveryRows.length} settlement rows in scope`)

    const mapped = mapRepairCardsToDataset(periodCards, assignmentMaps, {})
    let { visits, activities } = mapped
    if (floorOpsSupplement.length > 0) {
      const supplementMapped = mapRepairCardsToDataset(floorOpsSupplement, floorOpsAssignmentMaps, {})
      visits = [...visits, ...supplementMapped.visits]
      activities = [...activities, ...supplementMapped.activities]
    }
    const done: AccidentalDashboardDataset = {
      visits,
      activities,
      repairCards: periodCards,
      assignmentMaps,
      floorOpsRepairCards: floorOpsCards,
      floorOpsAssignmentMaps,
      pendingByCard: {},
      recoveryRows,
      settlementBalancesLoaded: recoveryRows.length > 0,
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