/**
 * driverTripOutbox.ts — DRIVER-001 offline outbox (device storage + sending).
 * Pure rules live in driverTripOutboxCore.ts (unit-tested).
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as FileSystem from 'expo-file-system/legacy'
import * as Location from 'expo-location'
import { transitionMyDriverTrip, uploadDriverTripPhoto } from './api/driverTrips'
import {
  makeOutboxId,
  runOutbox,
  type OutboxExecResult,
  type OutboxGps,
  type OutboxItem,
  type OutboxPhotoItem,
  type OutboxRunResult,
  type OutboxTransitionItem,
} from './driverTripOutboxCore'

const STORAGE_KEY = 'driver_trip_outbox_v1'
const PHOTO_DIR_NAME = 'driver-outbox'

type Listener = (items: OutboxItem[]) => void
const listeners = new Set<Listener>()
let cache: OutboxItem[] | null = null
let flushing: Promise<OutboxRunResult> | null = null

async function load(): Promise<OutboxItem[]> {
  if (cache) return cache
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as OutboxItem[]) : []
    cache = Array.isArray(parsed) ? parsed : []
  } catch {
    cache = []
  }
  return cache
}

async function save(items: OutboxItem[]): Promise<void> {
  cache = items
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(items))
  for (const l of listeners) l(items)
}

export async function getOutbox(): Promise<OutboxItem[]> {
  return [...(await load())]
}

/** Subscribe to outbox changes; returns unsubscribe. Calls back once immediately. */
export function subscribeOutbox(listener: Listener): () => void {
  listeners.add(listener)
  void load().then((items) => listener(items))
  return () => {
    listeners.delete(listener)
  }
}

function photoDir(): string | null {
  const base = (FileSystem as unknown as { documentDirectory?: string | null }).documentDirectory
  return base ? `${base}${PHOTO_DIR_NAME}/` : null
}

/** Copy a camera/cache file somewhere that survives app restarts. */
async function persistFile(uri: string, id: string, ext: string): Promise<string> {
  const dir = photoDir()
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
  const dir = photoDir()
  if (!dir || !uri.startsWith(dir)) return
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined)
}

export async function enqueuePhoto(input: Omit<OutboxPhotoItem, 'id' | 'kind' | 'createdAt'>): Promise<OutboxPhotoItem> {
  const id = makeOutboxId()
  const ext = input.mimeType.includes('png') ? 'png' : input.mimeType.includes('svg') ? 'svg' : 'jpg'
  const uri = await persistFile(input.uri, id, ext)
  const item: OutboxPhotoItem = { ...input, uri, id, kind: 'photo', createdAt: new Date().toISOString() }
  await save([...(await load()), item])
  return item
}

export async function enqueueTransition(
  input: Omit<OutboxTransitionItem, 'id' | 'kind' | 'createdAt'>,
): Promise<OutboxTransitionItem> {
  const item: OutboxTransitionItem = { ...input, id: makeOutboxId(), kind: 'transition', createdAt: new Date().toISOString() }
  await save([...(await load()), item])
  return item
}

async function execItem(item: OutboxItem): Promise<OutboxExecResult> {
  if (item.kind === 'photo') {
    const res = await uploadDriverTripPhoto({
      trip: { id: item.tripId, trip_type: item.tripType },
      photoType: item.photoType,
      uri: item.uri,
      mimeType: item.mimeType,
      gps: item.gps,
    })
    if (res.error) return { ok: false, error: res.error }
    await deleteLocalFile(item.uri)
    return { ok: true }
  }
  const res = await transitionMyDriverTrip(item.tripId, item.toStatus, item.gps, item.metadata)
  return res.error ? { ok: false, error: res.error } : { ok: true }
}

/**
 * Send whatever is queued. Safe to call often (one run at a time).
 * Items added while a run is in progress are kept for the next run.
 */
export function flushOutbox(): Promise<OutboxRunResult> {
  if (flushing) return flushing
  flushing = (async () => {
    const snapshot = await load()
    if (snapshot.length === 0) return { remaining: [], sent: [], rejected: [], stoppedOffline: false }
    const result = await runOutbox(snapshot, execItem)
    for (const r of result.rejected) {
      if (r.item.kind === 'photo') await deleteLocalFile(r.item.uri)
    }
    const handled = new Set([...result.sent, ...result.rejected.map((r) => r.item)].map((i) => i.id))
    const latest = await load()
    await save(latest.filter((i) => !handled.has(i.id)))
    return result
  })().finally(() => {
    flushing = null
  })
  return flushing
}

/**
 * Best-effort GPS for a step: never blocks the driver for long and never throws.
 * Uses the last known fix if a fresh one takes too long.
 */
export async function getQuickGps(timeoutMs = 8000): Promise<OutboxGps> {
  try {
    const perm = await Location.getForegroundPermissionsAsync()
    let granted = perm.granted
    if (!granted && perm.canAskAgain) granted = (await Location.requestForegroundPermissionsAsync()).granted
    if (!granted) return null

    const fresh = Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
    const pos = (await Promise.race([fresh, timeout])) ?? (await Location.getLastKnownPositionAsync())
    if (!pos) return null
    return {
      lat: Number(pos.coords.latitude.toFixed(6)),
      lng: Number(pos.coords.longitude.toFixed(6)),
      accuracy: pos.coords.accuracy ?? null,
    }
  } catch {
    return null
  }
}
