/**
 * driverTripOutbox.ts — DRIVER-001 offline outbox (device storage + sending).
 * Pure rules live in driverTripOutboxCore.ts (unit-tested).
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as FileSystem from 'expo-file-system/legacy'
import * as Location from 'expo-location'
import { supabase } from './supabase'
import {
  transitionMyDriverTrip,
  uploadDriverTripPhoto,
  uploadDriverTripVoiceNote,
  type DriverTrip,
  type DriverTripPhoto,
  type DriverTripVoiceNote,
} from './api/driverTrips'
import {
  LOCAL_FILE_MISSING,
  makeOutboxId,
  runOutbox,
  type OutboxExecResult,
  type OutboxGps,
  type OutboxItem,
  type OutboxPhotoItem,
  type OutboxRunResult,
  type OutboxTransitionItem,
  type OutboxVoiceItem,
} from './driverTripOutboxCore'

const STORAGE_KEY = 'driver_trip_outbox_v1'
const FILE_DIR_NAME = 'driver-outbox'
/** A stuck upload on a very weak signal is given up and tried again later. */
const ITEM_TIMEOUT_MS = 120_000

type Listener = (items: OutboxItem[]) => void
export type OutboxEvent =
  | { type: 'sent'; item: OutboxItem; trip?: DriverTrip; photo?: DriverTripPhoto; voiceNote?: DriverTripVoiceNote }
  | { type: 'rejected'; item: OutboxItem; error: string }

const listeners = new Set<Listener>()
const eventListeners = new Set<(e: OutboxEvent) => void>()
let cache: OutboxItem[] | null = null
let flushing: Promise<OutboxRunResult> | null = null
let writes: Promise<void> = Promise.resolve()
let userId: string | null = null

async function load(): Promise<OutboxItem[]> {
  if (cache) return cache
  let items: OutboxItem[] = []
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as OutboxItem[]) : []
    if (Array.isArray(parsed)) items = parsed
  } catch {
    /* unreadable queue: start empty */
  }
  // Another caller may have loaded (and changed) the queue while we were reading.
  cache = cache ?? items
  return cache
}

const isMine = (i: OutboxItem) => !i.userId || !userId || i.userId === userId

function notify(): void {
  const mine = (cache ?? []).filter(isMine)
  for (const l of listeners) l(mine)
}

/** `cache` changes at once; the writes to the phone are kept in the same order. */
async function save(items: OutboxItem[]): Promise<void> {
  cache = items
  const body = JSON.stringify(items)
  const write = writes.then(() => AsyncStorage.setItem(STORAGE_KEY, body))
  writes = write.catch(() => undefined)
  notify()
  await write
}

function emit(e: OutboxEvent): void {
  for (const l of eventListeners) l(e)
}

/** Signed-in user (set by DriverOutboxSync). */
export function setOutboxUser(id: string | null): void {
  if (userId === id) return
  userId = id
  if (cache) notify()
}

export async function getOutbox(): Promise<OutboxItem[]> {
  return (await load()).filter(isMine)
}

/** Subscribe to outbox changes; returns unsubscribe. Calls back once immediately. */
export function subscribeOutbox(listener: Listener): () => void {
  listeners.add(listener)
  void load().then((items) => {
    if (listeners.has(listener)) listener(items.filter(isMine))
  })
  return () => {
    listeners.delete(listener)
  }
}

/** Told about every item the server accepted or refused. Fires before the item leaves the queue. */
export function subscribeOutboxEvents(listener: (e: OutboxEvent) => void): () => void {
  eventListeners.add(listener)
  return () => {
    eventListeners.delete(listener)
  }
}

function fileDir(): string | null {
  const base = (FileSystem as unknown as { documentDirectory?: string | null }).documentDirectory
  return base ? `${base}${FILE_DIR_NAME}/` : null
}

