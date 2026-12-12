import { supabaseAnonKey, supabaseUrl } from './supabase'

/**
 * Build-time env, Hermes / Expo-safe (no `import.meta` — shared web code is bundled into mobile).
 * Values must be read with static `process.env.KEY` expressions so Vite (vite.config.ts `define`)
 * and Expo can inline them; a dynamic `process.env[key]` lookup is never replaced and finds no
 * `process` in the browser. Add a key here before reading it with readEnv().
 */
function pick(read: () => string | undefined): string | undefined {
  try {
    const v = String(read() ?? '').trim()
    return v || undefined
  } catch {
    return undefined // key not set: the expression was not replaced and `process` is undefined
  }
}

const ENV: Record<string, () => string | undefined> = {
  NODE_ENV: () => process.env.NODE_ENV,
  VITE_SUPABASE_AUTODOC_BUCKET: () => process.env.VITE_SUPABASE_AUTODOC_BUCKET,
  EXPO_PUBLIC_SUPABASE_AUTODOC_BUCKET: () => process.env.EXPO_PUBLIC_SUPABASE_AUTODOC_BUCKET,
  VITE_RC_LOOKUP_FUNCTION_NAME: () => process.env.VITE_RC_LOOKUP_FUNCTION_NAME,
  EXPO_PUBLIC_RC_LOOKUP_FUNCTION_NAME: () => process.env.EXPO_PUBLIC_RC_LOOKUP_FUNCTION_NAME,
}

export function readEnv(...keys: string[]): string | undefined {
  for (const key of keys) {
    const read = ENV[key]
    const v = read ? pick(read) : undefined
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