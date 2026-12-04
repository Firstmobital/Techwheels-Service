import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset } from './datasetTypes'
import { dashboardLiveSnapshotFilters } from './dashboardFilters'
import { cardsInLiveWipStageBand } from './trackerStageQueues'
import { getCutoffIso, workshopAgeHrs } from './timeUtils'
import { visitById } from './visitQuery'

export type LiveWipAgeBucketId = 'lt5' | 'lt10' | 'lt15' | 'gt20'

export type LiveWipAgeBucket = {
  id: LiveWipAgeBucketId
  label: string
  count: number
  color: string
}

const BUCKET_DEFS: { id: LiveWipAgeBucketId; label: string; color: string }[] = [
  { id: 'lt5', label: '<5 days', color: '#3d9a6a' },
  { id: 'lt10', label: '<10 days', color: '#5b8def' },
  { id: 'lt15', label: '<15 days', color: '#e07a2f' },
  { id: 'gt20', label: '>20 days', color: '#dc2626' },
]

/** Workshop age in whole days (received → reporting cutoff). Live WIP stage band only, All toolbar scope. */
export function workshopAgeDaysForLiveWipCard(
  ds: AccidentalDashboardDataset,
  repairCardId: number,
  cutoffIso: string,
): number | null {
  const v = visitById(ds, `RC-${repairCardId}`)
  if (!v) return null
  const hrs = workshopAgeHrs(v, cutoffIso)
  if (!Number.isFinite(hrs) || hrs < 0) return 0
  return Math.floor(hrs / 24)
}

export function liveWipAgeBucketId(days: number): LiveWipAgeBucketId {
  if (days < 5) return 'lt5'
  if (days < 10) return 'lt10'
  if (days < 15) return 'lt15'
  if (days > 20) return 'gt20'
  return 'lt15'
}

export function computeLiveWipVehicleAgeBuckets(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
): LiveWipAgeBucket[] {
  const snap = dashboardLiveSnapshotFilters(f)
  const cutoff = getCutoffIso(f.reportingDate)
  const counts: Record<LiveWipAgeBucketId, number> = { lt5: 0, lt10: 0, lt15: 0, gt20: 0 }

  for (const card of cardsInLiveWipStageBand(ds, snap)) {
    const days = workshopAgeDaysForLiveWipCard(ds, card.id, cutoff)
    if (days == null) continue
    counts[liveWipAgeBucketId(days)] += 1
  }

  return BUCKET_DEFS.map((b) => ({ ...b, count: counts[b.id] }))
}

export function liveWipCardsInAgeBucket(
  ds: AccidentalDashboardDataset,
  f: DashboardFilters,
  bucketId: LiveWipAgeBucketId,
): number[] {
  const snap = dashboardLiveSnapshotFilters(f)
  const cutoff = getCutoffIso(f.reportingDate)
  const ids: number[] = []
  for (const card of cardsInLiveWipStageBand(ds, snap)) {
    const days = workshopAgeDaysForLiveWipCard(ds, card.id, cutoff)
    if (days == null) continue
    if (liveWipAgeBucketId(days) === bucketId) ids.push(card.id)
  }
  return ids
}