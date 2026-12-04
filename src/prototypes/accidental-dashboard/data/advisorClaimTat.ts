import {
  getAdvisorFilterKey,
  getAdvisorFilterLabel,
  type RepairCard,
} from '../../../lib/api/bodyshopRepair'
import { dashboardLiveSnapshotFilters } from './dashboardFilters'
import { cardsInLiveWipStageBand } from './trackerStageQueues'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'

export type AdvisorClaimTatRow = {
  key: string
  label: string
  vehicles: number
  avgOpenHours: number | null
}

/** Same cards as the Live WIP KPI (stages 1–15, active, All toolbar scope). */
export function liveWipCardsForAdvisor(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  advisorKey?: string,
): RepairCard[] {
  const snap = dashboardLiveSnapshotFilters(f)
  return cardsInLiveWipStageBand(ds, snap).filter((card) => {
    if (!advisorKey) return true
    return getAdvisorFilterKey(card) === advisorKey
  })
}

export function claimIntimationOpenHours(card: RepairCard, nowMs = Date.now()): number | null {
  const iso = String(card.received_at ?? card.created_at ?? '').trim()
  const start = new Date(iso).getTime()
  if (!Number.isFinite(start)) return null
  return Math.max(0, Math.round(((nowMs - start) / 36e5) * 10) / 10)
}

export function advisorClaimIntimationRows(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  nowMs = Date.now(),
): AdvisorClaimTatRow[] {
  const byKey = new Map<string, { label: string; hours: number[]; vehicles: number }>()
  for (const card of liveWipCardsForAdvisor(ds, f)) {
    const key = getAdvisorFilterKey(card)
    const row = byKey.get(key) ?? { label: getAdvisorFilterLabel(card), hours: [], vehicles: 0 }
    row.vehicles += 1
    const hours = claimIntimationOpenHours(card, nowMs)
    if (hours != null) row.hours.push(hours)
    byKey.set(key, row)
  }
  return [...byKey.entries()]
    .map(([key, row]) => ({
      key,
      label: row.label,
      vehicles: row.vehicles,
      avgOpenHours:
        row.hours.length === 0
          ? null
          : Math.round((row.hours.reduce((sum, h) => sum + h, 0) / row.hours.length) * 10) / 10,
    }))
    .sort((a, b) => b.vehicles - a.vehicles || a.label.localeCompare(b.label))
}

export function formatAdvisorOpenTat(hours: number | null): string {
  if (hours == null) return '—'
  if (hours < 48) return `${Math.round(hours)}h`
  return `${Math.round((hours / 24) * 10) / 10}d`
}
