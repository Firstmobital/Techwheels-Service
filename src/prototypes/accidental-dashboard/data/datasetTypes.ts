import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { FloorActivityEpisode, Visit } from '../types'

export type PendingStagesByCard = Record<number, number[]>

export type AccidentalDashboardDataset = {
  visits: Visit[]
  activities: FloorActivityEpisode[]
  pendingByCard: PendingStagesByCard
  recoveryRows: DoRecoveryRow[]
  loadedAt: Date
}

export function emptyDataset(): AccidentalDashboardDataset {
  return {
    visits: [],
    activities: [],
    pendingByCard: {},
    recoveryRows: [],
    loadedAt: new Date(),
  }
}