/** iOS moves the app folder on every app update, so look the file up by name. */
export function outboxFileUri(uri: string): string {
  const dir = fileDir()
  const at = uri.lastIndexOf(`/${FILE_DIR_NAME}/`)
  return dir && at >= 0 ? `${dir}${uri.slice(at + FILE_DIR_NAME.length + 2)}` : uri
}

/** Copy a camera/recorder file somewhere that survives app restarts. */
async function persistFile(uri: string, id: string, ext: string): Promise<string> {
  const dir = fileDir()
  if (!dir) return uri
  try {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => undefined)
    const dest = `${dir}${id}.${ext}`
    await FileSystem.copyAsync({ from: uri, to: dest })
    return dest
  } catch {
    return uri
  }
}

async function deleteLocalFile(uri: string): Promise<void> {
  const dir = fileDir()
  const file = outboxFileUri(uri)
  if (!dir || !file.startsWith(dir)) return
  await FileSystem.deleteAsync(file, { idempotent: true }).catch(() => undefined)
}

type NewItem<T> = Omit<T, 'id' | 'kind' | 'createdAt' | 'userId' | 'lastError'>
const stamp = (id: string) => ({ id, createdAt: new Date().toISOString(), ...(userId ? { userId } : {}) })

export async function enqueuePhoto(input: NewItem<OutboxPhotoItem>): Promise<OutboxPhotoItem> {
  const id = makeOutboxId()
  const ext = input.mimeType.includes('png') ? 'png' : input.mimeType.includes('svg') ? 'svg' : 'jpg'
  const item: OutboxPhotoItem = { ...input, ...stamp(id), uri: await persistFile(input.uri, id, ext), kind: 'photo' }
  await save([...(await load()), item])
  return item
}

export async function enqueueVoiceNote(input: NewItem<OutboxVoiceItem>): Promise<OutboxVoiceItem> {
  const id = makeOutboxId()
  const ext = input.mimeType === 'video/mp4' ? 'mp4' : 'm4a'
  const item: OutboxVoiceItem = { ...input, ...stamp(id), uri: await persistFile(input.uri, id, ext), kind: 'voice' }
  await save([...(await load()), item])
  return item
}

export async function enqueueTransition(input: NewItem<OutboxTransitionItem>): Promise<OutboxTransitionItem> {
  const base = stamp(makeOutboxId())
  // device_time: when the driver really tapped, in case it is sent much later.
  const item: OutboxTransitionItem = {
    ...input,
    ...base,
    kind: 'transition',
    metadata: { ...input.metadata, device_time: base.createdAt },
  }
  await save([...(await load()), item])
  return item
}

type ExecOutcome = { result: OutboxExecResult; sent?: Partial<Extract<OutboxEvent, { type: 'sent' }>> }

async function execItem(item: OutboxItem): Promise<ExecOutcome> {
  if (item.kind === 'transition') {
    const res = await transitionMyDriverTrip(item.tripId, item.toStatus, item.gps, item.metadata)
    return res.data ? { result: { ok: true }, sent: { trip: res.data } } : { result: { ok: false, error: res.error ?? 'Update failed' } }
  }
  const uri = outboxFileUri(item.uri)
  const info = await FileSystem.getInfoAsync(uri)
  if (!info.exists) return { result: { ok: false, error: LOCAL_FILE_MISSING } }
  const trip = { id: item.tripId, trip_type: item.tripType }
  if (item.kind === 'voice') {
    const res = await uploadDriverTripVoiceNote({
      trip, uri, mimeType: item.mimeType, durationSeconds: item.durationSeconds, clientId: item.id, recordedAt: item.createdAt,
    })
    return res.data ? { result: { ok: true }, sent: { voiceNote: res.data } } : { result: { ok: false, error: res.error ?? 'Upload failed' } }
  }
  const res = await uploadDriverTripPhoto({
    trip, photoType: item.photoType, uri, mimeType: item.mimeType, gps: item.gps, clientId: item.id, capturedAt: item.createdAt,
  })
  return res.data ? { result: { ok: true }, sent: { photo: res.data } } : { result: { ok: false, error: res.error ?? 'Upload failed' } }
}

