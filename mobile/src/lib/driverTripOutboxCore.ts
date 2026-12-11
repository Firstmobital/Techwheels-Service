/**
 * driverTripOutboxCore.ts — DRIVER-001 offline outbox logic (pure, unit-tested).
 *
 * Drivers often lose signal. Photos and step changes are queued in order and
 * sent when the network is back. Rules:
 *   * Items are sent strictly in the order they were queued.
 *   * A network failure stops the run; that item and everything after it stay queued.
 *   * A server refusal (wrong step, missing proof, trip cancelled...) removes the item
 *     and reports it, so the driver sees why; later items still get a chance.
 *   * Once a trip has queued items, new actions for that trip must also be queued,
 *     otherwise they could overtake the queue.
 */
import type { DriverTripPhotoType, DriverTripStatus, DriverTripType } from './driverTripStatus'

export type OutboxGps = { lat: number; lng: number; accuracy?: number | null } | null

export type OutboxPhotoItem = {
  id: string
  kind: 'photo'
  tripId: number
  tripType: DriverTripType
  createdAt: string
  photoType: DriverTripPhotoType
  /** Local file copied into the app's document directory. */
  uri: string
  mimeType: string
  gps: OutboxGps
}

export type OutboxTransitionItem = {
  id: string
  kind: 'transition'
  tripId: number
  tripType: DriverTripType
  createdAt: string
  toStatus: DriverTripStatus
  gps: OutboxGps
  metadata: Record<string, unknown>
}

export type OutboxItem = OutboxPhotoItem | OutboxTransitionItem

export type OutboxExecResult = { ok: true } | { ok: false; error: string }

export type OutboxRunResult = {
  remaining: OutboxItem[]
  sent: OutboxItem[]
  rejected: { item: OutboxItem; error: string }[]
  /** True when the run stopped on a network failure. */
  stoppedOffline: boolean
}

const NETWORK_ERROR_PATTERNS = [
  /network request failed/i,
  /failed to fetch/i,
  /network\s*error/i,
  /timed?\s*out|timeout/i,
  /aborted|abort/i,
  /ECONN|ENOTFOUND|EAI_AGAIN/i,
  /no internet|offline/i,
  /fetch failed/i,
  /load failed/i,
  /\b50[234]\b/,
]

/** True when the error means "could not reach the server" (retry later). */
export function isNetworkError(message: string | null | undefined): boolean {
  const msg = String(message ?? '')
  if (!msg.trim()) return false
  return NETWORK_ERROR_PATTERNS.some((re) => re.test(msg))
}

export function makeOutboxId(now: number = Date.now(), rand: () => number = Math.random): string {
  return `${now.toString(36)}-${rand().toString(36).slice(2, 8)}`
}

export function outboxItemsForTrip(items: readonly OutboxItem[], tripId: number): OutboxItem[] {
  return items.filter((i) => i.tripId === tripId)
}

export function tripHasQueuedItems(items: readonly OutboxItem[], tripId: number): boolean {
  return items.some((i) => i.tripId === tripId)
}

/** Photo types waiting in the queue for a trip's stage (count towards local proof checks). */
export function queuedPhotoTypes(items: readonly OutboxItem[], tripId: number): DriverTripPhotoType[] {
  return items
    .filter((i): i is OutboxPhotoItem => i.kind === 'photo' && i.tripId === tripId)
    .map((i) => i.photoType)
}

/** Status the trip will have once its queued transitions are sent (optimistic UI). */
export function optimisticStatus(
  items: readonly OutboxItem[],
  tripId: number,
  serverStatus: DriverTripStatus,
): DriverTripStatus {
  let status = serverStatus
  for (const i of items) {
    if (i.kind === 'transition' && i.tripId === tripId) status = i.toStatus
  }
  return status
}

/** Send queued items in order. `exec` performs one item against the server. */
export async function runOutbox(
  items: readonly OutboxItem[],
  exec: (item: OutboxItem) => Promise<OutboxExecResult>,
): Promise<OutboxRunResult> {
  const sent: OutboxItem[] = []
  const rejected: { item: OutboxItem; error: string }[] = []
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx]!
    let result: OutboxExecResult
    try {
      result = await exec(item)
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    if (result.ok) {
      sent.push(item)
      continue
    }
    if (isNetworkError(result.error)) {
      return { remaining: items.slice(idx), sent, rejected, stoppedOffline: true }
    }
    rejected.push({ item, error: result.error })
  }
  return { remaining: [], sent, rejected, stoppedOffline: false }
}

/** Human summary of a queued item (for the pending list / error alerts). */
export function describeOutboxItem(item: OutboxItem): string {
  if (item.kind === 'photo') return `${item.photoType} photo`
  return `step "${item.toStatus.replace('_', ' ')}"`
}
