import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { FloorActivityEpisode, Visit } from '../types'

export type PendingStagesByCard = Record<number, number[]>

export type AccidentalDashboardDataset = {
  visits: Visit[]
  activities: FloorActivityEpisode[]
  pendingByCard: PendingStagesByCard
  recoveryRows: DoRecoveryRow[]
  repairCards: RepairCard[]
  loadedAt: Date
}

export function emptyDataset(): AccidentalDashboardDataset {
  return {
    visits: [],
    activities: [],
    pendingByCard: {},
    recoveryRows: [],
    repairCards: [],
    loadedAt: new Date(),
  }
}