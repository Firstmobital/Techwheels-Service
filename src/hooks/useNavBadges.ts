/**
 * Header badges (notifications, chat, tasks) from one get_nav_badges() call.
 *
 * Before: the header called four RPCs every 30 s and again on every route change.
 * Now: one RPC every 60 s, only while the tab is visible; refreshed at once when the
 * tab becomes visible again or when something dispatches NAV_BADGES_REFRESH_EVENT
 * (e.g. after marking notifications read). All header consumers share one poller.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { supabase } from '../lib/supabase'

export const NAV_BADGES_REFRESH_EVENT = 'tw:nav-badges-refresh'
const POLL_MS = 60_000
/** Ignore refresh requests closer together than this (focus + event bursts). */
const MIN_GAP_MS = 5_000

export type NavBadges = {
  notifications: number
  complaints: number
  helpTickets: number
  chat: number
  taskBadge: number
  tasks: { my_open: number; verify_queue: number; overdue_my: number; badge: number }
}

const EMPTY: NavBadges = {
  notifications: 0,
  complaints: 0,
  helpTickets: 0,
  chat: 0,
  taskBadge: 0,
  tasks: { my_open: 0, verify_queue: 0, overdue_my: 0, badge: 0 },
}

let state: NavBadges = EMPTY
let currentUserId: string | null = null
let consumers = 0
let timer: number | null = null
let inFlight: Promise<void> | null = null
let lastFetchAt = 0
const listeners = new Set<() => void>()

function emit(next: NavBadges) {
  state = next
  listeners.forEach((l) => l())
}

function n(v: unknown): number {
  const x = Number(v ?? 0)
  return Number.isFinite(x) ? x : 0
}

async function fetchBadges(force = false): Promise<void> {
  if (!currentUserId) {
    emit(EMPTY)
    return
  }
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible' && !force) return
  if (inFlight) return inFlight
  if (!force && Date.now() - lastFetchAt < MIN_GAP_MS) return
  lastFetchAt = Date.now()
  const userAtStart = currentUserId
  inFlight = (async () => {
    try {
      const { data, error } = await supabase.rpc('get_nav_badges')
      if (error) throw error
      if (userAtStart !== currentUserId) return
      const row = (data ?? {}) as Record<string, unknown>
      const tasks = (row.tasks ?? {}) as Record<string, unknown>
      emit({
        notifications: n(row.notifications),
        complaints: n(row.complaints),
        helpTickets: n(row.help_tickets),
        chat: n(row.chat),
        taskBadge: n(tasks.badge),
        tasks: {
          my_open: n(tasks.my_open),
          verify_queue: n(tasks.verify_queue),
          overdue_my: n(tasks.overdue_my),
          badge: n(tasks.badge),
        },
      })
    } catch {
      // Keep the header resilient: leave the last known counts in place.
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

function onVisibility() {
  if (document.visibilityState === 'visible') void fetchBadges()
}

function onRefreshEvent() {
  void fetchBadges(true)
}

function startPolling() {
  if (timer != null) return
  timer = window.setInterval(() => void fetchBadges(), POLL_MS)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener(NAV_BADGES_REFRESH_EVENT, onRefreshEvent)
}

function stopPolling() {
  if (timer != null) window.clearInterval(timer)
  timer = null
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener(NAV_BADGES_REFRESH_EVENT, onRefreshEvent)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot() {
  return state
}

/** Ask the header to re-read its badges now (e.g. after marking something read). */
export function requestNavBadgesRefresh() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NAV_BADGES_REFRESH_EVENT))
}

export function useNavBadges(userId: string | null): NavBadges & { refresh: () => Promise<void> } {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (currentUserId !== userId) {
      currentUserId = userId
      lastFetchAt = 0
      emit(EMPTY)
    }
    consumers += 1
    if (consumers === 1) startPolling()
    void fetchBadges()
    return () => {
      consumers -= 1
      if (consumers === 0) stopPolling()
    }
  }, [userId])

  const refresh = useCallback(() => fetchBadges(true), [])
  return { ...snap, refresh }
}
