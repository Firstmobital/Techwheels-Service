import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { FloorActivityEpisode, Visit } from '../types'
import { emptyAssignmentMaps, type DashboardAssignmentMaps } from './trackerStageQueues'

export type PendingStagesByCard = Record<number, number[]>

export type AccidentalDashboardDataset = {
  visits: Visit[]
  activities: FloorActivityEpisode[]
  pendingByCard: PendingStagesByCard
  recoveryRows: DoRecoveryRow[]
  /** True only after customer_remaining_amount was read from bodyshop_settlements. */
  settlementBalancesLoaded: boolean
  repairCards: RepairCard[]
  assignmentMaps: DashboardAssignmentMaps
  loadedAt: Date
}

export function emptyDataset(): AccidentalDashboardDataset {
  return {
    visits: [],
    activities: [],
    pendingByCard: {},
    recoveryRows: [],
    settlementBalancesLoaded: false,
    repairCards: [],
    assignmentMaps: emptyAssignmentMaps(),
    loadedAt: new Date(),
  }
}