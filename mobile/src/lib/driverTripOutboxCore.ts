/**
 * driverTripOutboxCore.ts — DRIVER-001 offline outbox logic (pure, unit-tested).
 *
 * Drivers often lose signal. Photos and step changes are queued in order and
 * sent when the network is back. Rules:
 *   * Items are sent strictly in the order they were queued.
 *   * A network failure stops the run; that item and everything after it stay queued.
 *   * Only a real refusal by our own database rules (wrong step, missing proof, trip
 *     cancelled...) removes the item and reports it, so the driver sees why.
 *   * Any other error (login expired, server trouble) keeps the item: a photo or
 *     recording is never thrown away because of it. That trip waits, other trips go on.
 *   * Once a trip has queued items, new actions for that trip must also be queued,
 *     otherwise they could overtake the queue.
 */
import type { DriverTripPhotoType, DriverTripStatus, DriverTripType } from './driverTripStatus'

export type OutboxGps = { lat: number; lng: number; accuracy?: number | null } | null

type OutboxBase = {
  id: string
  /** Login that queued it; another login on the same phone never sends or drops it. */
  userId?: string
  /** Why the last try failed (shown to the driver while it waits). */
  lastError?: string
}

export type OutboxPhotoItem = OutboxBase & {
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

/** A spoken remark; the server writes down what was said. */
export type OutboxVoiceItem = OutboxBase & {
  kind: 'voice'
  tripId: number
  tripType: DriverTripType
  createdAt: string
  uri: string
  mimeType: string
  durationSeconds: number
}

export type OutboxTransitionItem = OutboxBase & {
  kind: 'transition'
  tripId: number
  tripType: DriverTripType
  createdAt: string
  toStatus: DriverTripStatus
  gps: OutboxGps
  metadata: Record<string, unknown>
}

export type OutboxItem = OutboxPhotoItem | OutboxVoiceItem | OutboxTransitionItem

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

/** Stored error for a queued file that is no longer on the phone. */
export const LOCAL_FILE_MISSING = 'The file is no longer on this phone'

const REFUSAL_PATTERNS = [
  /code: (22023|P0002|23514|22P02)\b/,
  /^Missing inspection photos/,
  /^Cannot (move|add) /,
  /^Only the assigned driver/,
  /^Trip \S+ not found/,
  /^Trip outside your dealer scope/,
  /limit \(\d+\) reached/,
  /^(Odometer reading|Customer signature|Name of the person signing) is required/,
]

/** True when our server rules refused the item, so sending it again can never work. */
export function isServerRefusal(message: string | null | undefined): boolean {
  const msg = String(message ?? '').trim()
  return msg === LOCAL_FILE_MISSING || REFUSAL_PATTERNS.some((re) => re.test(msg))
}

/** The step was saved earlier but the reply got lost: "Cannot move pickup trip from reached to reached". */
export function isAlreadyDone(item: OutboxItem, message: string): boolean {
  if (item.kind !== 'transition') return false
  const m = message.match(/^Cannot move \S+ trip from (\S+) to (\S+)/)
  return !!m && m[1] === m[2] && m[2] === item.toStatus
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

/**
 * Send queued items in order. `exec` performs one item against the server;
 * `onSettled` runs right after each item, so the stored queue is always current.
 */
export async function runOutbox(
  items: readonly OutboxItem[],
  exec: (item: OutboxItem) => Promise<OutboxExecResult>,
  onSettled?: (item: OutboxItem, outcome: 'sent' | 'rejected' | 'kept', error: string | null) => Promise<void> | void,
): Promise<OutboxRunResult> {
  const sent: OutboxItem[] = []
  const rejected: { item: OutboxItem; error: string }[] = []
  const remaining: OutboxItem[] = []
  const blockedTrips = new Set<number>()
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx]!
    if (blockedTrips.has(item.tripId)) {
      remaining.push(item)
      continue
    }
    let result: OutboxExecResult
    try {
      result = await exec(item)
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    if (result.ok || isAlreadyDone(item, result.error)) {
      sent.push(item)
      await onSettled?.(item, 'sent', null)
      continue
    }
    if (isServerRefusal(result.error)) {
      rejected.push({ item, error: result.error })
      await onSettled?.(item, 'rejected', result.error)
      continue
    }
    await onSettled?.(item, 'kept', result.error)
    if (isNetworkError(result.error)) {
      return { remaining: [...remaining, ...items.slice(idx)], sent, rejected, stoppedOffline: true }
    }
    remaining.push(item)
    blockedTrips.add(item.tripId)
  }
  return { remaining, sent, rejected, stoppedOffline: false }
}

/** Human summary of a queued item (for the pending list / error alerts). */
export function describeOutboxItem(item: OutboxItem): string {
  if (item.kind === 'photo') return `${item.photoType} photo`
  if (item.kind === 'voice') return 'voice note'
  return `step "${item.toStatus.replace('_', ' ')}"`
}
