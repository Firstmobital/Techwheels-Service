/**
 * One auth session for the whole web app.
 *
 * Before: AuthGate and AppInner each called supabase.auth.getSession() and each
 * subscribed to onAuthStateChange (AuthGate re-subscribed on every route change), and
 * ~100 page handlers awaited getSession() before every request. Each of those takes
 * the auth navigator lock, so they queued behind one another — and behind any token
 * refresh — before the first real request could leave the browser.
 *
 * Now: exactly one onAuthStateChange subscription, started at import. Its first event
 * (INITIAL_SESSION) carries the stored session, so nobody awaits getSession() at
 * startup. Components read the session with useAuthSession(); non-React code uses
 * getCachedSession(), a drop-in for supabase.auth.getSession() that answers from
 * memory and only falls through to the SDK when the token is about to expire.
 */
import { useSyncExternalStore } from 'react'
import type { AuthChangeEvent, AuthError, Session, User } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { sessionCacheClear } from './sessionCache'

type Snapshot = {
  /** false until the first auth event has arrived */
  ready: boolean
  session: Session | null
  user: User | null
}

type AuthEventListener = (event: AuthChangeEvent, session: Session | null) => void

let snapshot: Snapshot = { ready: false, session: null, user: null }
const listeners = new Set<() => void>()
const eventListeners = new Set<AuthEventListener>()
let readyResolve: (() => void) | null = null
const readyPromise = new Promise<void>((resolve) => {
  readyResolve = resolve
})

function setSnapshot(session: Session | null) {
  const next = session?.user ?? null
  const prev = snapshot.user
  // Keep the same User object across token refreshes so effects keyed on it don't re-run;
  // take the new one when the user or their metadata (e.g. force_password_change) changed.
  const keepPrev =
    prev != null && next != null && prev.id === next.id
    && JSON.stringify(prev.user_metadata) === JSON.stringify(next.user_metadata)
  snapshot = { ready: true, session, user: keepPrev ? prev : next }
  listeners.forEach((l) => l())
}

let started = false
function start() {
  if (started) return
  started = true
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') sessionCacheClear()
    setSnapshot(session)
    if (readyResolve) {
      readyResolve()
      readyResolve = null
    }
    // Run listeners outside the auth callback: calling other supabase methods inside it can deadlock the auth lock.
    eventListeners.forEach((l) => {
      setTimeout(() => l(event, session), 0)
    })
  })
}
start()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot() {
  return snapshot
}

/** Current session for React components. `ready` is false only before the first auth event. */
export function useAuthSession(): Snapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Subscribe to auth events (SIGNED_IN, PASSWORD_RECOVERY, …) without opening another SDK subscription. */
export function onAuthEvent(listener: AuthEventListener): () => void {
  eventListeners.add(listener)
  return () => {
    eventListeners.delete(listener)
  }
}

/** Token is considered fresh if it is valid for at least this long. */
const EXPIRY_MARGIN_SECONDS = 60

/**
 * Drop-in replacement for `supabase.auth.getSession()`.
 * Answers from memory when the session is known and its access token is not about to
 * expire; otherwise defers to the SDK (which refreshes the token if needed).
 */
export async function getCachedSession(): Promise<{ data: { session: Session | null }; error: AuthError | null }> {
  if (!snapshot.ready) await readyPromise
  const s = snapshot.session
  const nowSec = Math.floor(Date.now() / 1000)
  if (!s || (s.expires_at != null && s.expires_at - nowSec > EXPIRY_MARGIN_SECONDS)) {
    return { data: { session: s }, error: null }
  }
  const { data } = await supabase.auth.getSession()
  return { data: { session: data.session }, error: null }
}

/** Current signed-in user (from memory once auth has initialised). */
export async function getCachedUser(): Promise<User | null> {
  if (!snapshot.ready) await readyPromise
  return snapshot.user
}

/**
 * Drop-in replacement for `supabase.auth.getUser()` in UI code: same shape, answered
 * from memory instead of a network call to the Auth server each time. (Server-side
 * checks still happen on every request through RLS / SECURITY DEFINER RPCs.)
 */
export async function getCachedUserResponse(): Promise<{ data: { user: User | null }; error: AuthError | null }> {
  return { data: { user: await getCachedUser() }, error: null }
}
