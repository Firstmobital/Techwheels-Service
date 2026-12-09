import { supabaseAnonKey, supabaseUrl } from './supabase'

/** Hermes / Expo-safe env (no `import.meta` — shared web code is bundled into mobile). */
export function readEnv(...keys: string[]): string | undefined {
  const bag =
    typeof process !== 'undefined' && process.env
      ? (process.env as Record<string, string | undefined>)
      : {}
  for (const key of keys) {
    const v = String(bag[key] ?? '').trim()
    if (v) return v
  }
  return undefined
}

export function getSupabaseBaseUrl(): string {
  return String(supabaseUrl ?? '').replace(/\/$/, '')
}

export function getSupabaseAnonKey(): string {
  return String(supabaseAnonKey ?? '').trim()
}

export function isViteDev(): boolean {
  return readEnv('NODE_ENV') === 'development'
}

export function getAutodocBucketEnv(): string {
  return readEnv('VITE_SUPABASE_AUTODOC_BUCKET', 'EXPO_PUBLIC_SUPABASE_AUTODOC_BUCKET') ?? 'autodoc'
}

export function getRcLookupFunctionName(): string {
  return readEnv('VITE_RC_LOOKUP_FUNCTION_NAME', 'EXPO_PUBLIC_RC_LOOKUP_FUNCTION_NAME') ?? 'invoke-ocean025'
}