function withTimeout(item: OutboxItem): Promise<ExecOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<ExecOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ result: { ok: false, error: 'Upload timed out' } }), ITEM_TIMEOUT_MS)
  })
  return Promise.race([execItem(item), timeout]).finally(() => clearTimeout(timer))
}

async function flushOnce(): Promise<OutboxRunResult> {
  const me = userId ?? (await supabase.auth.getSession()).data.session?.user.id ?? null
  const queue = (await load()).filter((i) => !i.userId || i.userId === me)
  if (queue.length === 0) return { remaining: [], sent: [], rejected: [], stoppedOffline: false }
  if (!me) return { remaining: queue, sent: [], rejected: [], stoppedOffline: true }
  const extras = new Map<string, ExecOutcome['sent']>()
  return runOutbox(
    queue,
    async (item) => {
      const { result, sent } = await withTimeout(item)
      if (sent) extras.set(item.id, sent)
      return result
    },
    async (item, outcome, error) => {
      if (outcome === 'kept') {
        await save((await load()).map((i) => (i.id === item.id ? { ...i, lastError: error ?? undefined } : i)))
        return
      }
      // App closed: nobody would see why it was refused. Keep it, the open app tries again and tells the driver.
      if (outcome === 'rejected' && eventListeners.size === 0) return
      emit(outcome === 'sent' ? { type: 'sent', item, ...extras.get(item.id) } : { type: 'rejected', item, error: error ?? '' })
      await save((await load()).filter((i) => i.id !== item.id))
      if (item.kind !== 'transition') await deleteLocalFile(item.uri)
    },
  )
}

/**
 * Send whatever is queued. Safe to call often (one run at a time); nothing on
 * screen should wait for it. Items added during a run are sent in the same go.
 */
export function flushOutbox(): Promise<OutboxRunResult> {
  if (flushing) return flushing
  flushing = (async () => {
    const seen = new Set<string>()
    const total: OutboxRunResult = { remaining: [], sent: [], rejected: [], stoppedOffline: false }
    for (;;) {
      for (const i of await load()) seen.add(i.id)
      const run = await flushOnce()
      total.sent.push(...run.sent)
      total.rejected.push(...run.rejected)
      total.remaining = run.remaining
      total.stoppedOffline = run.stoppedOffline
      if (run.stoppedOffline || !(await load()).some((i) => !seen.has(i.id))) return total
    }
  })().finally(() => {
    flushing = null
  })
  return flushing
}

let lastFix: { gps: NonNullable<OutboxGps>; at: number } | null = null

/**
 * Best-effort GPS for a step: never blocks the driver for long and never throws.
 * A fix from the last minute is used at once; a slow one falls back to the last
 * known position and is remembered for the next step.
 */
export async function getQuickGps(timeoutMs = 8000): Promise<OutboxGps> {
  if (lastFix && Date.now() - lastFix.at < 60_000) return lastFix.gps
  try {
    const perm = await Location.getForegroundPermissionsAsync()
    let granted = perm.granted
    if (!granted && perm.canAskAgain) granted = (await Location.requestForegroundPermissionsAsync()).granted
    if (!granted) return null

    const toGps = (pos: Location.LocationObject) => ({
      lat: Number(pos.coords.latitude.toFixed(6)),
      lng: Number(pos.coords.longitude.toFixed(6)),
      accuracy: pos.coords.accuracy ?? null,
    })
    const fresh = Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })
      .then((pos) => {
        lastFix = { gps: toGps(pos), at: Date.now() }
        return lastFix.gps
      })
      .catch(() => null)
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
    const gps = await Promise.race([fresh, timeout])
    if (gps) return gps
    // Older than 2 minutes can be the previous stop, and road KM is paid from this point.
    const known = await Location.getLastKnownPositionAsync({ maxAge: 120_000 })
    return known ? toGps(known) : null
  } catch {
    return null
  }
}
