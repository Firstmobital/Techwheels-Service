/**
 * driverTripCache.ts — last seen trips kept on the phone (DRIVER-001), so a trip
 * opens at once and still opens without signal. Kept per login; the server is the truth.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { DriverTrip, DriverTripDetail, HandoverReceiver } from './api/driverTrips'
import type { DriverWorkshop } from './api/driverPay'
import type { DoneCounts } from './driverTripDone'

const PREFIX = 'driver_trip_cache_v1'
const listKey = (userId: string) => `${PREFIX}:${userId}:list`
const detailKey = (userId: string, tripId: number) => `${PREFIX}:${userId}:trip:${tripId}`

export type TripListCache = { open: DriverTrip[]; recent: DriverTrip[]; counts?: DoneCounts }

async function read<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

const RECEIVERS_KEY = `${PREFIX}:handover_receivers`
export const readReceivers = () => read<HandoverReceiver[]>(RECEIVERS_KEY)
export const writeReceivers = (rows: HandoverReceiver[]) =>
  AsyncStorage.setItem(RECEIVERS_KEY, JSON.stringify(rows)).catch(() => undefined)

const WORKSHOPS_KEY = `${PREFIX}:workshops`
export const readWorkshops = () => read<DriverWorkshop[]>(WORKSHOPS_KEY)
export const writeWorkshops = (rows: DriverWorkshop[]) =>
  AsyncStorage.setItem(WORKSHOPS_KEY, JSON.stringify(rows)).catch(() => undefined)

export const readTripList = (userId: string) => read<TripListCache>(listKey(userId))

/** Save the lists and forget the details of trips no longer in them. */
export async function writeTripList(userId: string, lists: TripListCache): Promise<void> {
  try {
    await AsyncStorage.setItem(listKey(userId), JSON.stringify(lists))
    const keep = new Set([...lists.open, ...lists.recent].map((t) => detailKey(userId, t.id)))
    const old = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(`${PREFIX}:${userId}:trip:`) && !keep.has(k))
    if (old.length > 0) await AsyncStorage.multiRemove(old)
  } catch {
    /* the cache is only a convenience */
  }
}

/** Saved detail, or the bare trip from the saved list if it was never opened. */
export async function readTripDetail(userId: string, tripId: number): Promise<DriverTripDetail | null> {
  const detail = await read<DriverTripDetail>(detailKey(userId, tripId))
  if (detail) return detail
  const lists = await readTripList(userId)
  const trip = [...(lists?.open ?? []), ...(lists?.recent ?? [])].find((t) => t.id === tripId)
  return trip ? { trip, photos: [], events: [], voiceNotes: [] } : null
}

export async function writeTripDetail(userId: string, detail: DriverTripDetail): Promise<void> {
  await AsyncStorage.setItem(detailKey(userId, detail.trip.id), JSON.stringify(detail)).catch(() => undefined)
}
