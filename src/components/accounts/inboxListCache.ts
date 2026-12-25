/**
 * Payment Inbox lists kept in this browser tab, so going back to a tab shows them at once (DBL-0301).
 * Only for showing a list: every action is checked again on the server with live data.
 */
export const FRESH_MS = 60_000
const MAX_LISTS = 40

const lists = new Map<string, { at: number; data: unknown }>()
let version = 0

export function readList<T>(key: string, now = Date.now()): { data: T; fresh: boolean } | null {
  const hit = lists.get(key)
  return hit ? { data: hit.data as T, fresh: now - hit.at < FRESH_MS } : null
}

/** Take this before a request starts and pass it to saveList. */
export const listVersion = () => version

/** Keeps a result, unless the lists were cleared after its request started: it may be from before a posting. */
export function saveList(key: string, data: unknown, startedAt: number, now = Date.now()): void {
  if (startedAt !== version) return
  lists.delete(key)
  lists.set(key, { at: now, data })
  if (lists.size > MAX_LISTS) lists.delete(lists.keys().next().value as string)
}

/** After any posting, undo or Refresh: one action can change every tab. */
export function clearLists(): void {
  version += 1
  lists.clear()
}
