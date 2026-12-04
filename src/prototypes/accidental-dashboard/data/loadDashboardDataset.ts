import { listRepairCards, type RepairCard } from '../../../lib/api/bodyshopRepair'
import { listDoRecoveryRowsForRepairCardIds, type DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import { fetchActiveAssignmentsForReport } from '../../../lib/bodyshopTrackerStatusReport'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { emptyDataset } from './datasetTypes'
import { createDefaultDashboardFilters, effectiveDashboardDateRange } from './dashboardFilters'
import { mapRepairCardsToDataset } from './mapRepairCards'

export type DashboardLoadPhase = 'repair-cards' | 'assignments' | 'recovery' | 'done'

export type DashboardLoadProgress = {
  phase: DashboardLoadPhase
  detail: string
}

type AssignmentMaps = Awaited<ReturnType<typeof fetchActiveAssignmentsForReport>>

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
    const cards = await fetchCardsForDashboard(filters)
    if (opts.isCancelled?.()) return emptyDataset()

    const cardsById = new Map(cards.map((c) => [c.id, c]))
    progress('assignments', `Syncing floor data for ${cards.length} cards…`)

    const [assignmentMaps, recoveryRows] = await Promise.all([
      fetchActiveAssignmentsForReport(cards),
      listDoRecoveryRowsForRepairCardIds(cards.map((c) => c.id), cardsById),
    ])
    if (opts.isCancelled?.()) return emptyDataset()

    progress('recovery', `${recoveryRows.length} settlement rows in scope`)

    const mapped = mapRepairCardsToDataset(cards, assignmentMaps, {})
    const done: AccidentalDashboardDataset = {
      ...mapped,
      repairCards: cards,
      assignmentMaps,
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