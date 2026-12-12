/**
 * Small per-tab cache (sessionStorage) for data loaded once per sign-in: permissions,
 * nav groups, dealer context. A reload paints from the cache immediately and then
 * revalidates in the background. Keys include the user id, and everything is cleared
 * on sign-out, so one user never sees another user's cached access.
 */
const PREFIX = 'tw_sc:'

export function sessionCacheGet<T>(key: string, userId: string | null): T | null {
  if (!userId || typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(PREFIX + key + ':' + userId)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

export function sessionCacheSet(key: string, userId: string | null, value: unknown): void {
  if (!userId || typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(PREFIX + key + ':' + userId, JSON.stringify(value))
  } catch {
    // quota / private mode: caching is best-effort
  }
}

export function sessionCacheClear(): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = sessionStorage.key(i)
      if (k && k.startsWith(PREFIX)) sessionStorage.removeItem(k)
    }
  } catch {
    // ignore
  }
}
