import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import type { DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import type { FloorActivityEpisode, Visit } from '../types'
import { emptyAssignmentMaps, type DashboardAssignmentMaps } from './trackerStageQueues'
import { emptyExtras, type Dashboard360Extras } from '../../../lib/api/bodyshopDashboard360'

export type PendingStagesByCard = Record<number, number[]>

export type AccidentalDashboardDataset = {
  visits: Visit[]
  activities: FloorActivityEpisode[]
  pendingByCard: PendingStagesByCard
  recoveryRows: DoRecoveryRow[]
  /** True only after customer_remaining_amount was read from bodyshop_settlements. */
  settlementBalancesLoaded: boolean
  /** Tracker/KPI scope — period + toolbar filters only. */
  repairCards: RepairCard[]
  assignmentMaps: DashboardAssignmentMaps
  /** WIP – Floor Wise only (includes active on-floor cards outside period). */
  floorOpsRepairCards?: RepairCard[]
  floorOpsAssignmentMaps?: DashboardAssignmentMaps
  /** Cards linked to settlements (invoice in period / open balances) outside tracker period. */
  settlementSupplementCards?: RepairCard[]
  /** 360° inputs + extra sources (parts, attendance, targets, complaints, feedback). */
  extras: Dashboard360Extras
  /** reception_entry_id → accident intake created_at (for inflow date vs DMS received_at). */
  receptionIntakeAtById?: Record<number, string>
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
    extras: emptyExtras(),
    loadedAt: new Date(),
  }
}