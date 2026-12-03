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
    repairCards: [],
    assignmentMaps: emptyAssignmentMaps(),
    loadedAt: new Date(),
  }
}