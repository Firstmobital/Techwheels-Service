/**
 * DriverOutboxSync — sends queued driver photos, voice notes and steps by itself
 * (DRIVER-001). Mounted once at the app root, so it works on every screen:
 *   * signal comes back, or the app is opened again: send now
 *   * something is waiting: try again every 30 seconds
 *   * app closed: the phone wakes a small background task about every 15 minutes
 *     (Android; the phone decides the exact time)
 */
import { useEffect, useState } from 'react'
import { Alert, AppState } from 'react-native'
import NetInfo from '@react-native-community/netinfo'
import * as BackgroundFetch from 'expo-background-fetch'
import * as TaskManager from 'expo-task-manager'
import { useAuth } from '../../context/AuthContext'
import { flushOutbox, setOutboxUser, subscribeOutbox, subscribeOutboxEvents } from '../../lib/driverTripOutbox'
import { describeOutboxItem } from '../../lib/driverTripOutboxCore'

const TASK = 'driver-outbox-sync'
const RETRY_MS = 30_000

try {
  TaskManager.defineTask(TASK, async () => {
    try {
      const run = await flushOutbox()
      return run.sent.length > 0
        ? BackgroundFetch.BackgroundFetchResult.NewData
        : BackgroundFetch.BackgroundFetchResult.NoData
    } catch {
      return BackgroundFetch.BackgroundFetchResult.Failed
    }
  })
} catch {
  /* no task manager here (web) */
}

async function setBackgroundTask(on: boolean): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(TASK)
    if (on && !registered) {
      await BackgroundFetch.registerTaskAsync(TASK, { minimumInterval: 15 * 60, stopOnTerminate: false, startOnBoot: true })
    } else if (!on && registered) {
      await BackgroundFetch.unregisterTaskAsync(TASK)
    }
  } catch {
    /* sending still happens while the app is open */
  }
}

const flushQuietly = () => void flushOutbox().catch(() => undefined)

export function DriverOutboxSync() {
  const { user } = useAuth()
  const userId = user?.id ?? null
  const [waiting, setWaiting] = useState(false)

  useEffect(() => {
    setOutboxUser(userId)
    if (userId) flushQuietly()
  }, [userId])

  useEffect(() => subscribeOutbox((items) => setWaiting(items.length > 0)), [])

  useEffect(
    () =>
      subscribeOutboxEvents((e) => {
        if (e.type === 'rejected') {
          Alert.alert('Not accepted by the server', `Trip ${e.item.tripId} — ${describeOutboxItem(e.item)}: ${e.error}`)
        }
      }),
    [],
  )

  useEffect(() => {
    void setBackgroundTask(waiting)
    if (!waiting || !userId) return
    const timer = setInterval(flushQuietly, RETRY_MS)
    const net = NetInfo.addEventListener((s) => {
      if (s.isConnected) flushQuietly()
    })
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') flushQuietly()
    })
    return () => {
      clearInterval(timer)
      net()
      app.remove()
    }
  }, [waiting, userId])

  return null
}
